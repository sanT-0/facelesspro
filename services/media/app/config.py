from __future__ import annotations

import os
from pathlib import Path

SERVICE_NAME = "facelesspro-media"
SERVICE_VERSION = "0.1.0"

# Files are written here and picked up by the Node worker through a shared
# volume. Overridable for tests and container deployments.
DATA_DIR = Path(
    os.environ.get(
        "MEDIA_DATA_DIR",
        Path(__file__).resolve().parent.parent / ".data",
    )
).resolve()

TTS_DIR = DATA_DIR / "tts"

# Engine chain, left to right; the first one that can start is used. `edge` is
# the free dev/self-host engine and is **not licensed for a public deployment**.
# `fish` is the licensed Fish Audio path (a key alone is enough; it speaks with
# Fish's default voice unless `FISH_REFERENCE_ID` names one). `azure` is the
# licensed production path and serves the same `ta-IN-*` voice ids, with
# `WordBoundary` timings. `indicf5`/`piper` are catalogued but have no adapter
# yet; they are skipped with a warning rather than failing the chain.
TTS = os.environ.get("TTS", "fish,edge,azure,indicf5,piper").strip()

# Public deployments set this to 1. It removes `edge` from the chain and fails
# startup when no licensed engine can start, so the launch blocker cannot ship
# silently. Self-host keeps the default 0 and may use edge for personal use.
TTS_REQUIRE_LICENSED = os.environ.get("TTS_REQUIRE_LICENSED", "0").strip().lower() in {
    "1",
    "true",
    "yes",
    "on",
}

AZURE_SPEECH_KEY = os.environ.get("AZURE_SPEECH_KEY", "").strip()
AZURE_SPEECH_REGION = os.environ.get("AZURE_SPEECH_REGION", "").strip()

# Fish Audio (licensed hosted TTS, `TTS=fish`). The variables themselves are
# read by `app/fish_tts.py::fish_options_from_env`, which is the single place
# the names are defined:
#   FISH_API_KEY          — required; without it the engine is skipped.
#   FISH_MODEL            — default `s2.1-pro-free` (the free developer tier).
#   FISH_REFERENCE_ID     — Fish voice model id; empty = Fish's default voice.
#   FISH_VOICE_MAP        — JSON of our voice id → Fish reference id.
#   FISH_FORMAT           — default `wav`; `mp3`/`opus`/`pcm` also work.
#   FISH_SAMPLE_RATE      — default 44100.
#   FISH_TIMEOUT_S        — default 240 seconds.
#   FISH_ESTIMATE_TIMINGS — default 1; spread words over the measured audio
#                           when Fish sends no alignment at all.

# Per-run synthesis cache: `(engine, voice, text)` → raw provider audio + words.
# It stores audio *before* trimming, so stitch settings can change without
# invalidating it.
TTS_CACHE_DIR = Path(os.environ.get("TTS_CACHE_DIR", DATA_DIR / "cache")).resolve()
TTS_CACHE_ENABLED = os.environ.get("TTS_CACHE", "1").strip().lower() not in {
    "0",
    "false",
    "no",
    "off",
}
TTS_CACHE_MAX_MB = int(os.environ.get("TTS_CACHE_MAX_MB", "2048"))

# Shorten provider-internal word pauses (60-250 ms) to 2 x 25 ms. On by default:
# the free Tamil voice inserts them and they are what "words are separated"
# sounds like. Set to 0 to reproduce the raw provider delivery.
TTS_PAUSE_COMPRESSION = os.environ.get("TTS_PAUSE_COMPRESSION", "1").strip().lower() not in {
    "0",
    "false",
    "no",
    "off",
}

# Full stops *inside* a run arrive with ~950 ms of provider silence (edge-tts,
# Tamil). 320 ms is a sentence beat a listener accepts mid-paragraph; 0 keeps
# the provider's own break, which is what made continuous narration read as a
# lecture. Leading/trailing whitespace is tolerated; a non-numeric value is a
# startup error rather than a silent default.
TTS_SENTENCE_PAUSE_MS = int(os.environ.get("TTS_SENTENCE_PAUSE_MS", "320"))

# Milliseconds of silence inserted between synthesized runs so that a voice
# change does not sound clipped.
DEFAULT_GAP_MS = 150
MAX_GAP_MS = 2_000

# Voiceover intake (docs/04 §1b): the local whisper model and the request-size
# ceiling. `large-v3-turbo` is the documented rank-1 pick (docs/06 §1.4); the
# 200 MB cap matches the worker's download cap, so the service can never
# receive something the pipeline was allowed to fetch.
ASR_MODEL = os.environ.get("ASR_MODEL", "large-v3-turbo")
ASR_MAX_MB = int(os.environ.get("ASR_MAX_MB", "200"))
