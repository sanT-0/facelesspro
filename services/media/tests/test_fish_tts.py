from __future__ import annotations

import asyncio
import base64
import itertools
import json
from collections.abc import Callable, Mapping
from typing import Any, ClassVar
from urllib.parse import urlparse

import pytest

from app.fish_tts import (
    FishConfigurationError,
    FishHttpResponse,
    FishOptions,
    FishTTSEngine,
    estimate_word_timings,
    fish_options_from_env,
)
from app.tts import TTSError


def run(coro):
    return asyncio.run(coro)


def _sse(*events: Mapping[str, Any]) -> str:
    """One SSE frame per event: a `data:` line followed by a blank line."""
    lines: list[str] = []
    for event in events:
        lines.append(f"data: {json.dumps(event)}")
        lines.append("")
    return "\n".join(lines)


def _event(
    audio: bytes,
    *,
    text: str = "",
    chunk_seq: int = 0,
    offset: float = 0.0,
    segments: list[dict[str, Any]] | None = None,
    audio_duration: float | None = None,
) -> dict[str, Any]:
    alignment: dict[str, Any] | None = None
    if segments is not None:
        alignment = {"segments": segments}
        if audio_duration is not None:
            alignment["audio_duration"] = audio_duration
    return {
        "audio_base64": base64.b64encode(audio).decode("ascii"),
        "content": text,
        "alignment": alignment,
        "chunk_seq": chunk_seq,
        "chunk_audio_offset_sec": offset,
    }


class _FakeTransport:
    """Stands in for the HTTP transport; the unit suite never uses the network."""

    instances: ClassVar[list[_FakeTransport]] = []

    def __init__(
        self,
        response: FishHttpResponse | None = None,
        *,
        by_path: Mapping[str, FishHttpResponse] | None = None,
    ) -> None:
        self.response = response
        self.by_path = dict(by_path or {})
        self.calls: list[dict[str, Any]] = []
        _FakeTransport.instances.append(self)

    def post(
        self,
        url: str,
        *,
        headers: Mapping[str, str],
        body: bytes,
        timeout: float,
    ) -> FishHttpResponse:
        self.calls.append(
            {
                "url": url,
                "headers": dict(headers),
                "body": json.loads(body.decode("utf-8")),
                "timeout": timeout,
            }
        )
        if self.by_path:
            return self.by_path[urlparse(url).path]
        assert self.response is not None
        return self.response


@pytest.fixture(autouse=True)
def _reset_fake() -> None:
    _FakeTransport.instances = []


def _engine(
    transport: _FakeTransport,
    **options: Any,
) -> FishTTSEngine:
    return FishTTSEngine(
        FishOptions(api_key="secret", **options),
        transport=transport,
    )


def test_stream_audio_and_word_timings() -> None:
    audio = b"RIFFfake-wave"
    transport = _FakeTransport(
        FishHttpResponse(
            200,
            _sse(
                _event(
                    audio,
                    text="Hello world",
                    segments=[
                        {"text": "Hello", "start": 0.0, "end": 0.5},
                        {"text": "world", "start": 0.5, "end": 1.0},
                    ],
                    audio_duration=1.0,
                )
            ).encode("utf-8"),
        )
    )

    synthesis = run(
        _engine(transport).synthesize("Hello world", "ta-IN-ValluvarNeural")
    )

    assert synthesis.audio == audio
    assert [(w.text, w.start_ms, w.end_ms) for w in synthesis.words] == [
        ("Hello", 0, 500),
        ("world", 500, 1000),
    ]
    assert synthesis.duration_ms == 1000


def test_a_newer_snapshot_replaces_the_previous_one() -> None:
    """The alignment is a cumulative snapshot, not a stream of deltas."""
    transport = _FakeTransport(
        FishHttpResponse(
            200,
            _sse(
                _event(
                    b"a",
                    text="Hello world",
                    segments=[{"text": "Hello", "start": 0.0, "end": 0.4}],
                    audio_duration=0.4,
                ),
                _event(
                    b"b",
                    text="Hello world",
                    segments=[
                        {"text": "Hello", "start": 0.0, "end": 0.5},
                        {"text": "world", "start": 0.5, "end": 1.0},
                    ],
                    audio_duration=1.0,
                ),
            ).encode("utf-8"),
        )
    )

    synthesis = run(
        _engine(transport).synthesize("Hello world", "ta-IN-ValluvarNeural")
    )

    assert [w.text for w in synthesis.words] == ["Hello", "world"]


def test_chunk_offset_moves_timings_onto_the_whole_audio() -> None:
    transport = _FakeTransport(
        FishHttpResponse(
            200,
            _sse(
                _event(
                    b"a",
                    text="one",
                    chunk_seq=0,
                    offset=0.0,
                    segments=[{"text": "one", "start": 0.0, "end": 0.5}],
                    audio_duration=0.5,
                ),
                _event(
                    b"b",
                    text="two",
                    chunk_seq=1,
                    offset=16.24,
                    segments=[{"text": "two", "start": 0.0, "end": 0.4}],
                    audio_duration=0.4,
                ),
            ).encode("utf-8"),
        )
    )

    synthesis = run(
        _engine(transport).synthesize("one two", "ta-IN-ValluvarNeural")
    )

    assert synthesis.audio == b"ab"
    assert (synthesis.words[0].start_ms, synthesis.words[0].end_ms) == (0, 500)
    assert (synthesis.words[1].start_ms, synthesis.words[1].end_ms) == (16240, 16640)
    assert synthesis.duration_ms == 16640


def test_overlapping_segments_are_normalised() -> None:
    transport = _FakeTransport(
        FishHttpResponse(
            200,
            _sse(
                _event(
                    b"a",
                    segments=[
                        {"text": "first", "start": 0.1, "end": 0.6},
                        {"text": "second", "start": 0.3, "end": 0.5},
                    ],
                    audio_duration=0.6,
                )
            ).encode("utf-8"),
        )
    )

    synthesis = run(_engine(transport).synthesize("first second", "ta"))

    first, second = synthesis.words
    assert first.start_ms == 100 and first.end_ms == 600
    assert second.start_ms == 600 and second.end_ms == 601
    assert first.end_ms <= second.start_ms


def test_unauthorized_is_a_tts_error() -> None:
    transport = _FakeTransport(
        FishHttpResponse(
            401,
            json.dumps({"status": 401, "message": "invalid api key"}).encode("utf-8"),
        )
    )

    with pytest.raises(TTSError, match="401 Unauthorized"):
        run(_engine(transport).synthesize("hello", "ta-IN-ValluvarNeural"))


def test_payment_required_is_a_tts_error() -> None:
    transport = _FakeTransport(
        FishHttpResponse(
            402,
            json.dumps({"status": 402, "message": "no api credit"}).encode("utf-8"),
        )
    )

    with pytest.raises(TTSError, match="402 Payment Required"):
        run(_engine(transport).synthesize("hello", "ta-IN-ValluvarNeural"))


def test_rate_limit_is_a_tts_error() -> None:
    transport = _FakeTransport(FishHttpResponse(429, b""))

    with pytest.raises(TTSError, match="429 Too Many Requests"):
        run(_engine(transport).synthesize("hello", "ta-IN-ValluvarNeural"))


def test_empty_audio_is_an_error() -> None:
    transport = _FakeTransport(
        FishHttpResponse(
            200,
            _sse(_event(b"", text="hello")).encode("utf-8"),
        )
    )

    with pytest.raises(TTSError, match="no audio"):
        run(_engine(transport).synthesize("hello", "ta-IN-ValluvarNeural"))


def test_missing_alignment_falls_back_to_estimated_timings(
    tone_wav: Callable[..., bytes],
) -> None:
    audio = tone_wav(1_000)
    transport = _FakeTransport(
        FishHttpResponse(
            200,
            _sse(_event(audio, text="hello brave world")).encode("utf-8"),
        )
    )

    synthesis = run(
        _engine(transport).synthesize("hello brave world", "ta-IN-ValluvarNeural")
    )

    assert synthesis.audio == audio
    assert [w.text for w in synthesis.words] == ["hello", "brave", "world"]
    assert synthesis.words[0].start_ms == 0
    assert synthesis.words[-1].end_ms <= 1_100


def test_estimated_timings_can_be_refused(
    tone_wav: Callable[..., bytes],
) -> None:
    audio = tone_wav(1_000)
    transport = _FakeTransport(
        FishHttpResponse(
            200,
            _sse(_event(audio, text="hello brave world")).encode("utf-8"),
        )
    )

    with pytest.raises(TTSError, match="no word timestamps"):
        run(
            _engine(transport, estimate_timings=False).synthesize(
                "hello brave world", "ta-IN-ValluvarNeural"
            )
        )


def test_the_plain_endpoint_is_used_when_timestamps_are_unavailable(
    tone_wav: Callable[..., bytes],
) -> None:
    audio = tone_wav(1_000)
    transport = _FakeTransport(
        by_path={
            "/v1/tts/stream/with-timestamp": FishHttpResponse(404, b"not found"),
            "/v1/tts": FishHttpResponse(200, audio),
        }
    )

    synthesis = run(
        _engine(transport).synthesize("hello brave world", "ta-IN-ValluvarNeural")
    )

    assert synthesis.audio == audio
    assert [w.text for w in synthesis.words] == ["hello", "brave", "world"]
    assert [call["url"].rsplit("/v1", 1)[-1] for call in transport.calls] == [
        "/tts/stream/with-timestamp",
        "/tts",
    ]


def _aligned_event(audio: bytes = b"a") -> dict[str, Any]:
    """An event that carries both audio and a usable alignment."""
    return _event(
        audio,
        text="hello",
        segments=[{"text": "hello", "start": 0.0, "end": 0.5}],
        audio_duration=0.5,
    )


def test_voice_map_selects_the_reference_id() -> None:
    transport = _FakeTransport(
        FishHttpResponse(200, _sse(_aligned_event()).encode("utf-8"))
    )
    engine = _engine(
        transport,
        reference_id="default-id",
        voice_map={"ta-IN-ValluvarNeural": "mapped-id"},
    )

    run(engine.synthesize("hello", "ta-IN-ValluvarNeural"))
    run(engine.synthesize("hello", "en-US-EmmaMultilingualNeural"))

    assert transport.calls[0]["body"]["reference_id"] == "mapped-id"
    assert transport.calls[1]["body"]["reference_id"] == "default-id"


def test_no_reference_id_is_sent_when_none_is_configured() -> None:
    """Fish speaks with its default voice, so a bare API key is enough."""
    transport = _FakeTransport(
        FishHttpResponse(200, _sse(_aligned_event()).encode("utf-8"))
    )

    run(_engine(transport).synthesize("hello", "ta-IN-ValluvarNeural"))

    assert "reference_id" not in transport.calls[0]["body"]


def test_the_request_carries_the_key_the_model_and_the_format() -> None:
    transport = _FakeTransport(
        FishHttpResponse(200, _sse(_aligned_event()).encode("utf-8"))
    )

    run(_engine(transport).synthesize("hello", "ta-IN-ValluvarNeural"))

    call = transport.calls[0]
    assert call["headers"]["Authorization"] == "Bearer secret"
    assert call["headers"]["model"] == "s2.1-pro-free"
    assert call["headers"]["Content-Type"] == "application/json"
    assert call["body"]["text"] == "hello"
    assert call["body"]["format"] == "wav"
    assert call["body"]["sample_rate"] == 44100


def test_pitch_maps_onto_the_prosody_speed() -> None:
    transport = _FakeTransport(
        FishHttpResponse(200, _sse(_aligned_event()).encode("utf-8"))
    )
    engine = _engine(transport)

    run(engine.synthesize("hello", "ta", pitch_percent=50))
    run(engine.synthesize("hello", "ta", pitch_percent=-100))
    run(engine.synthesize("hello", "ta", pitch_percent=0))

    assert transport.calls[0]["body"]["prosody"]["speed"] == 1.5
    # Fish documents 0.5 as the floor, so -100% clamps instead of going under.
    assert transport.calls[1]["body"]["prosody"]["speed"] == 0.5
    assert "prosody" not in transport.calls[2]["body"]


def test_a_missing_api_key_is_a_configuration_error() -> None:
    with pytest.raises(FishConfigurationError, match="FISH_API_KEY"):
        FishTTSEngine(FishOptions(api_key=""))


def test_options_from_env_reads_the_voice_map() -> None:
    options = fish_options_from_env(
        {
            "FISH_API_KEY": "secret",
            "FISH_MODEL": "s2.1-pro",
            "FISH_REFERENCE_ID": "ref-1",
            "FISH_VOICE_MAP": '{"ta-IN-ValluvarNeural": "ref-2"}',
            "FISH_FORMAT": "mp3",
            "FISH_SAMPLE_RATE": "24000",
            "FISH_TIMEOUT_S": "30",
            "FISH_ESTIMATE_TIMINGS": "0",
        }
    )

    assert options.api_key == "secret"
    assert options.model == "s2.1-pro"
    assert options.reference_id == "ref-1"
    assert options.voice_map == {"ta-IN-ValluvarNeural": "ref-2"}
    assert options.audio_format == "mp3"
    assert options.sample_rate == 24000
    assert options.timeout_s == 30.0
    assert options.estimate_timings is False


def test_options_from_env_defaults_to_the_free_model() -> None:
    options = fish_options_from_env({"FISH_API_KEY": "secret"})

    assert options.model == "s2.1-pro-free"
    assert options.base_url == "https://api.fish.audio"
    assert options.reference_id == ""
    assert options.voice_map == {}
    assert options.estimate_timings is True


def test_options_from_env_rejects_a_broken_voice_map() -> None:
    with pytest.raises(FishConfigurationError, match="FISH_VOICE_MAP"):
        fish_options_from_env({"FISH_API_KEY": "s", "FISH_VOICE_MAP": "{oops"})

    with pytest.raises(FishConfigurationError, match="FISH_VOICE_MAP"):
        fish_options_from_env({"FISH_API_KEY": "s", "FISH_VOICE_MAP": "[1, 2]"})


def test_options_from_env_rejects_a_non_numeric_sample_rate() -> None:
    with pytest.raises(FishConfigurationError, match="FISH_SAMPLE_RATE"):
        fish_options_from_env({"FISH_API_KEY": "s", "FISH_SAMPLE_RATE": "fast"})


def test_estimated_word_timings_fill_the_whole_duration() -> None:
    words = estimate_word_timings("one two three", 3_000)

    assert [w.text for w in words] == ["one", "two", "three"]
    assert words[0].start_ms == 0
    assert words[-1].end_ms == 3_000
    assert all(a.end_ms <= b.start_ms for a, b in itertools.pairwise(words))


def test_estimated_word_timings_need_words_and_a_duration() -> None:
    assert estimate_word_timings("", 1_000) == []
    assert estimate_word_timings("hello", 0) == []


# --- Caption text repair -------------------------------------------------
#
# Fish's docs warn that segments do not match the input text, and a live Tamil
# run confirmed exactly what it drops: punctuation, the virama and vowel signs,
# and sub-word units. These tests pin the repair, because caption text is read
# straight from the word timings.


def _aligned(segments: list[dict[str, Any]], *, audio_duration: float = 1.0):
    return FishHttpResponse(
        200,
        _sse(
            _event(
                b"a",
                segments=segments,
                audio_duration=audio_duration,
            )
        ).encode("utf-8"),
    )


def test_tamil_words_are_repaired_from_the_script() -> None:
    transport = _FakeTransport(
        _aligned(
            [
                {"text": "வணக", "start": 0.0, "end": 0.5},
                {"text": "கம", "start": 0.5, "end": 1.0},
            ]
        )
    )

    synthesis = run(_engine(transport).synthesize("வணக்கம்!", "ta"))

    assert [word.text for word in synthesis.words] == ["வணக்கம்!"]


def test_trailing_punctuation_is_reattached() -> None:
    transport = _FakeTransport(
        _aligned(
            [
                {"text": "Hello", "start": 0.0, "end": 0.4},
                {"text": "world", "start": 0.5, "end": 1.0},
            ]
        )
    )

    synthesis = run(_engine(transport).synthesize("Hello, world!", "en"))

    assert [word.text for word in synthesis.words] == ["Hello,", "world!"]


def test_sub_word_units_are_merged_back_into_one_word() -> None:
    transport = _FakeTransport(
        _aligned(
            [
                {"text": "ஒல", "start": 0.0, "end": 0.3},
                {"text": "ப", "start": 0.3, "end": 0.5},
                {"text": "பதன", "start": 0.5, "end": 1.0},
            ]
        )
    )

    synthesis = run(_engine(transport).synthesize("ஒலிப்பதன்", "ta"))

    assert [word.text for word in synthesis.words] == ["ஒலிப்பதன்"]


def test_space_separated_words_are_never_merged() -> None:
    transport = _FakeTransport(
        _aligned(
            [
                {"text": "நான்", "start": 0.0, "end": 0.4},
                {"text": "நலம", "start": 0.4, "end": 0.8},
            ]
        )
    )

    synthesis = run(_engine(transport).synthesize("நான் நலம்", "ta"))

    assert [word.text for word in synthesis.words] == ["நான்", "நலம்"]


def test_a_rewritten_number_keeps_fishs_own_text() -> None:
    """`normalize=True` rewrites `500` as `five hundred`; no span is honest."""
    transport = _FakeTransport(
        _aligned(
            [
                {"text": "five", "start": 0.0, "end": 0.4},
                {"text": "hundred", "start": 0.4, "end": 1.0},
            ]
        )
    )

    synthesis = run(_engine(transport).synthesize("500", "en"))

    assert [word.text for word in synthesis.words] == ["five", "hundred"]


def test_a_dropped_word_keeps_fishs_own_text() -> None:
    transport = _FakeTransport(
        _aligned(
            [
                {"text": "one", "start": 0.0, "end": 0.3},
                {"text": "three", "start": 0.3, "end": 0.8},
            ]
        )
    )

    synthesis = run(_engine(transport).synthesize("one two three", "en"))

    assert [word.text for word in synthesis.words] == ["one", "three"]


def test_cues_are_never_caption_words() -> None:
    transport = _FakeTransport(
        _aligned(
            [
                {"text": "Hello", "start": 0.0, "end": 0.4},
                {"text": "world", "start": 0.5, "end": 1.0},
            ]
        )
    )

    synthesis = run(
        _engine(transport).synthesize("[excited] Hello world", "en")
    )

    assert [word.text for word in synthesis.words] == ["Hello", "world"]


def test_fish_receives_the_cues_untouched() -> None:
    """Fish reads `[bracket]` cues natively, so they must reach the model."""
    transport = _FakeTransport(
        FishHttpResponse(200, _sse(_aligned_event()).encode("utf-8"))
    )

    run(_engine(transport).synthesize("[excited] hello", "en"))

    assert transport.calls[0]["body"]["text"] == "[excited] hello"


def test_estimated_timings_never_include_a_cue(tone_wav: Callable[..., bytes]) -> None:
    audio = tone_wav(1_000)
    transport = _FakeTransport(
        by_path={
            "/v1/tts/stream/with-timestamp": FishHttpResponse(404, b"not found"),
            "/v1/tts": FishHttpResponse(200, audio),
        }
    )

    synthesis = run(
        _engine(transport).synthesize("[whispering] hello brave world", "en")
    )

    assert [word.text for word in synthesis.words] == ["hello", "brave", "world"]

