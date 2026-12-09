from __future__ import annotations

import asyncio
from pathlib import Path
from typing import ClassVar

import pytest

import app.tts as tts_module
from app.tts import (
    EdgeTTSEngine,
    FallbackTTSEngine,
    Synthesis,
    TTSConfigurationError,
    TTSError,
    build_tts_engine,
)


class _FakeCommunicate:
    """Stands in for `edge_tts.Communicate` so the kwargs are observable."""

    instances: ClassVar[list[_FakeCommunicate]] = []

    def __init__(self, text: str, voice: str, **kwargs: object) -> None:
        self.text = text
        self.voice = voice
        self.kwargs = kwargs
        _FakeCommunicate.instances.append(self)

    async def stream(self):
        yield {"type": "audio", "data": b"RIFFaudio"}
        yield {
            "type": "WordBoundary",
            "text": "hello",
            "offset": 10_000,
            "duration": 50_000,
        }


def run(coro):
    return asyncio.run(coro)


def test_default_voice_sends_no_pitch(monkeypatch: pytest.MonkeyPatch) -> None:
    _FakeCommunicate.instances = []
    monkeypatch.setattr(tts_module.edge_tts, "Communicate", _FakeCommunicate)

    synthesis = run(EdgeTTSEngine().synthesize("hello", "en-IN-NeerjaNeural"))

    assert isinstance(synthesis, Synthesis)
    assert _FakeCommunicate.instances[0].kwargs.get("pitch") is None


def test_pitch_is_percent_of_the_natural_voice(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _FakeCommunicate.instances = []
    monkeypatch.setattr(tts_module.edge_tts, "Communicate", _FakeCommunicate)

    run(EdgeTTSEngine().synthesize("hello", "en-IN-NeerjaNeural", pitch_percent=50))
    run(EdgeTTSEngine().synthesize("hello", "en-IN-NeerjaNeural", pitch_percent=-100))

    assert _FakeCommunicate.instances[0].kwargs["pitch"] == "+50%"
    assert _FakeCommunicate.instances[1].kwargs["pitch"] == "-100%"


def test_zero_pitch_is_the_same_request_as_no_pitch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _FakeCommunicate.instances = []
    monkeypatch.setattr(tts_module.edge_tts, "Communicate", _FakeCommunicate)

    run(EdgeTTSEngine().synthesize("hello", "en-IN-NeerjaNeural", pitch_percent=0))

    assert "pitch" not in _FakeCommunicate.instances[0].kwargs


def test_edge_never_speaks_a_directive(monkeypatch: pytest.MonkeyPatch) -> None:
    """A cue is an instruction, not a word: Edge would say "excited"."""
    _FakeCommunicate.instances = []
    monkeypatch.setattr(tts_module.edge_tts, "Communicate", _FakeCommunicate)

    run(
        EdgeTTSEngine().synthesize(
            "[excited] We won! [break] Next.", "en-IN-NeerjaNeural"
        )
    )

    assert _FakeCommunicate.instances[0].text == "We won! Next."


class _FakeProcess:
    returncode = 0

    async def communicate(self):
        return b"", b""


def test_piper_never_speaks_a_directive(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:
    spoken: list[str] = []

    async def fake_exec(*cmd, **kwargs):
        input_path = Path(cmd[cmd.index("--input-file") + 1])
        output_path = Path(cmd[cmd.index("--output-file") + 1])
        spoken.append(input_path.read_text())
        output_path.write_bytes(b"RIFFpiper")
        return _FakeProcess()

    monkeypatch.setattr(tts_module.asyncio, "create_subprocess_exec", fake_exec)
    monkeypatch.setattr(
        tts_module.PiperTTSEngine,
        "_ensure_voice",
        lambda self, name: tmp_path / "voice.onnx",
    )

    synthesis = run(tts_module.PiperTTSEngine().synthesize("[whispering] hello", "en"))

    assert spoken == ["hello"]
    assert [word.text for word in synthesis.words] == ["hello"]


def test_engine_chain_falls_back_to_edge_when_not_licensed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(tts_module.shutil, "which", lambda _name: None)

    engine = build_tts_engine(
        chain="edge,azure,indicf5,piper",
        require_licensed=False,
        azure_key="",
        azure_region="",
    )

    assert isinstance(engine, EdgeTTSEngine)
    assert engine.licensed is False


def test_require_licensed_skips_edge_and_selects_azure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import app.azure_tts as azure_tts

    class _StubAzure:
        licensed = True

        def __init__(self, key: str, region: str) -> None:
            self.key = key
            self.region = region

    monkeypatch.setattr(azure_tts, "AzureTTSEngine", _StubAzure)

    engine = build_tts_engine(
        chain="edge,azure",
        require_licensed=True,
        azure_key="secret",
        azure_region="southeastasia",
    )

    assert isinstance(engine, _StubAzure)
    assert engine.key == "secret"
    assert engine.region == "southeastasia"


def test_require_licensed_without_azure_credentials_fails() -> None:
    with pytest.raises(TTSConfigurationError, match="no licensed engine"):
        build_tts_engine(
            chain="edge,azure",
            require_licensed=True,
            azure_key="",
            azure_region="",
        )


def test_unknown_engine_name_is_a_configuration_error() -> None:
    with pytest.raises(TTSConfigurationError, match="unknown TTS engine"):
        build_tts_engine(
            chain="nope,edge",
            require_licensed=False,
            azure_key="",
            azure_region="",
        )


def test_a_chain_with_no_available_engine_fails() -> None:
    with pytest.raises(TTSConfigurationError, match="no TTS engine"):
        build_tts_engine(
            chain="azure",
            require_licensed=False,
            azure_key="",
            azure_region="",
        )


def test_fish_is_selected_when_a_key_is_present() -> None:
    from app.fish_tts import FishOptions, FishTTSEngine

    engine = build_tts_engine(
        chain="fish",
        require_licensed=False,
        azure_key="",
        azure_region="",
        fish_options=FishOptions(api_key="secret"),
    )

    assert isinstance(engine, FishTTSEngine)
    assert engine.licensed is True


def test_fish_is_skipped_without_a_key() -> None:
    from app.fish_tts import FishOptions

    engine = build_tts_engine(
        chain="fish,edge",
        require_licensed=False,
        azure_key="",
        azure_region="",
        fish_options=FishOptions(api_key=""),
    )

    assert isinstance(engine, EdgeTTSEngine)


def test_fish_satisfies_the_licensed_requirement() -> None:
    from app.fish_tts import FishOptions, FishTTSEngine

    engine = build_tts_engine(
        chain="edge,fish",
        require_licensed=True,
        azure_key="",
        azure_region="",
        fish_options=FishOptions(api_key="secret"),
    )

    assert isinstance(engine, FishTTSEngine)


def test_fish_without_a_key_cannot_satisfy_the_licensed_requirement() -> None:
    from app.fish_tts import FishOptions

    with pytest.raises(TTSConfigurationError, match="no licensed engine"):
        build_tts_engine(
            chain="edge,fish",
            require_licensed=True,
            azure_key="",
            azure_region="",
            fish_options=FishOptions(api_key=""),
        )


class _FailingEngine:
    """An engine that cannot speak a voice — a missing model, an empty reply."""

    def __init__(self, message: str = "boom") -> None:
        self.message = message
        self.calls = 0

    async def synthesize(
        self, text: str, voice: str, *, pitch_percent: int | None = None
    ) -> Synthesis:
        self.calls += 1
        raise TTSError(self.message)


class _SilentEngine:
    def __init__(self) -> None:
        self.calls = 0

    async def synthesize(
        self, text: str, voice: str, *, pitch_percent: int | None = None
    ) -> Synthesis:
        self.calls += 1
        return Synthesis(audio=b"RIFFaudio", words=[], duration_ms=100)


def test_fallback_chain_uses_the_next_engine_when_the_first_fails() -> None:
    first = _FailingEngine()
    second = _SilentEngine()
    chain = FallbackTTSEngine([first, second])

    synthesis = run(chain.synthesize("hello", "ta-IN-ValluvarNeural"))

    assert synthesis.audio == b"RIFFaudio"
    assert (first.calls, second.calls) == (1, 1)
    assert chain.active_engine is second
    assert chain.name == "_SilentEngine"


def test_fallback_chain_raises_when_every_engine_fails() -> None:
    chain = FallbackTTSEngine([_FailingEngine("first"), _FailingEngine("second")])

    with pytest.raises(TTSError, match="every TTS engine failed"):
        run(chain.synthesize("hello", "ta-IN-ValluvarNeural"))


def test_two_available_engines_are_wrapped_in_a_fallback_chain(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:
    monkeypatch.setattr(tts_module.shutil, "which", lambda _name: "/usr/local/bin/piper")
    monkeypatch.setattr(tts_module.config, "DATA_DIR", str(tmp_path))

    engine = build_tts_engine(
        chain="piper,edge",
        require_licensed=False,
        azure_key="",
        azure_region="",
    )

    assert isinstance(engine, FallbackTTSEngine)
    assert [type(candidate).__name__ for candidate in engine.engines] == [
        "PiperTTSEngine",
        "EdgeTTSEngine",
    ]


def test_a_single_available_engine_is_not_wrapped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(tts_module.shutil, "which", lambda _name: None)

    engine = build_tts_engine(
        chain="piper,edge",
        require_licensed=False,
        azure_key="",
        azure_region="",
    )

    assert isinstance(engine, EdgeTTSEngine)


def test_piper_tamil_voices_point_at_the_one_shipped_model() -> None:
    """Hugging Face only publishes `ta/ta_IN/google/medium`; a typo is a 404."""
    from app.tts import PiperTTSEngine

    piper = PiperTTSEngine()
    for voice in ("ta-IN-ValluvarNeural", "ta-IN-PallaviNeural", "ta", "ta-IN"):
        assert piper._resolve_voice(voice) == "ta_IN-google-medium"
