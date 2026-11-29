# 04 — Generation pipeline

One video, end to end. Every step: **input → work → artifacts → ledger → next**.

---

## 0. Intake

```
POST /v1/ai-videos-v3
```

1. Auth: bearer `vp_…` → workspace.
2. Validate with `CreateAiVideoV3` zod schema (network-free, instant).
3. Resolve `artStyleId` → must exist, be `ready`, and support `size`.
4. Reject if `script` present **and** `voiceoverUrl` present (exactly one), or neither.
5. Reject if the script is likely to exceed the plan's max minutes
   (`estimateDuration()` in `packages/core`: ta 130 / en 150 / mixed 140 wpm, numbers expanded
   first; Tamil ≈ 130 wpm is the anchor).
6. **Optional `render` flag** — when `false` (or omitted), the pipeline stops after
   `create-captions` and the video reaches `status=completed`, `step=null` with
   `render: true` in the response. The editor URL is returned for manual review.
   When `true` (default), the pipeline continues through `render`.
7. Insert `video` row (`status=processing`, `step=create-scenes`, `request` normalised).
8. Enqueue `create-scenes`. Return `{id, status, render: bool, createdAt, editorUrl}` in < 100 ms.

Nothing expensive happens in the request.

## 0.5 `POST /v1/videos/plan` — dry run (no charge)

A pure estimate: the API validates `{script, size?}`, then runs `estimateScenePlan()` from
`packages/core` — `packScenes()` for the scene split, `estimateDuration()` for timing,
`scriptLanguagePlan()` for which voice speaks which word — and returns `adapter: "heuristic"`.
No model is called, no video row is inserted, nothing is charged. It answers in milliseconds
and is safe to hit even when Postgres is down.

The shape is `planVideoResponseSchema` (§2.4 in docs/07): `scenes[{idx, text, startMs, endMs}]`,
`sceneCount`, `totalMs`, `language{run, words{ta, en}}`, `adapter`. There is no `cost` field
until pricing lands with P6. A blank or wordless script, or one over the size ceiling for the
requested `size`, is `400 invalid_request` naming `script`.

---

## 1. `create-scenes`

**In:** script (or voiceover → ASR first, step 1b), style profile, size, target duration.
**Out:** `scene[]` with text, estimated duration, image prompt.

```
script ──► normalise ──► language plan ──► split into beats ──► scene objects
                             │
                             └─ per-run lang tags (ta | en | tanglish)
```

Sub-steps:

1. **Normalise** — unify curly quotes and apostrophes to ASCII, keep dashes (an em dash is
   prosody: the listening gate approved a clip that has one), collapse whitespace, drop
   zero-width spaces, keep emoji. Then split into sentences with an abbreviation-safe splitter
   (`packages/core/src/sentences.ts`): Tamil and Latin both end on `.`, `?`, `!`, plus `…` and
   the danda; `3.5`, `Rs.500`, `Dr.`, `p.m.`, `A. R.` and `திரு.` stay inside their sentence;
   a blank line is a boundary; an ellipsis ends a sentence only before a new one; a period
   inside `[[…]]` never splits; a Tamil quotative stays with the quote it closes
   (`"நான் வருகிறேன்?" என்று கேட்டார்.` is one sentence). Sentences are slices of the
   input, so `concat(scene.text) === normalizeScript(script)` is an invariant, not a hope.
2. **Language plan** — run `segmentText()` from `packages/core`; annotate each sentence with
   its dominant script and a per-run plan. Cheap, deterministic, no model.
3. **Duration estimate** — `estimateDuration()` from `packages/core` turns text into seconds at
   ta 130 / en 150 / mixed 140 wpm plus one 300 ms sentence gap, expanding numbers first so
   `₹1,20,000` is priced as the four words the engine speaks. This is the number the request
   path uses to reject an over-long script (before any audio exists) and the number scene
   packing targets. Calibrated against the shipped sample sets: Tamil −1.5% mean / 6.2% MAE,
   mixed −0.5% / 8.6% MAE. Pure-English clips run faster than 150 wpm on the shipped voices
   (153–202 wpm, +20.5% mean error), so an English-only script is estimated ~15% long; the
   planner may pass per-pair `rates` once it knows the voice. Commas and clause pauses are
   deliberately not modelled, which is why a comma-dense 7 s clip can read −20%.
   **Counter-evidence (2026-11-08):** two real gate runs *before* the sentence-pause fix
   mastered 26.5% and 27.0% longer than this model on multi-paragraph Tanglish narration from
   edge-tts `valluvar` (140.3 s estimated → 177.5 s mastered; 182.2 s → 231.3 s). That gap was
   mostly the provider's ~950 ms sentence-final silence *inside* each run, not the wpm rates:
   once `compress_pauses` gained its 250–1200 ms → 320 ms band, the same 12-scene gate script
   estimates 169.2 s and mastered at **176.0 s** and **184.3 s** in two runs (+4.0% / +8.9%;
   the spread between them is provider delivery variance, not silence). So on post-fix
   Tanglish the estimate is close, but it is still treated as a **floor** until the rates are
   re-calibrated on compressed output — check a long script's real duration before promising a
   length.
4. **Beat splitting** — LLM returns JSON only, and never timings:
   ```jsonc
   { "scenes": [
       { "text": "…", "imagePrompt": "…", "motion": "kenburns-in", "emphasis": ["word"] }
   ]}
   ```
   The stored shape is `scenePlanSchema` (`packages/contracts/src/planner.ts`) —
   `{ scenes: [{ text, imagePrompt, motion, emphasis, startMs, endMs }], adapter, degradedFrom,
   totalMs }` — where `motion` must be one of `SCENE_MOTIONS` (the presets the render service
   implements), a prompt is ≤1000 chars, and `startMs`/`endMs` come from `packages/core`, so a
   model cannot move a cut. `adapter` names who planned it and `degradedFrom` lists the adapters
   that failed first: a degraded video is explainable afterwards without reading logs.
   Constraints enforced *after* the model: scene count, 8–20 s per scene measured with
   `estimateDuration()` (characters are not the budget — Tamil and English do not have the same
   chars-per-second), no empty scenes, text concatenation must equal the original script
   (modulo whitespace).
   `imagePrompt` from a model is a **description only** — subject, action, setting, shot — and it
   is written in English even when the narration is Tamil, because image models are trained on
   English and a Tamil-script prompt is near-random CLIP input. The
   art-style clauses (`prefix`/`suffix`/`negative`) are injected by the adapter around it
   (`composeImagePrompt()`), because one scene that loses the palette would look like it came
   from a different video. `buildPlannerPrompt()` states the rules the answer is checked
   against: the script verbatim between `<<<` markers, cuts only between whole sentences, the
   word budget implied by 8–20 s at the slowest/fastest rates, the expected scene count, the
   motion vocabulary, the emphasis cap, and the style clauses it should *not* repeat.
   The adapter keeps the model's own boundaries: `planFromBeats()` validates and times them,
   but does not re-pack the script. Re-packing would silently discard the cuts the model chose
   (and often turn a valid answer into a different plan); the deterministic packer is the
   *fallback*, not a post-processor.
   Model output is parsed leniently where that is safe (code fences, prose around the JSON,
   unknown keys stripped) and strictly where it is not (scene text, motion vocabulary, prompt
   bound). Failures are typed for the repair loop: `PlannerResponseError` (`invalid-json` vs
   `invalid-shape`) and `PlannerValidationError` (a list of per-scene `violations`), both
   `retryable = false` — repeating the same prompt will not fix a plan that needs rephrasing.

5. **Repair loop** — a *rejected answer* is re-asked **once** with the diff quoted back
   (`planner/repair.ts`): a constraint violation is listed verbatim ("scene 3 is 4.3 s (8 words);
   minimum is 8 s — merge it with a neighbouring scene"), and an unreadable answer is re-asked for
   one JSON object (there is no diff to quote from a body that never parsed). The re-ask carries
   the same script and the same rules, so only the listed defect changes.
   **Two calls, never three.** If the second answer is still rejected, the *second* error
   surfaces with its own violations and the chain degrades; the video fails only when the chain is
   exhausted. A transport failure (`429`, timeout, `5xx`) is **not** repaired here — `postJson`
   already marked it `retryable`, and the chain/step owns that retry; multiplying it by an
   adapter-local loop would burn the provider's quota for nothing.
   Then fall back to **`packScenes()`** from `packages/core`: a dynamic programme over sentences
   that keeps every scene inside 8–20 s (splitting an over-long sentence at word boundaries,
   with no pause at the cut), caps the plan at 120 scenes by merging the cheapest adjacent pair,
   and makes the scene spans add up to the narration estimate. With `heuristic` in `PLANNER` this
   means the video cannot fail here; a list that omits it is an operator choice to fail instead
   (docs/03), not an accident.
   This fallback is a real adapter, not a special case: `planner/heuristic.ts` implements
   `PlannerPort`, so `PLANNER=cloudflare,groq,heuristic` ends in it and a test can use it as the
   offline fake. Its image prompts are a templated description of the scene's own words —
   literal, literal-minded, and honest about it: without a model it cannot say *what the picture
   is*, only what is being said, so an LLM image adapter is what makes prompts good.
   With `PLANNER_DESCRIBE=ollama`, the same adapter keeps every cut and Tamil sentence and asks
   a local model for one **English** visual sentence per scene (`planner/describe.ts`). That is
   the one model-shaped hole: the model never moves a cut, never times a scene and never edits
   `scenes.text`, and a failure or wrong-length answer keeps the deterministic prompt with a
   logged warning. The plan still reports `adapter: heuristic`; the run summary records the
   describer separately. This exists because small local models routinely fail to copy Tamil
   verbatim, while describing a scene they were given is easy.
6. **Image prompts** — one per scene, composed in one place (`planner/prompt.ts`) for both the
   heuristic and every model adapter:
   `"{style.prefix}, {scene description}, {style.suffix}, {negative}"`. The description is
   trimmed by whole word — never inside a Tamil grapheme cluster — until the composed prompt fits
   `MAX_IMAGE_PROMPT_CHARS`; the style clauses are never trimmed, because they carry the look of
   the whole video. A model description is bounded at 600 chars at parse time; the heuristic
   bounds its own at 18 words / 220 chars. If the style clauses alone exceed the budget that is a
   configuration bug and fails loudly rather than shipping a truncated prompt.

   The pipeline derives those clauses from the selected `StyleProfile` deterministically:
   `promptPrefix` is the prefix; palette hexes, measured line colour, background and composition
   form the suffix; `negative` is retained and gains any missing `text`, `watermark`, `logo` and
   `signature` terms. The worker re-validates the stored profile and requires the style to be
   ready, support the requested orientation, and be either workspace-owned or published before
   calling the planner.

**Artifacts:** `plan.json` plus ordered `scene` rows. The plan, rows, estimated `duration_ms`,
cursor advance and `create-vocal` enqueue commit together through `withStep`. **Ledger:** planner
tokens are not billed to the user in self-host mode. A zero-unit action writes no ledger row;
adapter/degradation provenance lives in the plan, and the step's runtime measurements land in
the attempt's `job_event` row (docs/04 §9).

**V2 dialects.** `create-scenes` normalises `ai-video-v3` and `ai-video` rows to one
`{script, size, style}` shape before planning. A V2 preset is expanded by
`apps/worker/src/v2/style.ts` into `planStyleFromProfile()` exactly like a stored V3 profile, so
there is no second planner or prompt format. `strong-swipe` is a scene-*to-scene* transition, but
the renderer's motion vocabulary is per scene; until the composer grows a real cross-fade it is
expressed as alternating `pan-left`/`pan-right`, while `smooth` keeps the planner's gentle
motion cycle. This is our interpretation, not a copied behaviour. The plan still must
reconstruct the script after the transition rewrite, so `concat(scenes.text)` is unchanged.

**Test hooks:** golden script → snapshot of scene count and scene durations; property test
"concat(scenes.text) preserves script"; fallback determinism test; V2 preset → deterministic
planner clauses and stable manifest id.

### 1b. `create-scenes` with a voiceover

If `voiceoverUrl` is present:

1. Download with the `voiceover/download` guardrails: HTTPS only (every redirect
   hop re-validated), the `AUDIO_EXTENSIONS` allow-list, `MAX_VOICEOVER_BYTES`
   (200 MB) enforced on both the declared `content-length` and the stream,
   bounded redirects and a 120 s ceiling. The extension also picks the mime
   sent to ASR.
2. ASR with word timestamps: the worker `POST`s the raw audio bytes to the media
   service's `/transcribe` (no multipart) and gets back the transcript, the
   detected language, sentence-level segments and **global** word timings
   (`services/media/app/asr.py`, faster-whisper local; a missing engine is a 503,
   silence-only audio a 502 — never an empty success). A `transcript.json`
   artifact lands under `<request_id>/` for debugging.
3. Transcript **is** the script. Each ASR segment becomes one scene, so cuts land on the
   speaker's sentence boundaries. The first scene starts at 0, scene *i+1* starts exactly
   where scene *i* ends (the pause before a sentence belongs to the scene that just spoke),
   and the last scene ends on the audio duration. Past `MAX_SCENES` (120), the shortest
   adjacent pair is merged repeatedly, so every remaining cut is still a sentence boundary
   and the transcript is preserved (`scenes.text` still reassembles it).
4. Image prompts are composed deterministically (`imagePromptFor`) from each span and the
   selected style; the plan records `adapter: heuristic` instead of pretending a model
   described cuts that were already decided by speech.
5. **No TTS is run.** `voiceId`/`voiceStyle` are ignored (committed behaviour).
6. The upload's bytes are written before the commit at
   `ws/<workspaceId>/videos/<videoId>/audio/narration.<ext>` (extension from the mime). The
   transaction writes the audio asset, the narration row (`word_timings` from ASR,
   `voice_plan.runs = []`, `pair = null`), the scene spans, the plan/duration and the cursor
   advance. `create-vocal` then advances without synthesising, charging or rewriting.
7. **Not built yet:** loudness normalisation and AAC 48 kHz re-encoding. The stored narration
   is the uploaded container as received (the asset records its real mime), so the render
   decodes the upload as-is. This is the one part of the original §5 design still missing.

---

## 2. `create-vocal`

**In:** stored scene text + the request's `voiceId` (a pair id) or the `TTS_PAIR` default.
**Out:** one encoded narration asset + global word timings + contiguous per-scene spans.

```
scene 1 text ──► buildNarrationPlan ──► runs ──┐
scene 2 text ──► buildNarrationPlan ──► runs ──┼──► POST /synthesize ──► master.mp3 + word timings
scene N text ──► buildNarrationPlan ──► runs ──┘
```

1. Resolve `voiceId` as a **voice pair** (`GET /voices/:pairId`). A pair is one speaker reading
   both Tamil and English (see [05 §3.5](./05-tts-tamil-mixed.md)); a bare engine voice id is
   rejected by the catalogue, and an absent `voiceId` falls back to `TTS_PAIR` (default
   `valluvar`).
2. Build the voice plan **per scene** with `buildNarrationPlan()` — runs, not sentences, so
   mid-sentence switching is allowed. Then `planToSegments()` **merges adjacent runs that share a
   voice and do not end at a full stop**: a language switch is a fact about spelling, and a pair
   is one speaker, so sending `நான் online தொழில்` as three calls is three prosody resets and three
   seams inside one sentence. A run ending in `.!?` still starts a new segment, so merging never
   cuts a sentence — it only refuses to cut one. On the 10-scene gate script this is 24 runs → 11
   calls.
3. Concatenate every scene's segments into one `POST /synthesize` request. The media service does
   the real work: cache each segment by `hash(engine, voice, text)`, trim silence, compress
   internal word *and* sentence pauses, insert punctuation-calibrated gaps, match loudness, stitch,
   and return one master plus global `start_ms`/`end_ms` per word. Response segments are
   index-ordered and map 1:1 to the requested segments.
4. Validate the response against the request (same count, text, voice, monotonic spans, words
   inside their run). A mismatch is a **permanent** upstream failure: repeating the call cannot
   fix it.
5. Re-derive scene spans from the **stitched master**, not the planner estimate. Scene *i* starts
   at its first run's `start_ms`; the gap before scene *i+1* belongs to scene *i*, so spans stay
   contiguous and the last scene ends exactly on the master duration. That duration is written to
   `video.duration_ms`, which is what images and captions consume.
6. Store the encoded master before opening the commit transaction. The transaction writes the
   `asset` row, the `narration` row (`word_timings`, `voice_plan`), the scene spans, the video
   duration, one ledger row and the cursor advance — nothing partial survives a crash. Both
   `narration.video_id` and `caption_track.video_id` are keys, so a re-run upserts rather than
   inserts.

**Selective re-narrate.** `POST /v1/videos/:id/narration` only accepts a `completed` video whose
narration is TTS (an uploaded voiceover is a `409`). Inside the row lock, `beginRevocal()` moves
three facts together: each changed `scene.text`, `video.request.body.script` (the new texts
joined by `' '`, re-validated against the request schema), and `video.plan.scenes[i].text` — the
last one because a later redraw checks scene rows against the plan. It records the changed
indexes in `video.revocal`, sets `processing`/`create-vocal` and enqueues that step in the same
transaction.

The step then rebuilds the **whole** plan and re-synthesises the whole master: a changed scene's
duration shifts every later scene, so the offsets cannot be patched. This is cheap because the
media service caches each segment by `hash(engine, voice, text)` — unchanged scenes are disk
hits. The ledger charges only the characters of the changed scenes. The commit clears
`video.revocal` and moves the cursor to `create-captions`, so the existing artwork is kept and
`advance()` does not send the video back through `create-images`.

**Artifacts:** `ws/<workspaceId>/videos/<videoId>/audio/narration.mp3` (the encoded master);
scene offsets live in `scene.start_ms`/`scene.end_ms` and the word timeline in
`narration.word_timings`.
**Ledger:** `action=tts`, `units=characters`, `unit_cost` from `TTS_UNIT_COST` (0 for self-host;
the row still records the characters).

**Implemented limits in P5.2:**

- `voiceStyle` is accepted by the contract but not applied by the media service yet.
- A `voiceoverUrl` request skips this step: `create-scenes` has already stored the uploaded
  audio and its ASR word timings (§1b), so `create-vocal` only advances. The upload is stored
  as received; loudness normalisation + AAC re-encoding is still a follow-up.
- There is one master file, not per-scene `scene-NNN` extracts; captions use the stored word
  timings, not separate scene audio.
- The worker reads the encoded master from `master_mp3_path`, so the worker and
  `services/media` must share `MEDIA_DATA_DIR` (the default single-host setup). Splitting them
  across hosts needs a media download endpoint first.

---

## 3. `create-images`

**In:** scene image prompts + style profile + size.
**Out:** one still per scene (+ optional motion file).

1. Compose the final prompt from style profile + scene prompt, and derive a deterministic seed
   (`hash(videoId, sceneIdx)`) so a redraw is reproducible. `create-scenes` already stores the
   style-composed prompt in `video.plan.scenes[i].imagePrompt`; `create-images` reuses it
   unchanged rather than prefixing the style twice.
2. Negative prompt from the style profile, always including `text, watermark, logo, signature`.
3. Generate at the target aspect. The current cross-scene guard is order-dependent, so P5.3
   processes scenes sequentially; a later bounded first-pass batch may use provider limits only if
   it preserves the same accepted-frame comparison semantics.
4. Post-process (`image/postprocess`): decode the exact-size RGB24 PNG the adapter's normalizer
   already produced, colour-correct toward the weighted style palette with one bounded LAB
   translation (≤6 ΔE), compute a soft 4×4×4 RGB histogram, compare it with the scenes already
   accepted, then store. Outliers regenerate once — see the quality guard below.
5. Optional `motion`: `kenburns-in|out|pan-l|pan-r|none`. P10 adds real image-to-video.

**Image boundary (built first, pipeline wiring lands in P5).**
`packages/contracts/src/image.ts` owns `ImageGenerationRequest` and `GeneratedImage`;
`apps/worker/src/ports/image.ts` owns `ImagePort`. A request is the final ≤1000-character prompt,
negative prompt, caller-owned deterministic seed, `landscape|portrait`, and the complete
`StyleProfile`. A result is non-empty RGB PNG bytes with exact width/height, size, seed,
`adapter`, and ordered `degradedFrom`. The schema rejects an orientation that disagrees with
`size`, output sides over 4096, unknown providers/fields, and malformed profiles.

The first real adapter is `image/procedural`, the no-key floor: 1024×576 landscape or 576×1024
portrait, deterministic geometry from `(seed, style.seedBase, prompt, negativePrompt)`, and only
colours from the measured palette (using measured ink for non-`none` outlines). It draws no
text/logo/watermark and encodes PNG directly with Node's built-in zlib — no network, GPU, ffmpeg
or native image package.
It is intentionally plain; its product guarantee is “a valid, reproducible, on-palette still
always exists.”

`image/cloudflare` is the hosted quality path: it posts the final prompt, caller seed and 1–8
steps to the account-scoped Flux Schnell endpoint, accepts only a bounded base64 JPEG/PNG/WebP,
then uses ffmpeg to centre-crop the provider's square output into the same 1024×576 / 576×1024
geometry and force an RGB24 PNG. Flux Schnell has no separate negative-prompt or aspect field;
the request's final `prompt` therefore carries the avoidance clauses, while `negativePrompt`
remains available to adapters that expose a native field.

`image/pollinations` uses the current authenticated `gen.pollinations.ai/image/{prompt}` endpoint
with canonical Flux Schnell, exact width/height and the caller seed. The key is a bearer header,
never a query parameter. It keeps the timeout active while streaming the body, rejects a declared
or streamed response over 25 MiB, requires matching JPEG/PNG/WebP MIME and magic, and then passes
through the same exact RGB24 normalizer. The old keyless `image.pollinations.ai/prompt` endpoint
is deliberately **not** the production default: a live probe on 2026-10-31 ignored
`nologo=true` and burned a visible `pollinations.ai` mark into the image. We do not strip provider
watermarks.

`image/comfyui` runs an operator-owned API-format workflow against a self-hosted ComfyUI server.
The workflow carries five explicit placeholders — prompt, negative prompt, seed, width and height —
which are replaced as typed JSON values without mutating the template; the configured output node
must produce exactly one image. The adapter follows ComfyUI's documented HTTP flow:
`POST /prompt` → poll `GET /history/{prompt_id}` → download `GET /view`. Polling keeps the adapter
dependency-free and resumable without a WebSocket package. One deadline covers submission, queue,
history bodies and download; 25 MiB plus MIME/magic checks bound the raster before the shared RGB24
normalizer. A timeout deliberately does not call ComfyUI's global `/interrupt`, because that route
can cancel another user's active local job. `fixtures/workflows/comfyui-sdxl-api.json` is a runnable
shape example, not a bundled model: its checkpoint name must match the operator's install, and Flux
or custom-node workflows can use the same placeholders.

`image/chain` + `image/factory` turn `IMAGE=cloudflare,pollinations,comfyui,procedural` into the
port. Order is the whole configuration: the first adapter that returns a schema-valid image wins and
the result's `degradedFrom` lists exactly the adapters that failed at runtime, in attempt order.
An adapter whose credentials/workflow are absent is **skipped at construction with a warning**, not
counted as degradation — a misconfiguration should look like a misconfiguration, not like a
provider outage. Unknown and duplicate names are ignored. When `IMAGE` is unset, or every requested
adapter is unconfigured, the chain is the procedural renderer alone, so zero-key operation still
completes. `ImageChainError` carries every diagnosis and is `retryable` only when *all* failures
were transient, matching the planner/vision chains. Scene storage remains.

**Post-processing (`image/postprocess`).** `packages/core/src/style/color.ts` owns the pure maths:
sRGB⇄CIELAB (D65), CIE76 `ΔE`, the weighted palette centroid, the bounded translation and the
RGB histogram. Correction is **one translation for the whole image**, never a per-pixel nearest-
colour remap: it moves the still's shading toward the palette without posterising it, and the
reported `deltaE` is the applied shift, clamped to exactly `maxDeltaE` (default 6) rather than
the float product `magnitude * (maxDeltaE / magnitude)`, which can round one ULP above the cap
and make the manifest schema reject a perfectly good frame. The histogram is 4×4×4 and
normalised, with **soft per-channel bins** — each value contributes to the two nearest bin centres
by distance — so a channel one byte either side of a bin edge does not read as a different palette.
Distance is total variation in `[0, 1]`: 0 identical, 1 disjoint.

**Artifacts:** `frames/0001.png …`, `frames/manifest.json` (accepted prompt, seed, adapter,
degradation provenance, hashes, palette correction and whether the consistency guard regenerated).
**Ledger:** `action=image`, `units=ceil(scenes/20)`, plus animation seconds if enabled.

**P5.3 implementation.** `apps/worker/src/steps/create-images.ts` re-parses the stored request and
`video.plan`, re-checks that the style is ready, visible to the workspace and supports the
requested orientation, and validates its `StyleProfile` again. It requires the stored scene rows to
match the plan one-for-one. Prompts, negative terms and seeds are built before any draw; every
request is schema-valid before an adapter sees it.

Generation and post-processing run **after** `withStep` claims the job and **before** the commit
transaction opens. Frames are processed in scene order because the quality guard compares each
still with the scenes already accepted; `IMAGE_CONCURRENCY` therefore does not apply to this pass
yet. A successful draw is decoded with ffmpeg, colour-corrected, hashed, and written under
`ws/<workspaceId>/videos/<videoId>/frames/0001.png …` together with
`frames/manifest.json`. The manifest is a disk artifact with a typed contract
(`sceneManifestSchema`), not an invented `asset.kind`: it records index, key, accepted prompt, seed,
adapter, `degradedFrom`, geometry, byte count, SHA-256, the applied ΔE and the consistency result.

The one commit writes one `image` asset per scene, links `scene.image_asset_id`, records
`action=image` with `units=ceil(scenes/20)` and `unit_cost` from `IMAGE_UNIT_COST` (0 on
self-host), and advances to `create-captions`. A disk-write failure stays retryable with no commit;
`ImageChainError` keeps the chain's `retryable` verdict; any other draw/decode failure is a
retryable `upstream_failed`. A stale duplicate delivery commits nothing.

**Quality guard:** the scene's histogram is compared with every already-accepted scene and the
**nearest** distance decides. Strictly greater than `consistencyThreshold` (default 0.35) is an
outlier, so a scene exactly on the threshold is consistent. An outlier is regenerated **once**,
same seed, with `, same character, same palette as previous scene` appended (the prompt is
truncated first if needed to stay within the 1000-character contract). A second attempt that is
still an outlier is accepted — the guard never retries twice, so it cannot spin against a
provider that keeps answering. The accepted prompt and the `regenerated` flag are what
`frames/manifest.json` records.

**V2 manifest id.** A V2 preset has no `art_style` row but the manifest still needs a
`styleId`. `v2StyleId()` hashes the preset name (FNV-1a) into an RFC-4122-shaped UUID, so the
strict schema holds and the same preset is recognisable across videos and machines. V3 continues
to record the selected `art_style.id`. The V2 branch also skips the art-style lookup entirely and
uses `v2StyleProfile(imageStyle, size)` for the negative clause, palette and seed.

**Redraw branch.** `POST /v1/videos/:id/scenes/:idx/redraw` (docs/07 §2.4) sets
`video.redraw = {sceneIdx, prompt?}` and enqueues this step on a `completed` video. The marker is
on the row because a job payload is only `{videoId}`; it is cleared by the same commit that
finishes the redraw, so a redelivered job cannot draw twice. When the marker is present the step
validates the plan and scene rows exactly as above, then draws **one** scene: the stored
`imagePrompt` plus `, <nudge>` (cut at the prompt ceiling), the same `sceneSeedFor(videoId, idx)`,
the style's negative terms and the palette correction. The quality guard's references are the
**other** scenes' histograms, decoded from their stored stills, so the new still is compared with
the set it joins rather than with itself.

The new frame replaces that scene's `frames/manifest.json` entry (the file keeps one frame per
scene, contiguous by `idx`) and the old asset row stays for audit. The commit inserts one `image`
asset, re-links `scene.image_asset_id`, charges `units=1`, clears `redraw`, and sets
`status='rendering'`, `step='render'` and enqueues `render` instead of advancing to
`create-captions`. Narration, caption rows, `concat(scenes.text)` and the word timings are
untouched: a redraw changes pixels only. A manifest whose frame count does not match the plan, or
a scene index outside it, is a fixed `internal` failure and commits nothing.

---

## 4. Art-style cloning (the "template" step)

Runs once when a style is created, not per video.

```
reference.mp4
   │ ffprobe: duration, fps, resolution, audio
   │ reject if < 30s, no audio, or > 10 min
   ▼
frame sampling (scene-change detection, 8–24 frames, plus 3 evenly spaced)
   ▼
┌──────────────────────────────┐
│ vision pass (VLM)            │  palette, medium, line weight, shading,
│                              │  background treatment, composition,
│                              │  typography presence, recurring characters
└──────────────┬───────────────┘
               ▼
┌──────────────────────────────┐
│ numeric pass (no model)      │  k-means palette (hex + %), stroke density,
│                              │  edge energy, saturation/contrast stats,
│                              │  aspect + safe-area behaviour
└──────────────┬───────────────┘
               ▼
StyleProfile (jsonb) ──► preview grid + 6 s preview clip ──► status=ready
```

**Frame sampling** (`apps/worker/src/art-style/frame-sampling.ts`) uses ffmpeg's
`scdet` filter at `threshold=30` (0–100 scale, the same cut sensitivity as the
old `scene > 0.3`), captures one frame per detected cut plus frames at 25 / 50 /
75 % of the duration, deduplicates anything within 1 s, and caps at 24 frames.
`scdet` rather than `select=scene` + `showinfo` because current ffmpeg builds no
longer print `scene_score` in `showinfo`, and the select-based version silently
returned **zero** cuts on a real video — the failure was invisible to a mocked
test. A reference with fewer than eight cuts is padded with evenly spaced frames
rather than rejected; only a video too short to hold eight distinct frames (the
1 s rule) fails.

**Numeric pass** (`packages/core/src/style`, no model, no I/O). Measure these
metrics on every sampled frame, then average across frames — except the palette:

| Metric | Definition |
|---|---|
| `palette` | k-means over the pixels of **all frames at once** (5 colours, weights = pixel share, `#rrggbb`). Per-frame palettes would give a different channel colour per scene. Seeded farthest-point, so identical input gives identical hexes. |
| `line.edgeEnergy` | mean Sobel gradient magnitude of luma, divided by the maximum a 0/255 step can produce. A flat frame is 0. |
| `line.strokeDensity` | share of pixels that are **both** dark (luma < 60) **and** on an edge (gradient ≥ 0.15 of the maximum). Ink lines, not shadows: a large flat black shadow scores 0. |
| `tone.saturation` | HSV saturation `(max−min)/max`; grey/black/white are 0. |
| `tone.contrast` | local luma range of the 3×3 neighbourhood over 255 — two-tone art scores high where global deviation would not. |
| `tone.brightness` | luma over 255. |
| `aspect` | native frame size, ratio and orientation (`landscape` for ratio ≥ 1, so square counts as landscape). |
| `safeArea.edgeContentRatio` | share of the outer `margin` (default 8 %) band that differs from that band's median colour by more than 32 in RGB. |

`tone.*` reports `{mean, p95}` per frame, averaged across frames (not a pooled
percentile — documented because that is a real difference).

**Honest limitation:** `edgeContentRatio` is a *proxy* for safe-area behaviour,
not a composition detector. A busy full-bleed photo and a deliberate full-bleed
illustration score the same; it only answers "does the subject touch the edge".

**Vision pass** (`apps/worker/src/art-style/vision`, docs/06 §1.5). A VLM
describes only what pixels cannot: medium, line weight/texture, shading,
background treatment, composition, typography and recurring characters.

- `STYLE=cloudflare,gemini,heuristic`; the first healthy adapter wins and the
  answer records `degradedFrom`, same pattern as the planner. Missing
  credentials skip an adapter with a warning that names the variables.
- At most **6 frames**, evenly spread with the first and last included, encoded
  as JPEG at a **384 px** long edge (`frames.ts`). Six frames cost a fraction of
  24 and the description barely changes between adjacent frames.
- The prompt (`prompt.ts`) **forbids palette and hex colours** (measured, not
  guessed), timings/audio, and characters that do not recur. Enum values are
  spelled out literally; a model that invents one is rejected.
- `parse.ts` tolerates fences and surrounding prose but validates the object
  with `styleVisionAnswerSchema`. Unknown keys are **stripped** (models
  volunteer `palette`/`line.color`; failing over that would waste a good
  answer), while an invalid enum or a missing key is fatal (`VisionResponseError`).
  The chain then degrades to the next adapter.
- `heuristic.ts` is the floor and never pretends: `medium: "unknown"`, unknown
  texture, no characters, no typography. It turns measured stroke density and
  local contrast into honest clauses ("thick outlines", "flat colour areas") and
  leaves anything it cannot see unknown.

`line.color` is filled by the merge step from the *measured* palette (nearest
colour to the described ink), never by the VLM — otherwise a model would invent
`#141414` for art that has no such pixel.

**Observed vs assumed:** the numeric metrics above were run against a real
ffmpeg clip (docs/09). The vision adapters are proven against recorded HTTP
request/response shapes only; no `CLOUDFLARE_API_TOKEN` or `GEMINI_API_KEY` was
available locally, so description *quality* on a real channel reference is not
yet measured. The heuristic path was run on the same real frames.

`StyleProfile` (our schema in `packages/contracts/src/style-profile.ts`;
numeric half in `art-style.ts`, vision half in `style-vision.ts`; stored in
`art_style.profile`):

```jsonc
{
  "version": 1,
  "medium": "flat vector cartoon",
  "promptPrefix": "flat 2d cartoon illustration, thick black outlines",
  "palette": { "hex": ["#1b2a41", "#f2c14e", "#e4572e"], "weights": [0.5,0.3,0.2] },
  "line": { "weight": "thick", "color": "#1b2a41", "texture": "clean" },
  "shading": "cel",
  "background": "simple gradient, low detail",
  "composition": "centered subject, eye-level, medium shot",
  "characters": [{ "id": "hero", "description": "young man, red hoodie, short black hair" }],
  "typography": { "present": true, "style": "bold sans, white with black outline" },
  "negative": "photo, 3d render, text, watermark, extra fingers",
  "seedBase": 1337,              // FNV-1a of the fields above; never random
  "measured": {                  // numeric fields not already top-level
    "line": { "strokeDensity": 0.08, "edgeEnergy": 0.14 },
    "tone": {
      "saturation": { "mean": 0.41, "p95": 0.86 },
      "contrast": { "mean": 0.18, "p95": 0.52 },
      "brightness": { "mean": 0.44, "p95": 0.81 }
    },
    "aspect": { "width": 1920, "height": 1080, "ratio": 1.7778, "orientation": "landscape" },
    "safeArea": { "edgeContentRatio": 0.06, "margin": 0.08 },
    "frameCount": 11
  },
  "source": { "adapter": "cloudflare", "degradedFrom": [] }
}
```

**Merge** (`apps/worker/src/art-style/merge.ts`; the pure `lineColorFor` /
`seedBaseFor` helpers live in `packages/core/src/style/profile.ts`, because
`packages/core` may not import contracts):

- **Numeric wins palette and ink.** `palette` is copied unchanged. `line.color`
  is the darkest measured palette colour (Rec. 709 luma; ties keep the
  higher-weight entry) and the schema rejects any profile whose ink is not in
  `palette.hex`. A model never gets to invent `#141414`.
- **Vision wins description.** medium, prompt prefix, line weight/texture,
  shading, background, composition, characters, typography, negative. An
  honest `medium: "unknown"` stays unknown.
- **`measured`** keeps `line`, `tone`, `aspect`, `safeArea` and `frameCount` for
  audit and re-merge; `palette` is not duplicated.
- **`source`** keeps the vision adapter and its `degradedFrom` order, so a
  fallback build is explainable without logs.
- **`seedBase`** is FNV-1a over prompt-relevant fields only: palette **hexes**
  are sorted and deduped, weights are excluded, and `measured`/`source` are not
  inputs. Float drift or a tone change cannot move a preview seed.
- `version: 1` is a literal; a meaning change bumps it. The whole object is
  parsed through `styleProfileSchema` before it is written to
  `art_style.profile`, so a bad merge fails at the boundary.

**Build job + previews.** `POST /v1/art-styles` stores the upload as the
server-generated key `references/<styleId>.mp4|mov`; the client filename never
becomes a path. The `art_style(status='building')` insert and the
`build-art-style` pg-boss send share one Postgres transaction, so there is no
row that can wait forever because its enqueue was lost. The API and worker both
resolve that key under the same `DATA_DIR` (`./.data` by default).

The worker runs `sample → numeric → vision → merge → previews → verify`. A
sample may contain 8–24 frames; previews take an evenly spread set of eight,
including the first and last, and add a ninth measured-palette card:

- `preview.png` is a 3×3 contact sheet at 1280×720 (or 720×1280 for a portrait
  reference). When a landscape style also offers portrait, a second
  centre-cropped `preview-portrait.png` is written.
- `preview.mp4` shows those same nine cells in sequence for exactly 20 frames
  each: 180 frames / 6.000 s at 30 fps, with no audio stream. It is a reference
  preview until `ImagePort` exists; it does not pretend generated scenes exist.
- ffprobe must decode each PNG at the expected size and report exactly one
  180-frame, 30 fps, silent video stream for the clip. Only after those checks
  pass does the worker write the profile/preview keys and set `status=ready`.

The queue uses `singletonKey=styleId`; an already-ready row is a no-op. A failed
stage marks the row `failed` **and rethrows**, so pg-boss's one configured retry
actually runs. Resolving a `{status:'failed'}` value would incorrectly mark the
job complete and disable the retry.

**Honest limitation:** this is *style locking by description + palette + character bible*, not
a trained model. It will look consistent and on-brand, but it will not reproduce a specific
artist's linework pixel-for-pixel. LoRA/finetune per style is the upgrade path (P10), and it
needs GPU time — a paid accelerator or a local GPU, never a hard dependency.

**Rejection rules (committed):** < 30 s, silent video, unreadable file → 400 with a clear message
telling the user what to upload instead.

---

## 5. `create-videos` — Video Clip Generation (NEW)

**In:** scene image prompts (from `create-scenes`) + style profile + size + narration duration.
**Out:** one video clip per scene (MP4/WebM), replacing still images in the timeline.

This step replaces `create-images` when video generation is configured. The pipeline
uses the same chain pattern: `VIDEO=luma,pollinations,procedural-video`.

```
scene 1 prompt ──► VideoPort.draw() ──► clip_0001.mp4 (4–8 s)
scene 2 prompt ──► VideoPort.draw() ──► clip_0002.mp4 (4–8 s)
…
scene N prompt ──► VideoPort.draw() ──► clip_NNNN.mp4
```

1. **Compose video prompt** — reuse the scene's `imagePrompt` as the base, append motion
   directives (`cinematic camera movement, 5s, 30fps`), and the style's negative clauses.
2. **Generate clips** — call `VideoPort.draw()` for each scene in order. The chain
   (`VIDEO=luma,pollinations,procedural-video`) tries each adapter until one returns
   a schema-valid clip.
3. **Normalize** — ffmpeg decode → centre-crop/resize to target aspect → exact duration
   (scene's `end_ms - start_ms`) → encode H.264 + AAC → store as `kind: 'video'` asset.
4. **Timeline update** — each clip replaces the corresponding still in the OTIO timeline.
   The OTIO timeline (stored in `video.timeline` JSONB) now references video clips
   instead of still frames.

**Adapters:**
- `video/luma` — Luma Dream Machine API (30 free gens/month, 5s clips, 720p/1080p)
- `video/pollinations` — Pollinations video endpoint (unlimited, lower quality)
- `video/procedural` — fallback: Ken Burns on still images (always works, zero keys)

**Artifacts:** `clips/0001.mp4 …`, `clips/manifest.json` (accepted prompt, seed, adapter,
degradation provenance, hashes, duration, geometry). **Ledger:** `action=video`,
`units=ceil(scenes/20)`.

---

## 5b. `create-images` (Legacy — Still Images Only)

**In:** scene image prompts + style profile + size.
**Out:** one still per scene (+ optional motion file).

This step runs when `VIDEO` is unset or all video adapters are unconfigured.
It produces still frames that the renderer animates with Ken Burns motion.

[Existing create-images content continues...]

**In:** narration word timings, caption template, `captions` flag, word limit, emoji setting.
**Out:** `captions.ass`, `captions.srt`, `captions.vtt`, `captions.json`.

1. Group words into cues by template rules: max chars/line, max lines, max words, punctuation
   priority, never break a Tamil grapheme cluster.
2. Karaoke styling: per-word highlight spans (`\k`) so the current word pops.
3. Emoji sprinkling: only on emphasis words, only from an allow-list, ≤1 per 2 cues (opt-in).
   The list is curated in `packages/core/src/emoji.ts` (ten emoji, distinct topic words in
   English and Tamil, never frequent function words). Selection is deterministic: scan a cue
   from its last word backwards; the cue-final word is the natural stress position, while a
   mid-cue word needs an explicit `!`, `?`, `…` or ALL-CAPS Latin form. Chosen cues are at
   least two apart (configurable upward), and the emoji is a separate `Cue.emoji` field — it
   never enters `Cue.words` or `Cue.lines`, so text reconstruction stays exact. Already
   decorated cues are preserved, making the pass idempotent.
4. Render `ASS` with the **bundled** variable fonts (`NotoSansTamil-Variable.ttf`,
   `NotoSans-Variable.ttf`, and `NotoEmoji-Variable.ttf`), explicit `ScaledBorderAndShadow`,
   and libass's fallback chain,
   so Tamil shaping is correct. The files retain their internal `Noto Sans Tamil` / `Noto Sans`
   / `Noto Emoji` family names; the emoji is wrapped in an inline `\fnNoto Emoji` override so
   rendering does not depend on host fallback order. `packages/art/fonts/fonts.conf` exposes
   only the `ttf/` directory. Noto Emoji is monochrome by design, so the glyph inherits the
   caption's primary colour instead of forcing a colour bitmap font.
5. `--copyts`/timing accounted for the audio's actual start.

Sidecars are pure serializers over the same validated cues
(`packages/core/src/caption-export.ts`), never four independently regrouped transcripts:

- **SRT** — numbered cues, `HH:MM:SS,mmm`, authored line breaks retained.
- **WebVTT** — `WEBVTT`, numbered cues, `HH:MM:SS.mmm`, same lines.
- **ASS** — the existing styled karaoke writer; export requires PlayRes dimensions.
- **JSON v1** — strict `{version:1,durationMs,cues[]}`; each cue has a sequential index,
  milliseconds, raw `lines`, word timings and optional separate emoji. No path, storage key or
  database field is exported.

SRT/VTT append an already-selected emoji to a **copy** of the final display line; raw cue lines
and JSON remain unchanged. All serializers reject empty, overlapping or non-monotonic cues,
line/word drift, fractional timings, embedded newlines and an emoji that is not one grapheme
cluster. Output uses UTF-8/LF, stable MIME/extension metadata and exactly one trailing newline.
The API route that serves stored sidecars remains P6; P4 supplies and verifies the serializers.

**Ledger:** `action=subtitles`, `units=1` per video (20 credits, as specified).

**P5.4 implementation.** A V3 request with `captions:false` still crosses the stable
`create-captions` cursor, but it advances without loading narration, writing files, creating a
track or charging a zero-value row. With captions enabled, the worker selects the requested
template; an omitted id temporarily uses built-in `-1` until workspace "last used" preferences
land. Built-ins (`workspace_id=null`) are global, while a custom template must belong to the
video's workspace. A stored `captionSpec` from the request is merged **over** the template's spec
before grouping, so the editor's saved word limit/emoji reaches the cues, the four sidecars and
the burned-in ASS. `POST /v1/videos/:id/captions` (docs/07 §2.4) rewrites that spec and re-enqueues
this step on a completed video; the same commit rewrites the sidecars and queues `render`, so the
MP4 picks up the new style without re-synthesising audio or redrawing artwork.

The worker validates the stored narration and requires positive, ordered, non-overlapping global
word spans inside the master duration. Cue grouping uses the template's `wordLimit`/`maxLines`
(defaults 6/2) and a conservative grapheme-cell line budget of 32 landscape or 18 portrait. A
single wider word fails `unprocessable` rather than splitting a Tamil cluster. Emoji decoration
then runs once, and **that one cue list** feeds all four existing serializers. The JSON sidecar is
parsed back through `captionJsonExportSchema` before any disk write, while the persisted
`caption_track.cues` stores the same lines, words, times and optional emoji without the JSON-only
one-based index.

ASS always uses a 1080p design canvas (1920×1080 or 1080×1920), independent of the requested
render resolution. libass scales `PlayRes` for 2K/4K, so re-rendering can reuse the exact caption
artifact. The four UTF-8/LF files are written before the transaction under the documented keys.
One fenced commit inserts four `caption` assets, the lossless cue track, `action=subtitles` with
one unit and `SUBTITLE_UNIT_COST` (default 20), then moves the cursor. When the request carried
`render`, it becomes `status=rendering`, `step=render` and one render job is enqueued. When the
request omitted `render` (an editable project, docs/01 §2), the same commit instead sets
`status=completed`, `step=null` and enqueues nothing. Deterministic keys make a partial disk retry
safe; a stale delivery writes, charges and enqueues nothing.

---

## 6. Editor Workflow (NEW)

After `create-captions` (when `render: false`), the video reaches `status=completed`,
`step=null`, `render: true`. The editor is now available at the returned `editorUrl`.

### 6.1 Editor URL & OTIO Timeline

```
GET /v1/videos/:id/editor  →  redirects to studio at /editor?id=<videoId>
```

The editor loads the **OTIO timeline** from `video.timeline` (JSONB):

```jsonc
{
  "OTIO_SCHEMA": "Timeline.1",
  "name": "Police Officer Video",
  "global_start_time": 0,
  "duration": 79824,
  "tracks": [
    { "name": "Video", "kind": "Video",
      "children": [
        { "name": "Scene 1", "source_range": { "start_time": 0, "duration": 12323 },
          "media_reference": { "external_url": "ws/.../clips/0001.mp4" } },
        { "name": "Scene 2", "source_range": { "start_time": 12323, "duration": 14455 },
          "media_reference": { "external_url": "ws/.../clips/0002.mp4" } }
      ]
    },
    { "name": "Audio", "kind": "Audio",
      "children": [
        { "name": "Narration", "source_range": { "start_time": 0, "duration": 79824 },
          "media_reference": { "external_url": "ws/.../audio/narration.mp3" } }
      ]
    },
    { "name": "Captions", "kind": "Subtitle",
      "children": [ { "name": "Cue 1", "source_range": {...}, "metadata": { "lines": [...], "emoji": "🔥" } } ]
    }
  ]
}
```

### 6.2 Editor Capabilities

| Feature | Implementation |
|---------|----------------|
| **Multi-track timeline** | Remotion (React) embedded in Svelte via iframe; tracks: Video, Audio, Captions, Music |
| **Frame-accurate preview** | Remotion Player at 30/60fps; scrub, play, loop, frame-step |
| **Trim clips** | Drag clip edges → updates OTIO `source_range` |
| **Reorder clips** | Drag-drop on timeline → reorder track children |
| **Replace clip (prompt)** | Right-click clip → "Regenerate" → prompt input → calls `create-videos` for that scene |
| **Adjust audio** | Volume envelope, ducking toggle on music track |
| **Caption edit** | Click cue → edit text, timing, style; saves to `caption_track` |
| **Save** | POST `/v1/videos/:id/timeline` → updates `video.timeline` JSONB |

### 6.3 Save & Re-render

```
POST /v1/videos/:id/timeline
{ "timeline": { ... OTIO JSON ... } }
```

- Validates OTIO schema
- Updates `video.timeline` JSONB
- Returns 200

```
POST /v1/videos/:id/render
{ "resolution": 1080, "frameRate": 30, "format": "standard" }
```

- Sets `status=rendering`, `step=render`
- Enqueues `render` job
- Render step reads OTIO timeline (not scene rows) and composes video clips

---

## 7. `render` (Video Clips + Audio + Captions)

**In:** OTIO timeline (from `video.timeline` JSONB) + `{resolution, fps, format}`.
**Out:** mp4 (+ optional green-screen mp4) + thumbnail + srt/vtt sidecars.

The render step now reads the OTIO timeline from `video.timeline` (not scene rows):

```
Video track clips ──► concat filter (video only, exact frames)
+ Audio track: narration.mp3 + optional music bed (sidechain-ducked)
+ Subtitle track: ASS burn from caption track
→ libx264 -preset medium -crf 18 (1080p) / 16 (2K/4K)
→ +faststart, yuv420p, stereo AAC-LC 192k / 48 kHz
```

`packages/core/src/render.ts` now:
1. Parses OTIO timeline from `video.timeline`
2. Validates: video track children are contiguous, match narration duration
3. Builds ffmpeg filter graph: concat video clips → mix audio → burn ASS
4. Returns complete argument vector

`packages/art/src/render.ts` spawns ffmpeg with bounded timeout, verifies output
(duration within 100ms, exact frame count, fps, resolution, codecs).

**Still-image fallback** — if `video.timeline` is absent (legacy videos), the renderer
falls back to the Ken Burns path using `scene` rows and `frames/*.png`.

**Music bed.** `music` is an upload key (`uploads/<uuid>` from `POST /v1/files`), resolved under
the storage root by `resolveStorageKey` (which rejects traversal) and required to exist before
ffmpeg runs — a missing bed is an `invalid_request` step failure, not a retryable encoder error.
The plan adds it as an input after the narration with `-stream_loop -1`, trims it to the video
duration, applies `gainDb` (a plain `volume` gain, −30…0 dB) and, when `ducking` is on, feeds it
through `sidechaincompress` keyed on the narration (`asplit` of the voice) before
`amix=inputs=2:duration=first:normalize=0`. `normalize=0` is load-bearing: `amix`'s default
halves both inputs, which would quietly drop the narration 6 dB. Without `music` the graph is
unchanged and the narration is still mapped straight from its input. Real-ffmpeg test
(`packages/art/src/render.test.ts`): a 0.5 s bed against a 2 s video is still measurable in the
last half second, the bed band is >6 dB lower with ducking, and the voice band is unchanged.

Audio output is explicitly `AAC-LC`, 48 kHz, **stereo** (`-ac 2`) even when narration input is
mono. The duplicated centre voice is deliberate compatibility: a locally generated mono AAC
stream decoded correctly in ffmpeg but was silent in the user's desktop playback path. Real
render tests therefore probe and require two output channels rather than trusting codec presence.

Variants by `format`:
- `standard` → normal composition; video clips from OTIO timeline.
- `greenscreen` → a generated, frame-exact `#00FF00` source replaces every video clip;
  narration is mapped at input 0, and ASS captions remain burned on top.

The profile matrix is a hard contract: 30 or 60 fps × 1080, 1440 (2K) or 2160 (4K). The
resolution is the short edge: landscape dimensions are 1920×1080, 2560×1440, 3840×2160;
portrait dimensions are 1080×1920, 1440×2560, 2160×3840. Pure tests build all six fps/
resolution combinations. Real ffmpeg covers standard 1080/30 and captioned greenscreen
portrait 4K/60.

Thumbnail extraction runs only after the final MP4 verifies. ffprobe supplies duration and
source geometry; pure `packages/core/src/thumbnail.ts` chooses the frame at **25%** (past a
typical opening transition but still representative) and caps the long edge at 1280 without
upscaling or changing aspect. `packages/art/src/thumbnail.ts` seeks that exact millisecond,
Lanczos-scales one RGB PNG, strips metadata and writes `<output>.part`. It verifies the PNG
signature plus IHDR dimensions before atomically renaming it, so a killed/retried extraction
cannot publish a truncated thumbnail. Re-running the same source/path must produce identical
bytes.

`apps/worker/src/steps/render.ts` is the step itself. It reads `video.timeline` (OTIO),
validates that the video track tiles the narration exactly (contiguous, duration matches),
and refuses to render unless every video track child has a valid media reference. Those are
refuse-early `internal` failures with no commit. ffmpeg or thumbnail failures stay retryable
(`upstream_failed`) and also write nothing. The MP4 and PNG are written under the deterministic
keys in [03 §5](./03-architecture.md) before the one commit, which inserts both asset rows,
the completed `render` row, sets `video.video_url`/`duration_ms`, charges and advances;
`render` is last, so `advance()` means `status=completed`, `step=null`. A stale duplicate
delivery writes and charges nothing. Captions are burned only when a `caption_track` row exists,
and the font directory is always the bundled Noto one (`BUNDLED_CAPTION_FONTS_URL`), never the
host fontconfig.

**Ledger:** `action=render`, `units=minutes`, 10 cr/min @30fps, 20 @60fps; `RENDER_UNIT_COST`
overrides the 10 (60 fps still doubles it).

---

## 7. Idempotency & resume, concretely

```ts
// apps/worker/src/steps/create-images.ts (shape)
const result = await withStep(deps, videoId, 'create-images', async (ctx) => {
  const missing = await missingScenes(ctx.db, videoId);      // reads, outside the tx
  if (missing.length === 0) return { reused: true };         // nothing done, nothing charged
  const results = await imagePort.drawAll(missing);          // network, never inside a tx
  await ctx.transaction(async (tx) => {
    for (const r of results) insertSceneImage(tx.db, r);     // artifacts
    await tx.charge({ action: 'image', units: 2, unitCost: 1.5 }); // money
    await tx.advance();                                      // cursor + next job
  });
});
```

`withStep` (`packages/queue/src/step.ts`) resolves with one outcome:

| Outcome | Meaning |
|---|---|
| `committed` | the body opened exactly one commit and it landed |
| `reused` | the body reported the work already exists; cursor advances, nothing charged |
| `stale` | `video.step` has already moved past this job — drop it |
| `locked` | another attempt holds a live `job_lock` — drop it (`retryAfterMs` says when it expires) |
| `superseded` | this attempt lost the lock race; it rolled back and must not touch anything |
| `failed` | a permanent failure was recorded on the video |
| `missing` | the video was deleted while the job was queued — drop it |

Rules the helper enforces, so a step cannot forget them:

- **One commit.** `charge()` and `enqueue()` exist only on the commit handle; an artifact write
  without a cursor update, or a ledger row outside the state change, is not expressible.
- **The lock is a fence, not a mutex.** A live lock is respected; an expired one is taken over
  with `attempt + 1`. The commit re-checks that the lock still carries *our* attempt, so a worker
  descheduled past the TTL can only roll back. `attempt` fences one lock's lifetime and resets
  when the lock is released — it is not a retry counter.
- **Failures release the lock.** A permanent failure records `status=failed`, `error` and keeps
  the step as the resume point; a retryable one rethrows to pg-boss untouched. Either way the
  next attempt can claim immediately instead of waiting out the TTL.

Because a step commits once, **a crash redoes that step**: artifacts, ledger and the next job
are rolled back together, so there is no partial scene list to skip and no charge to double.
Artifacts from *earlier* steps survive, which is what makes "retry after `failed`" cheap.

A hard kill (`SIGKILL`) leaves the job `active` and its `job_lock` row behind, so recovery is
time-based. The queue's 1 h `expireInSeconds` must stay longer than the 30 min lock TTL: when
pg-boss expires the job, the old lock has already lapsed and the retry takes it over with
`attempt + 1`. If the lock were still live the retry would be answered `locked` and dropped,
stalling the video. The killed attempt never opened its commit transaction, so the rerun is
the first charge. `steps/pipeline-resume.db.test.ts` proves this by SIGKILLing a real worker
process inside TTS, fast-forwarding both clocks, restarting the worker and observing one
artifact set and one debit.

- Re-render → new `render` row, same timeline, only render units charged.
- Retry after `failed` → `step` names the resume point.

---

## 8. Timing budget (5-minute Tamil video, self-host, free engines)

| Step | Warm | Cold | Notes |
|---|---|---|---|
| create-scenes | 2–6 s | 2–6 s | one LLM call + repair |
| create-vocal | 45–90 s | 3–6 min | ~40 runs, edge-tts is network-bound; IndicF5 slower |
| create-images | 60–150 s | 2–5 min | ~35 scenes; free image tiers are the bottleneck |
| create-captions | < 1 s | < 1 s | pure TS + one ASS write |
| render 1080p | 30–60 s | 1–3 min | CPU; 4K is 3–4× |
| **total** | **~3 min** | **~10 min** | comfortably under the documented "3 hours" ceiling |

---

## 9. Observability

Every step attempt appends one row to `job_event` (docs/03 §3) once its outcome is decided:

```sql
job_event (video_id, step, attempt, outcome, error, duration_ms,
           adapter, items, ok, failed, bytes, cost_units, degraded_from, created_at)
```

`outcome` is one of `committed`, `reused`, `stale`, `locked`, `superseded`, `failed`,
`retryable` (plus `missing`, which is defined but never recorded — there is no video row to
attach it to). Steps attach their own measurements through `ctx.observe(...)`:

| step | metrics it reports |
|---|---|
| `create-scenes` | planner `adapter`, scene `items`, `degradedFrom` chain |
| `create-vocal` | TTS segment `items`, master audio `bytes`, character `cost_units` |
| `create-images` | image `adapter`/`degradedFrom`, `items`/`ok` frames, total `bytes`, lot `cost_units` |
| `create-captions` | cue `items`, export `bytes`, `cost_units` = 1 |
| `render` | scene `items`, output `bytes`, minute `cost_units` |

Writes are best-effort: a failed insert is logged, never fatal — telemetry must not turn a
finished step into a failed one. `duration_ms` is wall-clock from claim to outcome. Nothing
reads `job_event` back into pipeline state; the editor's "why did this fail" panel and the ops
playbook (docs/10 §4) read it as data only.
