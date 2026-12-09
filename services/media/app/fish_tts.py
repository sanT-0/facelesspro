"""Fish Audio adapter — a licensed hosted TTS engine with word-level alignment.

Fish Audio (https://fish.audio) is a commercial TTS / voice-cloning service.
Its public REST API is documented at https://docs.fish.audio. Two endpoints
matter here:

* `POST /v1/tts/stream/with-timestamp` — a Server-Sent-Events stream whose
  events carry one base64 audio chunk plus a *cumulative* alignment snapshot
  for one text chunk. A snapshot's `segments` are the spoken words with
  `start`/`end` in seconds relative to that chunk; `chunk_audio_offset_sec`
  moves them onto the whole-audio timeline. This is what makes caption timing
  exact instead of estimated.
* `POST /v1/tts` — the plain endpoint: audio only, no timings. It is the
  fallback for a deployment where the timestamped endpoint is not reachable.

Authentication is `Authorization: Bearer <FISH_API_KEY>`, and the model is
chosen with a `model` request header (`s2.1-pro-free` is the free developer
tier; the server falls back to `s2.1-pro` when the header is absent).

`reference_id` selects a voice model. **Omitting it is valid** — Fish then
speaks with its default voice — so an API key alone is enough to enable the
engine. `FISH_VOICE_MAP` maps our catalogue voice ids onto Fish voice models
for whoever wants a different narrator per voice.

Fish Audio exposes no pitch control. The product's pitch slider is mapped onto
`prosody.speed` (Fish's only rate knob), clamped to the documented 0.5–2.0
range; docs/05 records that mapping.

The HTTP call uses the standard library (`urllib.request`), so the adapter adds
no dependency to the media image. The transport is injected, so the unit suite
never touches the network.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import json
import os
import tempfile
import unicodedata
import urllib.error
import urllib.request
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

from .audio import AudioError, probe_duration_ms
from .directives import strip_directives
from .models import WordTiming
from .tts import Synthesis, TTSError, normalise_words

DEFAULT_BASE_URL = "https://api.fish.audio"
TIMESTAMP_PATH = "/v1/tts/stream/with-timestamp"
PLAIN_PATH = "/v1/tts"
DEFAULT_MODEL = "s2.1-pro-free"
DEFAULT_FORMAT = "wav"
DEFAULT_SAMPLE_RATE = 44_100
DEFAULT_TIMEOUT_S = 240.0

# Fish's documented `prosody.speed` range.
MIN_SPEED = 0.5
MAX_SPEED = 2.0

_STATUS_REASONS = {
    400: "Bad Request",
    401: "Unauthorized",
    402: "Payment Required",
    403: "Forbidden",
    404: "Not Found",
    405: "Method Not Allowed",
    429: "Too Many Requests",
    500: "Internal Server Error",
    502: "Bad Gateway",
    503: "Service Unavailable",
}

_FALSE_VALUES = {"0", "false", "no", "off"}


class FishConfigurationError(RuntimeError):
    """The Fish Audio adapter cannot start with the configured credentials."""


@dataclass(frozen=True, slots=True)
class FishOptions:
    """Everything the adapter needs, resolved once at startup."""

    api_key: str
    model: str = DEFAULT_MODEL
    base_url: str = DEFAULT_BASE_URL
    # Fish voice model id used for every catalogue voice that the map does not
    # name. Empty means "omit `reference_id`", i.e. Fish's own default voice.
    reference_id: str = ""
    voice_map: Mapping[str, str] = field(default_factory=dict)
    audio_format: str = DEFAULT_FORMAT
    sample_rate: int = DEFAULT_SAMPLE_RATE
    timeout_s: float = DEFAULT_TIMEOUT_S
    # When Fish sends no alignment at all, spread the words over the measured
    # audio duration instead of failing the whole narration.
    estimate_timings: bool = True


def fish_options_from_env(env: Mapping[str, str] | None = None) -> FishOptions:
    """Read the `FISH_*` variables. Only `FISH_API_KEY` is required."""
    source = os.environ if env is None else env

    def text(name: str, default: str = "") -> str:
        return str(source.get(name, default) or "").strip()

    def number(name: str, default: int) -> int:
        raw = text(name, str(default)) or str(default)
        try:
            return int(raw)
        except ValueError as exc:
            raise FishConfigurationError(
                f"{name} must be an integer, got {raw!r}"
            ) from exc

    def seconds(name: str, default: float) -> float:
        raw = text(name, str(default)) or str(default)
        try:
            return float(raw)
        except ValueError as exc:
            raise FishConfigurationError(
                f"{name} must be a number, got {raw!r}"
            ) from exc

    voice_map: dict[str, str] = {}
    raw_map = text("FISH_VOICE_MAP")
    if raw_map:
        try:
            parsed = json.loads(raw_map)
        except json.JSONDecodeError as exc:
            raise FishConfigurationError(
                f"FISH_VOICE_MAP is not valid JSON: {exc.msg}"
            ) from exc
        if not isinstance(parsed, dict):
            raise FishConfigurationError(
                "FISH_VOICE_MAP must be a JSON object of voice id → reference id"
            )
        for key, value in parsed.items():
            if not isinstance(key, str) or not isinstance(value, str):
                raise FishConfigurationError(
                    "FISH_VOICE_MAP must map voice ids to Fish reference ids"
                )
            if key.strip() and value.strip():
                voice_map[key.strip()] = value.strip()

    return FishOptions(
        api_key=text("FISH_API_KEY"),
        model=text("FISH_MODEL", DEFAULT_MODEL) or DEFAULT_MODEL,
        base_url=(
            text("FISH_BASE_URL", DEFAULT_BASE_URL) or DEFAULT_BASE_URL
        ).rstrip("/"),
        reference_id=text("FISH_REFERENCE_ID"),
        voice_map=voice_map,
        audio_format=text("FISH_FORMAT", DEFAULT_FORMAT) or DEFAULT_FORMAT,
        sample_rate=number("FISH_SAMPLE_RATE", DEFAULT_SAMPLE_RATE),
        timeout_s=seconds("FISH_TIMEOUT_S", DEFAULT_TIMEOUT_S),
        estimate_timings=text("FISH_ESTIMATE_TIMINGS", "1").lower()
        not in _FALSE_VALUES,
    )


@dataclass(slots=True)
class FishHttpResponse:
    """One HTTP response. The body is bytes because audio is binary."""

    status_code: int
    body: bytes = b""
    headers: Mapping[str, str] = field(default_factory=dict)

    @property
    def text(self) -> str:
        return self.body.decode("utf-8", "replace")

    def lines(self) -> list[str]:
        return self.text.splitlines()


class FishTransport(Protocol):
    """The one call the adapter makes. Injected so tests never use the network."""

    def post(
        self,
        url: str,
        *,
        headers: Mapping[str, str],
        body: bytes,
        timeout: float,
    ) -> FishHttpResponse: ...


class _UrllibTransport:
    """The default transport: the standard library, so no new dependency."""

    def post(
        self,
        url: str,
        *,
        headers: Mapping[str, str],
        body: bytes,
        timeout: float,
    ) -> FishHttpResponse:
        request = urllib.request.Request(
            url, data=body, headers=dict(headers), method="POST"
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return FishHttpResponse(
                    status_code=int(response.status),
                    body=response.read(),
                    headers=dict(response.headers.items()),
                )
        except urllib.error.HTTPError as exc:
            return FishHttpResponse(
                status_code=int(exc.code),
                body=exc.read(),
                headers=dict(exc.headers.items()) if exc.headers else {},
            )
        except urllib.error.URLError as exc:
            raise TTSError(f"fish audio request failed: {exc.reason}") from exc
        except TimeoutError as exc:
            raise TTSError(
                f"fish audio request timed out after {timeout}s"
            ) from exc


class FishTTSEngine:
    """Fish Audio narration with word-level alignment."""

    # Part of the cache key: fish entries must not be served to edge runs.
    name = "fish"
    licensed = True

    def __init__(
        self,
        options: FishOptions,
        *,
        transport: FishTransport | None = None,
    ) -> None:
        if not options.api_key:
            raise FishConfigurationError("FISH_API_KEY is required for TTS=fish")
        self._options = options
        self._transport: FishTransport = (
            transport if transport is not None else _UrllibTransport()
        )

    @property
    def options(self) -> FishOptions:
        return self._options

    def resolve_reference_id(self, voice: str) -> str:
        """The Fish voice model for one of our voice ids.

        `FISH_VOICE_MAP` wins, `FISH_REFERENCE_ID` is the fallback, and an empty
        result means "send no `reference_id`" — Fish then uses its own default
        voice, so a bare API key is enough to make the engine work.
        """
        mapped = self._options.voice_map.get(voice)
        if mapped:
            return mapped
        return self._options.reference_id

    async def synthesize(
        self,
        text: str,
        voice: str,
        *,
        pitch_percent: int | None = None,
    ) -> Synthesis:
        body = self._request_body(text, voice, pitch_percent)
        headers = {
            "Authorization": f"Bearer {self._options.api_key}",
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
            "model": self._options.model,
        }

        response = await self._post(
            f"{self._options.base_url}{TIMESTAMP_PATH}", headers, body
        )
        if response.status_code == 200:
            return self._synthesis_from_stream(response, text, voice)

        if response.status_code in {404, 405, 501}:
            # No timestamped endpoint on this deployment: fall back to the plain
            # endpoint and estimate the timings from the audio we get back.
            plain = await self._post(
                f"{self._options.base_url}{PLAIN_PATH}",
                {**headers, "Accept": "application/json"},
                body,
            )
            if plain.status_code != 200:
                raise TTSError(_error_message(plain))
            audio = plain.body
            if not audio:
                raise TTSError(f"no audio returned for voice {voice}")
            words = self._estimated_words(text, audio)
            return Synthesis(
                audio=audio,
                words=words,
                duration_ms=words[-1].end_ms if words else 0,
            )

        raise TTSError(_error_message(response))

    def _request_body(
        self,
        text: str,
        voice: str,
        pitch_percent: int | None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {
            "text": text,
            "format": self._options.audio_format,
            "sample_rate": self._options.sample_rate,
            # Fish rewrites numbers, dates and symbols as spoken words before
            # synthesis. `language` stays unset on purpose: our narration mixes
            # languages, and the docs say to let Fish detect per chunk.
            "normalize": True,
            "latency": "balanced",
        }
        reference_id = self.resolve_reference_id(voice)
        if reference_id:
            body["reference_id"] = reference_id
        if pitch_percent is not None and pitch_percent != 0:
            # Fish has no pitch knob; its speaking-rate multiplier is the only
            # control that survives, so the product slider lands there.
            speed = 1.0 + pitch_percent / 100.0
            body["prosody"] = {"speed": max(MIN_SPEED, min(MAX_SPEED, speed))}
        return body

    async def _post(
        self,
        url: str,
        headers: Mapping[str, str],
        body: Mapping[str, Any],
    ) -> FishHttpResponse:
        payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
        return await asyncio.to_thread(
            self._transport.post,
            url,
            headers=headers,
            body=payload,
            timeout=self._options.timeout_s,
        )

    def _synthesis_from_stream(
        self,
        response: FishHttpResponse,
        text: str,
        voice: str,
    ) -> Synthesis:
        audio = bytearray()
        # `chunk_seq` → (chunk offset in seconds, alignment snapshot). A newer
        # snapshot for the same chunk replaces the older one; it is a snapshot,
        # not a delta.
        snapshots: dict[int, tuple[float, dict[str, Any]]] = {}

        for event in _iter_events(response.lines()):
            chunk = event.get("audio_base64")
            if isinstance(chunk, str) and chunk:
                audio.extend(_decode_base64(chunk))
            alignment = event.get("alignment")
            if isinstance(alignment, dict):
                snapshots[_as_int(event.get("chunk_seq"))] = (
                    _as_float(event.get("chunk_audio_offset_sec")),
                    alignment,
                )

        if not audio:
            raise TTSError(f"no audio returned for voice {voice}")

        segments = _segments_from_snapshots(snapshots)
        # The alignment is what Fish *spoke*, and it drops punctuation, Tamil
        # combining marks and sub-word units (docs/05 §4). Captions read the
        # word text verbatim, so the text is put back together from the script
        # Fish was given. Cues are removed first: `[excited]` is an instruction,
        # never a caption word.
        repaired = _repair_word_text(segments, strip_directives(text))
        words = normalise_words(
            [
                WordTiming(text=label, start_ms=start_ms, end_ms=end_ms)
                for label, start_ms, end_ms in (segments if repaired is None else repaired)
            ]
        )
        duration_ms = _duration_from_snapshots(snapshots)
        if not words:
            words = self._estimated_words(text, bytes(audio))
        if words:
            duration_ms = max(duration_ms, words[-1].end_ms)
        return Synthesis(audio=bytes(audio), words=words, duration_ms=duration_ms)

    def _estimated_words(self, text: str, audio: bytes) -> list[WordTiming]:
        """Fallback timings for a provider that sent no alignment at all.

        The audio is real, so its measured duration is the only honest clock
        available and the words are spread across it by length. This is the
        same kind of estimate Piper produces, and it is only reached when
        Fish sends no alignment.
        """
        if not self._options.estimate_timings:
            raise TTSError("fish audio returned no word timestamps")
        duration_ms = _probe_duration_ms(audio, self._options.audio_format)
        words = estimate_word_timings(strip_directives(text), duration_ms)
        if not words:
            raise TTSError("fish audio returned no word timestamps")
        return words


def estimate_word_timings(text: str, duration_ms: int) -> list[WordTiming]:
    """Spread the words over a known duration, proportionally to length."""
    tokens = text.split()
    if not tokens or duration_ms <= 0:
        return []
    weights = [max(1, len(token)) for token in tokens]
    total = sum(weights)
    words: list[WordTiming] = []
    elapsed = 0.0
    for token, weight in zip(tokens, weights, strict=True):
        span = duration_ms * weight / total
        start = round(elapsed)
        end = round(elapsed + span)
        words.append(
            WordTiming(text=token, start_ms=start, end_ms=max(end, start + 1))
        )
        elapsed += span
    return words


def _iter_events(lines: list[str]) -> list[dict[str, Any]]:
    """Parse the SSE frames into JSON payloads.

    A frame is one or more `data:` lines. The payload is normally a single
    line, but joining until it parses keeps a wrapped payload from being
    silently dropped.
    """
    events: list[dict[str, Any]] = []
    pending: list[str] = []
    for raw in lines:
        line = raw.rstrip("\r")
        if not line.startswith("data:"):
            continue
        chunk = line[len("data:") :].strip()
        if not chunk or chunk == "[DONE]":
            continue
        pending.append(chunk)
        try:
            payload = json.loads("\n".join(pending))
        except json.JSONDecodeError:
            continue
        pending.clear()
        if isinstance(payload, dict):
            events.append(payload)
    return events


def _segments_from_snapshots(
    snapshots: Mapping[int, tuple[float, dict[str, Any]]],
) -> list[tuple[str, int, int]]:
    """Every aligned segment, in speaking order, on the whole-audio timeline."""
    segments: list[tuple[str, int, int]] = []
    for chunk_seq in sorted(snapshots):
        offset, alignment = snapshots[chunk_seq]
        raw = alignment.get("segments")
        if not isinstance(raw, list):
            continue
        for segment in raw:
            if not isinstance(segment, dict):
                continue
            label = str(segment.get("text") or "").strip()
            if not label:
                continue
            start = offset + _as_float(segment.get("start"))
            end = offset + _as_float(segment.get("end"))
            segments.append(
                (
                    label,
                    max(0, round(start * 1000)),
                    max(0, round(end * 1000)),
                )
            )
    return segments


def _duration_from_snapshots(
    snapshots: Mapping[int, tuple[float, dict[str, Any]]],
) -> int:
    """The longest `chunk offset + chunk audio duration`, in milliseconds."""
    best = 0.0
    for offset, alignment in snapshots.values():
        best = max(best, offset + _as_float(alignment.get("audio_duration")))
    return round(best * 1000)


# Punctuation that belongs to the word it follows. Fish drops all of it from
# `segments`, so `வணக்கம்!` arrives as `வணக` + `கம` with no `!` anywhere.
_TRAILING_PUNCT = frozenset(".,!?;:…\"'”’»)]}-–—")


def _repair_word_text(
    segments: list[tuple[str, int, int]],
    spoken: str,
) -> list[tuple[str, int, int]] | None:
    """Rebuild the caption text Fish dropped from its alignment segments.

    Fish's docs warn that segments do not match the input text, and live runs
    show exactly what is lost: punctuation, Tamil combining marks (the virama
    and vowel signs) and sub-word units. `வணக்கம்!` comes back as `வணக` and
    `கம`; `ஒலிப்பதன்` as `ஒல`, `ப`, `பதன`. Captions read the segment text
    verbatim, so without this the screen shows `வணககம`.

    Each segment's letters are matched left-to-right against `spoken` (the
    script with cues removed), which gives back the source span, and the span
    is then extended over the combining marks and punctuation that follow it.
    Two spans are merged only when they touch in the source: Tamil words are
    space-separated, so a gap is a real word boundary and must stay one.

    Returns `None` when the two disagree — `normalize=True` rewrites numbers and
    symbols before synthesis, so `500` can come back as `five hundred` and there
    is no honest span to recover. The caller then keeps Fish's own text.
    """
    repaired: list[list[Any]] = []
    cursor = 0
    for label, start_ms, end_ms in segments:
        needle = label.strip()
        if not needle:
            continue
        span = _match_span(spoken, needle, cursor)
        if span is None:
            return None
        src_start, src_end = span
        src_end = _extend_end(spoken, src_end)
        repaired.append([spoken[src_start:src_end], start_ms, end_ms, src_start, src_end])
        cursor = src_end

    # A letter left over means Fish spoke something the script does not
    # contain (or skipped a word); the repair would be a lie, so keep Fish's.
    if any(char.isalnum() for char in spoken[cursor:]):
        return None

    merged: list[list[Any]] = []
    for item in repaired:
        previous = merged[-1] if merged else None
        if previous is not None and previous[4] == item[3]:
            previous[0] = spoken[previous[3] : item[4]]
            previous[2] = item[2]
            previous[4] = item[4]
        else:
            merged.append(item)
    return [(text, start_ms, end_ms) for text, start_ms, end_ms, _, _ in merged]


def _match_span(spoken: str, needle: str, cursor: int) -> tuple[int, int] | None:
    """The `[start, end)` span in `spoken` that `needle` was spoken from.

    Only letters and digits are matched; combining marks and punctuation are
    skipped in both directions because Fish removes them. A *different* letter
    in the way is a mismatch, not something to skip over.
    """
    start = -1
    index = cursor
    for char in needle:
        if not char.isalnum():
            continue
        while index < len(spoken) and spoken[index] != char:
            if spoken[index].isalnum():
                return None
            index += 1
        if index >= len(spoken):
            return None
        if start < 0:
            start = index
        index += 1
    if start < 0:
        return None
    return start, index


def _extend_end(spoken: str, end: int) -> int:
    """Grow a span over trailing combining marks, then trailing punctuation."""
    index = end
    while index < len(spoken) and _is_combining(spoken[index]):
        index += 1
    while index < len(spoken) and spoken[index] in _TRAILING_PUNCT:
        index += 1
        while index < len(spoken) and _is_combining(spoken[index]):
            index += 1
    return index


def _is_combining(char: str) -> bool:
    """A Tamil/Latin combining mark (`Mn` or `Mc`) that belongs to its base."""
    return unicodedata.category(char) in {"Mn", "Mc"}


def _decode_base64(value: str) -> bytes:
    try:
        return base64.b64decode(value)
    except (binascii.Error, ValueError):
        return b""


def _as_int(value: object) -> int:
    try:
        return int(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return 0


def _as_float(value: object) -> float:
    try:
        return float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return 0.0


def _probe_duration_ms(audio: bytes, suffix: str) -> int:
    """Measure the provider audio with the same ffprobe the pipeline uses."""
    with tempfile.NamedTemporaryFile(suffix=f".{suffix}", delete=False) as handle:
        handle.write(audio)
        path = Path(handle.name)
    try:
        return probe_duration_ms(path)
    except AudioError:
        return 0
    finally:
        path.unlink(missing_ok=True)


def _error_message(response: FishHttpResponse) -> str:
    reason = _STATUS_REASONS.get(response.status_code, "Error")
    detail = ""
    try:
        payload = json.loads(response.text)
    except json.JSONDecodeError:
        payload = None
    if isinstance(payload, dict):
        message = payload.get("message")
        if isinstance(message, str) and message.strip():
            detail = message.strip()
    if not detail:
        detail = response.text.strip()[:200]
    base = f"fish audio HTTP {response.status_code} {reason}"
    return f"{base}: {detail}" if detail else base
