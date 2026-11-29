from __future__ import annotations

import asyncio
import json
import math
import uuid
from datetime import UTC, datetime
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request

from . import __version__
from .asr import AsrEngine, AsrError, AsrUnavailableError, WhisperLocalEngine
from .audio import AudioError, MasterGain
from .boundaries import classify_boundary, gap_ms_for
from .cache import CachingTTSEngine, SynthesisCache
from .config import (
    ASR_MAX_MB,
    ASR_MODEL,
    SERVICE_NAME,
    TTS_CACHE_DIR,
    TTS_CACHE_ENABLED,
    TTS_CACHE_MAX_MB,
    TTS_DIR,
    TTS_PAUSE_COMPRESSION,
    TTS_SENTENCE_PAUSE_MS,
)
from .models import (
    AsrSegment,
    SegmentResult,
    SynthesizeRequest,
    SynthesizeResponse,
    TranscribeResponse,
    WordTiming,
)
from .stitch import Stitcher
from .tts import TTSEngine, TTSError, build_tts_engine

# edge-tts can raise this when the service returns no audio (temporary network issues)
try:
    from edge_tts.exceptions import NoAudioReceived
except ImportError:
    class NoAudioReceived(Exception):
        pass
from .voices import (
    DEFAULT_PAIR_ID,
    UnknownPairError,
    catalogue,
    pair_catalogue,
    pair_dict,
    resolve_pair,
)


def _db(value: float) -> float | None:
    """JSON has no infinity; a silent program reports `null` instead."""
    return round(value, 2) if math.isfinite(value) else None


def _master_summary(master: MasterGain | None) -> dict[str, object] | None:
    if master is None:
        return None
    return {
        "gain_db": _db(master.gain_db),
        "limited": master.limited,
        "input_lufs": _db(master.before_lufs),
        "input_dbtp": _db(master.before_dbtp),
    }


def _engine_name(engine: TTSEngine) -> str:
    """Unwrap the cache decorator: `/health` reports the engine that speaks."""
    inner = getattr(engine, "inner", None)
    target = inner if inner is not None else engine
    active = getattr(target, "active_engine", None)
    return type(active if active is not None else target).__name__


def _engine_licensed(engine: TTSEngine) -> bool:
    """True when the speaking engine is cleared for a public deployment."""
    inner = getattr(engine, "inner", None)
    target = inner if inner is not None else engine
    active = getattr(target, "active_engine", None)
    return bool(getattr(active if active is not None else target, "licensed", False))


def create_app(
    engine: TTSEngine | None = None,
    asr: AsrEngine | None = None,
    data_dir: Path | None = None,
    cache: SynthesisCache | bool | None = None,
) -> FastAPI:
    """`cache=False` disables it; passing a `SynthesisCache` uses that one."""
    app = FastAPI(title=SERVICE_NAME, version=__version__)
    base_engine = engine if engine is not None else build_tts_engine()
    app.state.data_dir = (data_dir or TTS_DIR).resolve()
    app.state.asr = asr if asr is not None else WhisperLocalEngine(ASR_MODEL)

    if cache is False:
        resolved_cache = None
    elif isinstance(cache, SynthesisCache):
        resolved_cache = cache
    elif TTS_CACHE_ENABLED:
        cache_root = TTS_CACHE_DIR if data_dir is None else app.state.data_dir / "cache"
        resolved_cache = SynthesisCache(
            cache_root, max_bytes=TTS_CACHE_MAX_MB * 1024 * 1024
        )
    else:
        resolved_cache = None

    app.state.cache = resolved_cache
    app.state.engine = (
        CachingTTSEngine(base_engine, resolved_cache)
        if resolved_cache is not None
        else base_engine
    )

    @app.get("/health")
    async def health() -> dict[str, object]:
        return {
            "status": "ok",
            "service": SERVICE_NAME,
            "version": __version__,
            "engine": _engine_name(app.state.engine),
            "licensed": _engine_licensed(app.state.engine),
            "cache": app.state.cache is not None,
            "time": datetime.now(UTC).isoformat(),
        }

    @app.get("/cache")
    async def cache_stats() -> dict[str, object]:
        store = app.state.cache
        if store is None:
            return {"enabled": False}
        stats = store.stats()
        return {
            "enabled": True,
            "hits": stats.hits,
            "misses": stats.misses,
            "writes": stats.writes,
            "entries": stats.entries,
            "bytes": stats.bytes,
            "max_bytes": store.max_bytes,
        }

    @app.get("/voices")
    async def voices() -> dict[str, object]:
        return {
            "default": DEFAULT_PAIR_ID,
            "voices": catalogue(),
            "pairs": pair_catalogue(),
        }

    @app.get("/voices/{pair_id}")
    async def voice_pair(pair_id: str) -> dict[str, object]:
        try:
            return pair_dict(resolve_pair(pair_id))
        except UnknownPairError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.post("/synthesize", response_model=SynthesizeResponse)
    async def synthesize(request: SynthesizeRequest) -> SynthesizeResponse:
        request_id = uuid.uuid4().hex
        output_dir = Path(app.state.data_dir) / request_id
        output_dir.mkdir(parents=True, exist_ok=True)

        stitcher = Stitcher(
            pause_compression=TTS_PAUSE_COMPRESSION,
            sentence_pause_ms=TTS_SENTENCE_PAUSE_MS,
        )
        runs = []
        gaps_ms: list[int] = []
        boundaries: list[str] = []

        for index, segment in enumerate(request.segments):
            if index > 0:
                # Small delay between segments to avoid edge-tts rate limits
                await asyncio.sleep(0.3)
            try:
                synthesis = await app.state.engine.synthesize(
                    segment.text, segment.voice, pitch_percent=request.pitch_percent
                )
            except TTSError as exc:
                raise HTTPException(status_code=502, detail=str(exc)) from exc
            except NoAudioReceived as exc:
                # edge-tts temporary failure - retryable
                raise HTTPException(
                    status_code=502,
                    detail="tts provider failed: NoAudioReceived (retryable)",
                ) from exc
            except Exception as exc:
                raise HTTPException(
                    status_code=502,
                    detail=f"tts provider failed: {type(exc).__name__}",
                ) from exc

            if index == 0:
                gaps_ms.append(0)
                boundaries.append("start")
            else:
                boundary = classify_boundary(
                    request.segments[index - 1].text, segment.text
                )
                boundaries.append(boundary)
                gaps_ms.append(
                    request.gap_ms
                    if request.gap_ms is not None
                    else gap_ms_for(boundary)
                )

            try:
                runs.append(
                    stitcher.process(
                        synthesis.audio,
                        index=index,
                        out_dir=output_dir,
                        words=synthesis.words,
                    )
                )
            except AudioError as exc:
                raise HTTPException(
                    status_code=502,
                    detail=f"audio processing failed: {exc}",
                ) from exc

        try:
            result = stitcher.assemble(runs, gaps_ms, out_dir=output_dir)
        except AudioError as exc:
            raise HTTPException(
                status_code=502, detail=f"stitching failed: {exc}"
            ) from exc

        segments = [
            SegmentResult(
                index=run.index,
                voice=request.segments[run.index].voice,
                text=request.segments[run.index].text,
                audio_path=str(run.path),
                start_ms=run.start_ms,
                duration_ms=run.duration_ms,
                head_trim_ms=run.head_trim_ms,
                words=[
                    WordTiming(
                        text=word.text,
                        start_ms=run.start_ms + word.start_ms,
                        end_ms=run.start_ms + word.end_ms,
                    )
                    for word in run.words
                ],
            )
            for run in result.runs
        ]

        timeline = {
            "request_id": request_id,
            "master_path": str(result.master_wav),
            "master_mp3_path": str(result.master_mp3),
            "total_duration_ms": result.total_duration_ms,
            "segments": [segment.model_dump() for segment in segments],
            "gaps_ms": result.gaps_ms,
            "boundaries": boundaries,
            "master": _master_summary(result.master),
            "created_at": datetime.now(UTC).isoformat(),
        }
        (output_dir / "timeline.json").write_text(
            json.dumps(timeline, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

        return SynthesizeResponse(
            request_id=request_id,
            segments=segments,
            master_path=str(result.master_wav),
            master_mp3_path=str(result.master_mp3),
            total_duration_ms=result.total_duration_ms,
        )

    @app.post("/transcribe", response_model=TranscribeResponse)
    async def transcribe(request: Request) -> TranscribeResponse:
        audio = await request.body()
        if not audio:
            raise HTTPException(status_code=422, detail="empty upload")
        if len(audio) > ASR_MAX_MB * 1024 * 1024:
            raise HTTPException(
                status_code=413,
                detail=f"upload exceeds {ASR_MAX_MB} MB",
            )

        try:
            result = await app.state.asr.transcribe(audio)
        except AsrUnavailableError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except AsrError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(
                status_code=502,
                detail=f"asr failed: {type(exc).__name__}",
            ) from exc

        # Defense in depth: the response model would 500 on empty segments.
        if not result.segments:
            raise HTTPException(status_code=502, detail="no speech detected")

        request_id = uuid.uuid4().hex
        output_dir = Path(app.state.data_dir) / request_id
        output_dir.mkdir(parents=True, exist_ok=True)
        transcript = {
            "request_id": request_id,
            "language": result.language,
            "duration_ms": result.duration_ms,
            "text": result.text,
            "segments": [
                {
                    "text": segment.text,
                    "start_ms": segment.start_ms,
                    "end_ms": segment.end_ms,
                    "words": [
                        word.model_dump() for word in segment.words
                    ],
                }
                for segment in result.segments
            ],
            "created_at": datetime.now(UTC).isoformat(),
        }
        (output_dir / "transcript.json").write_text(
            json.dumps(transcript, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

        return TranscribeResponse(
            request_id=request_id,
            language=result.language,
            duration_ms=result.duration_ms,
            text=result.text,
            segments=[
                AsrSegment(
                    text=segment.text,
                    start_ms=segment.start_ms,
                    end_ms=segment.end_ms,
                    words=segment.words,
                )
                for segment in result.segments
            ],
        )

    return app


app = create_app()
