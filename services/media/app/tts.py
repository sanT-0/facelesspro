from __future__ import annotations

import asyncio
import shutil
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, ClassVar, Protocol

from . import config
from .directives import speakable_text
from .models import WordTiming

if TYPE_CHECKING:  # pragma: no cover - import cycle broken at runtime
    from .fish_tts import FishOptions

# `edge` is optional at import time: a piper-only or azure-only install must
# still start the service. The engine raises `TTSError` when it is missing.
try:
    import edge_tts
except ImportError:  # pragma: no cover - exercised only without the extra
    edge_tts = None  # type: ignore[assignment]

TICKS_PER_MS = 10_000


class TTSError(RuntimeError):
    """The engine could not produce usable audio."""


class TTSConfigurationError(RuntimeError):
    """No usable engine could be selected from the configured chain."""


class TTSEngine(Protocol):
    async def synthesize(
        self,
        text: str,
        voice: str,
        *,
        pitch_percent: int | None = None,
    ) -> Synthesis: ...


@dataclass(slots=True)
class Synthesis:
    audio: bytes
    words: list[WordTiming]
    duration_ms: int


def normalise_words(words: list[WordTiming]) -> list[WordTiming]:
    """Keep the provider order, but guarantee non-overlapping, valid spans.

    `create-captions` rejects overlapping words and zero-duration cues, so a
    provider that reports an overlapping pair must not fail the whole run:
    the later word starts where the earlier one ended. Shared by every
    hosted engine.
    """
    normalised: list[WordTiming] = []
    previous_end = 0
    for word in words:
        start = max(word.start_ms, previous_end)
        # end must be > start for captions; a zero-duration word is invalid.
        end = max(word.end_ms, start + 1)
        normalised.append(WordTiming(text=word.text, start_ms=start, end_ms=end))
        previous_end = end
    return normalised


class EdgeTTSEngine:
    """Free Microsoft Edge neural voices. No API key, not licensed for public use."""

    name = "edge"
    licensed = False

    async def synthesize(
        self,
        text: str,
        voice: str,
        *,
        pitch_percent: int | None = None,
    ) -> Synthesis:
        if edge_tts is None:  # pragma: no cover - installs without the extra
            raise TTSError("edge-tts is not installed; set TTS=piper or TTS=azure")

        # Edge does not read `[excited]`/`[break]`; speaking the tag aloud is a
        # bug, so cues are removed and a pause becomes a sentence break.
        text = speakable_text(text, keep_cues=False)

        options: dict[str, str] = {}
        if pitch_percent is not None and pitch_percent != 0:
            options["pitch"] = f"{pitch_percent:+d}%"

        communicate = edge_tts.Communicate(text, voice, boundary="WordBoundary", **options)

        audio = bytearray()
        words: list[WordTiming] = []

        async for chunk in communicate.stream():
            if chunk["type"] == "audio":
                audio.extend(chunk["data"])
            elif chunk["type"] == "WordBoundary":
                start_ms = int(chunk["offset"]) // TICKS_PER_MS
                duration_ms = int(chunk["duration"]) // TICKS_PER_MS
                words.append(
                    WordTiming(
                        text=str(chunk["text"]),
                        start_ms=start_ms,
                        end_ms=start_ms + duration_ms,
                    )
                )

        if not audio:
            raise TTSError(f"no audio returned for voice {voice}")
        if not words:
            raise TTSError(f"no word boundaries returned for voice {voice}")

        return Synthesis(
            audio=bytes(audio),
            words=words,
            duration_ms=words[-1].end_ms,
        )


class PiperTTSEngine:
    """Local Piper TTS - runs offline on CPU, completely free."""

    name = "piper"
    licensed = True  # Local execution, no licensing concerns

    # Voice mapping from our IDs to Piper voice names
    VOICE_MAP: ClassVar[dict[str, str]] = {
        # English voices
        "en-US-AndrewMultilingualNeural": "en_US-lessac-medium",
        "en-US-EmmaMultilingualNeural": "en_US-amy-medium",
        "en-US-AvaMultilingualNeural": "en_US-ryan-medium",
        # Tamil: rhasspy/piper-voices ships a single Tamil model
        # (`ta/ta_IN/google/medium`). Every Tamil id resolves to it so the chain
        # never asks Hugging Face for a voice that does not exist.
        "ta-IN-ValluvarNeural": "ta_IN-google-medium",
        "ta-IN-PallaviNeural": "ta_IN-google-medium",
        # Fallback generic
        "en": "en_US-lessac-medium",
        "ta": "ta_IN-google-medium",
    }

    def __init__(self):
        self.piper_path = shutil.which("piper") or "piper"
        self.voices_dir = Path(config.DATA_DIR) / "piper_voices"
        self.voices_dir.mkdir(parents=True, exist_ok=True)

    def _resolve_voice(self, voice: str) -> str:
        """Map our voice ID to Piper voice name."""
        return self.VOICE_MAP.get(
            voice, self.VOICE_MAP.get(voice.split("-")[0], "en_US-lessac-medium")
        )

    def _ensure_voice(self, voice_name: str) -> Path:
        """Download Piper voice if not present."""
        # Piper voices are .onnx + .onnx.json files
        # Hosted on Hugging Face: https://huggingface.co/rhasspy/piper-voices
        onnx_path = self.voices_dir / f"{voice_name}.onnx"
        json_path = self.voices_dir / f"{voice_name}.onnx.json"

        if onnx_path.exists() and json_path.exists():
            return onnx_path

        base_url = "https://huggingface.co/rhasspy/piper-voices/resolve/main"
        # Map voice_name to HF path: en_US-lessac-medium -> en/en_US/lessac/medium
        # Voice name format: {lang}_{region}-{voice_name}-{quality}
        # HF path format: {lang}/{lang}_{region}/{voice_name}/{quality}
        parts = voice_name.split("-")
        if len(parts) == 3:
            lang_region, voice, quality = parts
            hf_path = f"{lang_region[0:2]}/{lang_region}/{voice}/{quality}"
        else:
            # Fallback: replace underscores and hyphens
            hf_path = voice_name.replace("_", "/").replace("-", "/")
        
        for ext in [".onnx", ".onnx.json"]:
            url = f"{base_url}/{hf_path}/{voice_name}{ext}"
            dest = self.voices_dir / f"{voice_name}{ext}"
            try:
                import urllib.request
                urllib.request.urlretrieve(url, dest)
            except Exception as e:
                raise TTSError(
                    f"failed to download Piper voice {voice_name}{ext}: {e}"
                ) from e

        return onnx_path

    async def synthesize(
        self,
        text: str,
        voice: str,
        *,
        pitch_percent: int | None = None,
    ) -> Synthesis:
        # Piper would read `[excited]` out loud; cues are not words.
        text = speakable_text(text, keep_cues=False)

        voice_name = self._resolve_voice(voice)
        model_path = self._ensure_voice(voice_name)

        # Create temp files for input/output
        with tempfile.NamedTemporaryFile(mode="w", suffix=".txt", delete=False) as f_in:
            f_in.write(text)
            input_path = Path(f_in.name)

        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f_out:
            output_path = Path(f_out.name)

        try:
            # Run piper: piper --model <model.onnx> --input <input.txt> --output <output.wav>
            cmd = [
                self.piper_path,
                "--model", str(model_path),
                "--input-file", str(input_path),
                "--output-file", str(output_path),
                "--sentence-silence", "0.3",  # 300ms between sentences
            ]
            if pitch_percent is not None and pitch_percent != 0:
                # Piper uses length_scale for speed (inverse of pitch roughly)
                # pitch +20% ≈ length_scale 0.83, pitch -20% ≈ length_scale 1.2
                length_scale = 1.0 - (pitch_percent / 500.0)  # rough mapping
                length_scale = max(0.5, min(2.0, length_scale))
                cmd.extend(["--length-scale", str(length_scale)])

            proc = await asyncio.create_subprocess_exec(
                *cmd,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            _stdout, stderr = await proc.communicate()

            if proc.returncode != 0:
                raise TTSError(f"Piper failed: {stderr.decode()}")

            audio = output_path.read_bytes()
            if not audio:
                raise TTSError("Piper produced empty audio")

            # Piper doesn't give word boundaries, so we estimate
            # Rough: 150 words/min = 2.5 words/sec = 400ms per word
            words_list = text.split()
            words: list[WordTiming] = []
            current_ms = 0
            for word in words_list:
                word_duration = max(200, len(word) * 50)  # rough estimate
                words.append(WordTiming(
                    text=word,
                    start_ms=current_ms,
                    end_ms=current_ms + word_duration,
                ))
                current_ms += word_duration + 50  # small gap

            return Synthesis(
                audio=audio,
                words=words,
                duration_ms=current_ms,
            )

        finally:
            # Cleanup temp files
            input_path.unlink(missing_ok=True)
            output_path.unlink(missing_ok=True)


class FallbackTTSEngine:
    """Try each configured engine in order and remember the one that spoke.

    `TTS=piper,edge,azure` is a preference order, not a single choice: a local
    model that cannot speak a voice (a missing voice file, a language it was
    never trained on) must not fail the step while a neural engine is also
    configured. The engine that last succeeded stays first for the next request.
    """

    def __init__(self, engines: list[TTSEngine]) -> None:
        if not engines:
            raise TTSConfigurationError("a fallback chain needs at least one engine")
        self._engines = list(engines)
        self._active = 0

    @property
    def active_engine(self) -> TTSEngine:
        return self._engines[self._active]

    @property
    def engines(self) -> list[TTSEngine]:
        return list(self._engines)

    @property
    def name(self) -> str:
        return type(self.active_engine).__name__

    @property
    def licensed(self) -> bool:
        return bool(getattr(self.active_engine, "licensed", False))

    async def synthesize(
        self,
        text: str,
        voice: str,
        *,
        pitch_percent: int | None = None,
    ) -> Synthesis:
        failures: list[str] = []
        for index, engine in enumerate(self._engines):
            try:
                synthesis = await engine.synthesize(
                    text, voice, pitch_percent=pitch_percent
                )
            except Exception as exc:
                failures.append(f"{type(engine).__name__}: {type(exc).__name__}: {exc}")
                continue
            self._active = index
            return synthesis
        raise TTSError("every TTS engine failed: " + " | ".join(failures))


def build_tts_engine(
    *,
    chain: str | None = None,
    require_licensed: bool | None = None,
    azure_key: str | None = None,
    azure_region: str | None = None,
    fish_options: FishOptions | None = None,
) -> TTSEngine:
    """Select the engines in `TTS` that can start, in preference order.

    A single available engine is returned as-is; two or more are wrapped in
    `FallbackTTSEngine` so a runtime failure in the preferred engine still
    produces audio. `edge` is skipped when `TTS_REQUIRE_LICENSED=1`, which is
    what makes a public deployment fail closed instead of silently shipping the
    unlicensed engine. Unimplemented adapters (`indicf5`) are skipped, not
    fatal, so the documented chain keeps working as they land.
    """
    raw_chain = config.TTS if chain is None else chain
    require = (
        config.TTS_REQUIRE_LICENSED if require_licensed is None else require_licensed
    )
    key = config.AZURE_SPEECH_KEY if azure_key is None else azure_key
    region = config.AZURE_SPEECH_REGION if azure_region is None else azure_region

    names = [part.strip().lower() for part in raw_chain.split(",") if part.strip()]
    if not names:
        raise TTSConfigurationError("TTS is empty; set at least one engine")

    skipped: list[str] = []
    candidates: list[TTSEngine] = []
    fish: FishOptions | None = fish_options
    for name in names:
        if name == "edge":
            if require:
                skipped.append("edge (unlicensed)")
                continue
            candidates.append(EdgeTTSEngine())
            continue
        if name == "azure":
            if key and region:
                # Imported lazily so edge-only installs need no Azure SDK.
                from .azure_tts import AzureTTSEngine

                candidates.append(AzureTTSEngine(key, region))
                continue
            skipped.append("azure (AZURE_SPEECH_KEY/AZURE_SPEECH_REGION unset)")
            continue
        if name == "fish":
            if fish is None:
                # Imported lazily so an install without the adapter still starts.
                from .fish_tts import fish_options_from_env

                fish = fish_options_from_env()
            if fish.api_key:
                from .fish_tts import FishTTSEngine

                candidates.append(FishTTSEngine(fish))
                continue
            skipped.append("fish (FISH_API_KEY unset)")
            continue
        if name == "piper":
            try:
                # Check if piper binary exists
                if shutil.which("piper"):
                    candidates.append(PiperTTSEngine())
                    continue
                skipped.append("piper (binary not found, install with: pip install piper-tts)")
            except Exception as exc:
                skipped.append(f"piper ({exc})")
            continue
        if name == "indicf5":
            skipped.append("indicf5 (adapter not implemented)")
            continue
        raise TTSConfigurationError(
            f"unknown TTS engine {name!r} in TTS={raw_chain!r}"
        )

    if not candidates:
        detail = ", ".join(skipped) if skipped else "empty chain"
        if require:
            raise TTSConfigurationError(
                "TTS_REQUIRE_LICENSED=1 but no licensed engine could start: " + detail
            )
        raise TTSConfigurationError("no TTS engine could start: " + detail)

    return candidates[0] if len(candidates) == 1 else FallbackTTSEngine(candidates)