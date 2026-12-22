# 09 — Roadmap

Ordered work. One task at a time, code → test → next.
Every phase has a **gate**; a phase is not started until the previous gate is green.

Legend: `[ ]` todo · `[~]` in progress · `[x]` done

---

## P0 — Foundation

Goal: the repo can build, migrate, queue and serve, with the new name and the shared contracts.

- [x] Rename package scope `@stickman/*` → `@facelesspro/*`; update `tsconfig` paths, `vitest`
      alias, workspace deps; regenerate `package-lock.json`; keep service ids consistent
      (`facelesspro-api`, `facelesspro-media`). Compose user/db renamed to `faceless` to match
      `.env.example`; the `stickman` art-style fixture keeps its name (content, not scope).
- [x] `packages/contracts`: zod schemas for every request/response in
      [01](./01-product-spec.md) §3–§9, plus DB row types. 48 tests, three files:
      `requests` (all templates + defaults + cross-field rules), `transport` (errors, webhooks,
      media-service and timeline shapes), `db` (one row per table). Limits and enums live in
      `common.ts` so api, worker, web and mcp cannot disagree.
- [x] `packages/core` public API surface (barrel `index.ts`) — no behaviour change yet.
      Already present and complete (`plan.ts` and `numbers.ts` were exported when they landed);
      verified rather than rewritten.
- [x] Postgres + Drizzle: schema from [03](./03-architecture.md) §3, migration runner
      (`npm run db:migrate`), seeded built-in caption templates + a `selfhost` dev workspace.
      **Plans are code, not rows** ([03](./03-architecture.md) §3 has no plan table), so
      "seeded plans" was wrong wording and is corrected here rather than faked with a table.
      17 tables, one committed migration, `schema.test.ts` (table/column/enum parity with the
      contract rows) + `timestamp.test.ts` + `client.test.ts` (20 tests).
      Verified by running it: migrate twice → `17 tables, 1 migrations applied, 3 new templates`
      then `0 new templates`; a drizzle insert→select round-trip parses through
      `videoRowSchema`.
      That is the dated P0 artifact. P4 added immutable IDs -4…-6; a new clean database now seeds
      six, while an existing P0 database idempotently inserts only the three new rows.
- [x] pg-boss wiring: `enqueue`, `consume`, `withStep` helper (idempotency + lock + ledger tx).
      One queue per step, named after the step id, so the queue vocabulary cannot drift from
      `video.step`. `withStep` claims under a row lock, fences the commit with
      `job_lock.attempt`, and gives the body exactly one commit handle (`charge`, `enqueue`,
      `advance`). Verified against real Postgres: 14 integration tests (`npm run test:db`)
      including rollback-after-enqueue and two concurrent jobs running the body once, plus 12
      hermetic tests for names/payload/policy. `test:db` is deliberately outside the gate.
- [x] `apps/worker` skeleton with a no-op `ping` step; `apps/api` `/health` reports db + queue.
      `ping` is its own queue (`retryLimit: 0`), not a `video.step`: the step tuple is a public
      contract and a smoke test must not widen it. `startWorker({ boss })` consumes it through
      `consume()`, and `stop()` calls `offWork` so Ctrl-C drains instead of abandoning a job.
      Pipeline step handlers land in P5; until then a step job stays queued rather than being
      failed by a handler that does not exist.
      `/health` runs two injected probes under a 2 s deadline each: `select 1` for db, and
      `checkQueues()` for the queue — which reads pg-boss's own `queue` table and requires all
      five step queues plus `ping`, because "TCP connect worked" cannot see a missing queue.
      `200 {status:"ok", db:"ok", queue:"ok"}` / `503 degraded` with the failing component
      named. Body is `healthSchema` from `@facelesspro/contracts`. `media`/`storage` join the
      shape when those ports exist. `npm run ping` enqueues and polls until completed, so the
      artifact check is an exit code.
- [x] `npm run gate` script; eslint import boundaries; `.env.example` rewritten.
      `gate = typecheck && lint && test`; eslint 10 + typescript-eslint 8, flat config, no
      type-aware rules (so it stays ~2 s). Boundaries are rules, not prose: `core` may import
      only relative files and may not touch `Date`/`process`/`fetch`/`Math.random`; `contracts`
      may import `zod` only; no package imports an app; no deep `@facelesspro/*/src/*` imports;
      the api/worker may not import `pg-boss` (the api not `pg`/`drizzle-orm` either).
      `test:unit`/`test:contract` were **not** created: one `test` suite runs everything
      hermetic, and the split becomes a vitest project when a suite needs different isolation
      ([08](./08-testing.md) §2 says so).
      `.env.example` rewritten: ASCII section banners, no trailing-comment traps, `PGBOSS_SCHEMA`
      documented, `FONTCONFIG_FILE` commented until P4 ships the config, script/test knobs
      (`PYTHON`, `TTS_PORT`, `TTS_PAIR`, `TTS_OUT_DIR`, `RUN_LIVE`) listed.
- [x] CI workflow: gate + pytest on push.
      `.github/workflows/ci.yml`, two jobs: `gate` (node 22 — the `engines` floor — with
      `actions/setup-node` npm cache, `npm ci`, `npm run gate`) and `python` (3.12 per plan.md
      §5, pip cache keyed on `services/media/requirements*.txt`, `apt-get install ffmpeg`,
      `ruff check app tests`, `python -m pytest`). `permissions: contents: read`,
      `concurrency: ci-${{ github.ref }}` cancels a superseded run, `workflow_dispatch` for
      manual runs. `test:db`, `test:live` and `sample:tts` stay out, as
      [08](./08-testing.md) §2 requires. No branch filter: pushing any branch runs it.

**Gate:** `docker compose up -d && npm run db:migrate && npm run gate` green from clean clone;
`/health` shows `{db:"ok", queue:"ok"}`.

Status 2026-10-27: every task above is done and the gate + `/health` + `npm run ping` were
observed locally against compose Postgres. P0 is not formally closed until the workflow runs
green on the remote — that needs a push, not more code.

**Artifact check:** enqueue `ping`, watch it complete in the DB.

---

## P1 — Tamil + English mixed narration  ⭐ the reason this project exists

Goal: narration that sounds like one bilingual person. Details: [05](./05-tts-tamil-mixed.md).

- [x] `packages/core/data/tanglish.json` lexicon (651 entries) + loader + version field.
- [x] Morphological heuristic for inflected Tanglish (`veetukku`, `pannunga`, `irukkanga`).
- [x] Inline overrides `[[ta:…]] [[en:…]] [[tl:…]]`.
- [x] `transliterate.ts` + dictionary-first golden table (442 dictionary entries, 428 of 647 routed words pinned; 68 tests).
- [x] `numbers.ts` language-aware expansion (2024 / ₹500 / 3pm / 50% / 1,20,000; 103 tests).
- [ ] **deferred after P1** — Tamil numeral sandhi for glued case suffixes (`2024-ல்` →
      `…நான்கில்`, `50%க்கு` → `…சதவீதத்திற்கு`); needs its own listening test, see
      [05](./05-tts-tamil-mixed.md) §3.6. Not part of P1 acceptance: no gate clip exercises it.
- [ ] **deferred after P1** — Latin stem + Tamil suffix keeps a dangling hyphen: `channel-க்கு`
      reaches the engine as `channel- க்கு` (found 2026-10-27 on a fresh sentence). Measured
      effect: none — the engine splits at the hyphen and the word gap is 42 ms, like every other
      boundary — but captions and the spoken text still carry the dash, so the normaliser (drop
      the hyphen, glue the suffix) belongs with the sandhi work.
- [x] Voice catalogue with capability tags (`languages`, `mixesEnglish`, `wordTimings`),
      pinned ids, a test that fails if a voice disappears — `services/media/app/voices.py`,
      15 voices, `test_voices.py` (31 tests) + 3 live tests (`RUN_LIVE=1`).
- [x] Voice pairing: **one speaker per pair** (`valluvar` male default, `pallavi` female default,
      `seraphina`, `vivienne`, `thalita`, `andrew`, `emma`, `ava`, `indicf5-ta`, `piper-offline`).
      Every female voice that passed the fresh sentence is a pair, not a catalogue entry: four
      selectable women, ten pairs in total. `validate_pair` rejects a second
      voice whenever the Tamil voice can already read English, so the two-speaker configuration
      the listening gate rejected cannot be built; `ta-LK` voices stay catalogued but unpaired,
      and `test_both_genders_ship` fails if every female pair is ever removed.
- [x] Media service: gap calibration by boundary class, per-run loudness (`loudnorm`), 5 ms
      equal-power cross-fade, silence trim, exact global word offsets — `stitch.py`/`audio.py`/
      `boundaries.py`, 91 pytest tests. Speed-scaling of gaps is implemented but not exposed:
      `speed` arrives with `voiceStyle` at P4. Program stage added: peak-bound runs are fixed on
      the assembled master (−16.28…−16.46 LUFS, TP ≤ −1.79 dBTP, frame-exact).
- [x] Internal word-pause compression (`audio.compress_pauses`, `TTS_PAUSE_COMPRESSION`): the
      provider's 60–250 ms silences *inside* a run are cut to 50 ms with 25 ms of guard at each
      edge, sentence breaks untouched, and words are moved by exactly the removed frames.
      Measured on clip 01: 10.34 → 9.99 s, 13 × 65–175 ms gaps → 11 × 50 ms. 15 new tests.
- [x] Cache: `hash(engine, voice, text)` → raw provider audio + words
      (`services/media/app/cache.py`, 13 tests). Atomic two-file entries, bounded oldest-first,
      `GET /cache`. Observed cold 2.15 s → warm 0.48 s with identical duration and words.
- [x] `npm run sample:tts` → 7 clips per pair, the seventh written after the voices were chosen
      (`07-fresh-mixed.mp3`, the sentence that demoted `emma`). One directory per pair, named
      after the pair id (`sampleSetDir`): male set in `samples/tts/valluvar/` (`valluvar`):
      9.90 / 8.83 / 14.85 / 6.80 / 3.58 / 15.54 / 13.95 s; female set in `samples/tts/pallavi/`
      (`TTS_PAIR=pallavi`): 10.00 / 9.44 / 15.57 / 7.13 / 3.99 / 15.77 / 14.80 s. Both
      −16.26…−16.49 LUFS, TP ≤ −1.76 dBTP, one voice per clip, frame-exact. `samples/tts/README.md`
      indexes every set from its `report.json`; a set existing is not an approval.
      Heard 2026-10-27: first run **failed** on Tamil naturalness and on the speaker switch —
      see the status note below.
- [x] One canonical set per voice: `sampleSetDir()` in `packages/core` turns the pair id into
      `samples/tts/<pair>/` (validated, so a voice id or `..` cannot become a directory),
      `sample-tts.ts` derives the output from the pair instead of an env var, and
      `samples/tts/README.md` indexes every set from its `report.json`. Scratch renders live in
      `samples/tts/auditions/` and are never evidence. `samples.test.ts` (3 tests).
- [x] `GET /voices` + `GET /voices/{pair}` exposed on the media service (the sample script
      resolves its pair there instead of hardcoding ids).

**Gate:** all unit + stitch tests green; `pytest` green; **all five sets approved by ear** —
`valluvar` on 2026-10-27, and the 01–06 clips of the four female sets on 2026-10-28
(*"i heared all voice now that ok"*), which was the last thing P1 was waiting for. No seam audible
in `03-mixed-paragraph.mp3`; Tamil glyphs correct. **P1 is closed.**

**Artifact check:** `samples/tts/valluvar/05-tanglish.mp3` — `"vanakkam machan, epdi irukka?
today we talk about money."` sounds like one Tamil speaker, not two; the same sentence in
`samples/tts/pallavi/05-tanglish.mp3` sounds like one Tamil woman, not two.

Status 2026-10-28: **P1 is closed.** The first run failed on Tamil naturalness
("not natural") and the follow-up named *gaps between words* and *the voice's timbre*. Both are
fixed: pauses inside a run are compressed (65–175 ms → 50 ms) with the words re-timed to the
frame, and the catalogue now allows only **one speaker per pair**, because the second voice was
audible as a narrator swap inside a sentence ("pair tamil and english voice are spoken with
different voice"). The clips were regenerated and measured green on loudness, duration, timeline
and voice count; the male set was approved, and the female set was approved with a voice that
later failed on fresh text — hence the re-open below. That re-open closed on 2026-10-28, when the
24 still-unheard clips (`01`–`06` of the four female sets) were played and passed.

The female line stays in the catalogue and is **not** optional — a channel may want a woman
narrating. Choosing her took three rounds and one instructive failure:

1. Six fixed clips: *"emma is good saranya is not good"* → `emma` promoted, `saranya` rejected.
2. A sentence nobody had heard her on: *"valluvar is good , emma is not good"* → `emma` demoted.
3. The same sentence for every remaining female voice: *"all good"* → with no audible winner, the
   product rule decides: Tamil is the primary language, so `pallavi` (`ta-IN-PallaviNeural`, native
   `ta-IN`, Indian-accented English like Valluvar) is the female default and `TTS_PAIR=pallavi`
   selects it. `emma`, `ava` and `saranya` stay catalogued — two as rejected timbres, one unpaired
   — because rejecting a voice is not deleting the option. `en-GB-AdaMultilingualNeural` is
   unusable: listed by `edge-tts --list-voices` but `NoAudioReceived` for every synthesis.

The three women who also passed that sentence are pairs, not table entries: `seraphina`
(`de-DE`), `vivienne` (`fr-FR`) and `thalita` (`pt-BR`) are selectable with `TTS_PAIR=<id>`, so a
channel picks its narrator rather than accepting ours. Ten pairs in total, fifteen voices.

The gate now renders seven clips, not six: `07-fresh-mixed.mp3` is written after the voices are
chosen, so a voice cannot be approved on text it happened to suit.

The full female set is rendered next to the male one rather than over it:
`TTS_PAIR=pallavi npm run sample:tts` → `samples/tts/pallavi/`, seven clips at 10.00 /
9.44 / 15.57 / 7.13 / 3.99 / 15.77 / 14.80 s, −16.26…−16.49 LUFS, TP ≤ −1.76 dBTP, one voice per
clip, frame-exact. Her clip 07 passed by ear first; all seven of her clips, and all seven of the
other three female sets, were heard and passed on 2026-10-28.

Each option voice has its own seven-clip set in `samples/tts/{seraphina,vivienne,thalita}/`
— 21 clips, one voice each, frame-exact, −16.22…−16.36 LUFS, TP ≤ −1.75 dBTP. Their fresh clip
runs 12.65 s (Vivienne), 13.26 s (Thalita) and 15.88 s (Seraphina) for the same text.

If a timbre is rejected later, the remaining lever is a different engine (paid Azure/ElevenLabs
or GPU IndicF5), which needs its own decision.

---

## P2 — Scene planner

- [x] `PlannerPort` + the heuristic adapter —
      `apps/worker/src/ports/planner.ts` (`PlanFn`, `PlannerPort` with a self-identifying
      `name`, `PlanRequest`, `PlanStyle`), `apps/worker/src/planner/heuristic.ts`
      (`createHeuristicPlanner()` over `packScenes()`, `imagePromptFor()`) and
      `apps/worker/src/planner/chain.ts` (`createPlannerChain()`, `PlannerChainError`). The chain
      is the `PLANNER=cloudflare,groq,heuristic` mechanism: the first healthy adapter wins, each
      failure is recorded in `degradedFrom` (owned by the chain, not the adapter), and the step
      fails only when every adapter fails. The heuristic adapter is also the fake — it is offline
      and deterministic, so there is no second implementation to drift. 20 tests. Artifact:
      chain `[cloudflare(down), groq(down), heuristic]` over the P2 fixture → valid plan,
      `adapter: heuristic`, `degradedFrom: [cloudflare, groq]`, 3 scenes, 41 700 ms, prompts
      style-injected and ≤1000 chars.
- [x] Provider planner adapters behind the same port: cloudflare, groq, ollama —
      `planner/{cloudflare,groq,ollama}.ts` (one transport contract, injectable `fetchImpl`,
      `*OptionsFromEnv()` naming every missing variable), `planner/model.ts` (prompt, lenient
      parse, `planFromBeats`), `planner/http.ts` (`postJson`, `UpstreamError.retryable`) and
      `planner/factory.ts` (`createPlannerChainFromEnv`: unknown names warned, unconfigured
      adapters skipped with the reason, heuristic floor). A model adapter **keeps the model's
      boundaries**; `packScenes()` is the fallback, not a post-processor. 88 planner tests.
      Artifact: all three adapters driven by a fake `fetch` over the 41.70 s fixture →
      3 scenes 10.79 / 14.54 / 15.78 s, `concat(text) === script`; chain
      `[cloudflare(401), groq(401), heuristic]` → `adapter: heuristic`,
      `degradedFrom: [cloudflare, groq]`, same 41.70 s; `PLANNER=cloudflare` with no credentials
      → heuristic with `degradedFrom: []` and a warning naming
      `CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN`.
- [x] Prompt contract: strict JSON, scene count bounds, 8–20 s per scene, per-scene image prompt —
      `buildPlannerPrompt()` states the verbatim script, sentence-only cuts, the word budget
      implied by 8–20 s, the expected count, the motion vocabulary and the style clauses the
      model must not repeat; the answer is checked by `planFromBeats()` with typed violations.
- [x] Repair loop (one retry with a diff) → deterministic fallback —
      `planner/repair.ts` (`planWithRepair`, `MAX_PLANNER_ATTEMPTS = 2`): a rejected answer is
      re-asked once with the violations quoted back, an unreadable one for one JSON object; a
      transport failure is **not** repaired (it is `retryable`, and the chain/step owns that
      retry); a second rejection surfaces the second error and the chain degrades. Every model
      adapter calls it, so `degradedFrom` means "could not plan", not "needed a nudge".
      12 repair tests + 3 adapter re-ask tests.
      Artifact over the 41.70 s fixture: first answer drops a scene → repair prompt carries
      `does not reassemble the script` → 3 scenes 10.79 / 14.54 / 15.78 s, 41.70 s,
      `degradedFrom: []`, 2 calls; two bad answers → heuristic, `degradedFrom: [groq]`, 2 calls;
      a 429 → 1 call, then heuristic.
- [x] Sentence splitter handling Tamil + Latin terminators and abbreviations —
      `packages/core/src/sentences.ts`: `normalizeScript` (curly quotes → ASCII, whitespace
      collapsed, zero-width spaces dropped, em dash kept because it is prosody) and
      `splitSentences` (`.` `!` `?` `…` `।` `॥`; `3.5`, `Rs.500`, `Dr.`, `p.m.`, `A. R.` and
      `திரு.` stay inside their sentence; a Tamil quotative (`"…?" என்று கேட்டார்`) keeps its
      quote; a blank line is a boundary; an ellipsis only ends a sentence before a new one;
      `.` inside `[[…]]` never splits; offsets index the normalised script). 22 tests, including
      the invariant `join(' ') === normalizeScript(script)`.
      Artifact: a 408-character mixed Tamil/English script → 8 sentences, every offset slice
      equal to its text, `concat === script` true.
- [x] Deterministic scene packing, 8–20 s per scene and ≤120 scenes —
      `packages/core/src/scenes.ts`: `packScenes(script, { minSeconds?, maxSeconds?, maxScenes?,
      rates?, sentencePauseSeconds? })` → `{ text, startMs, endMs }[]`. Sentences are the units;
      a sentence longer than 20 s is cut at word boundaries into balanced parts (no gap at the
      cut, because no sentence ends there); the plan is chosen by dynamic programming so a short
      trailing sentence joins a neighbour instead of becoming a 0.5 s runt; the scene cap is met
      by merging the cheapest adjacent pair, accepting an over-long scene rather than dropping
      text. Scene spans include their internal 300 ms sentence gaps and the last `endMs` equals
      `estimateDuration(script)`. 14 tests. Artifact: `fixtures/scripts/tamil-mixed.txt`
      (627 chars, 12 sentences, 86 words, 41.70 s) → 3 scenes of 14.78 / 14.54 / 11.79 s,
      contiguous, `concat === script`, plan ends at 41 700 ms = the estimate.
- [x] `POST /v1/videos/plan` (dry run, no charge) — `apps/api/src/plan.ts`:
      `estimateScenePlan()` from `packages/core` (same `packScenes()`/`estimateDuration()`/`scriptLanguagePlan()`
      the worker falls back to); `adapter: "heuristic"`; no model, no DB, no charge, no video row.
      Request: `{script, size?}` with the same size ceiling creation uses; response:
      `planVideoResponseSchema` — `scenes[{idx,text,startMs,endMs}]`, `sceneCount`, `totalMs`,
      `language{run, words{ta,en}}`, `adapter`. No `cost` until P6 (docs/07 §2.4).
      17 contract tests + 11 API tests + 17 core tests.
      Artifact (tamil-mixed.txt fixture): 3 scenes [14.78, 14.54, 11.79] = 41.70 s,
      language mixed (ta 60, en 23), `adapter: heuristic`.
- [x] Duration estimate per language (ta ≈130 wpm, en ≈150 wpm, mixed ≈140) —
      `packages/core/src/duration.ts`: `estimateDuration(text, { rates?, sentencePauseSeconds? })`
      → `{ seconds, durationMs, words, taWords, enWords, mixedWords, sentencePauses, rates }`.
      Per-word language, so one mixed sentence is priced as Tamil words at 130 and English words
      at 150; numbers are expanded first (`₹1,20,000` is five spoken words, not one token) in the
      language of their own clause; one 300 ms gap per sentence break, matching
      `BASE_GAP_MS["sentence"]`. 15 tests. Calibration against the 35 shipped sample clips:
      Tamil mean −1.5% / MAE 6.2%, mixed (25 clips, the product's core) mean −0.5% / MAE 8.6%,
      all 10.0% MAE. Pure-English clips are the known bias: the shipped voices read them at
      153–202 wpm, so `en: 150` estimates ~20% long there; kept because raising it to 165 makes
      the mixed case worse (−5.5%) and the per-voice spread is larger than the correction.
      Per-pair `rates` are the supported escape hatch once the planner knows the voice.

**Gate:** `fixtures/scripts/*` → stable plans; `concat(scene.text)` preserves the script;
every model down → heuristic still produces a valid plan.

**Artifact check:** plan JSON for `tamil-mixed.txt` reads sensibly, scenes are 8–20 s each.

---

## P3 — Art style + images

- [x] `POST /v1/art-styles` (multipart reference video) — `apps/api/src/art-styles.ts`:
      accepts `multipart/form-data` with `file` (required, MP4/MOV ≤500 MB), `name?`,
      `formats?` (default `['landscape']`), `published?` (default `false`).
      Validates with ffprobe: duration ≥30 s, has audio track, ≤10 min (600 s).
      Stores reference video to `storage/references/`, inserts `art_style` row with
      `status='building'`, returns `202 {id, status: 'building', createdAt}`.
      No auth yet (P6); background build job enqueued in follow-up.
      8 contract tests + 9 API tests (mock ffprobe).
      Artifact: fake video → 202, `art_style` row inserted with `status='building'`,
      file written to `storage/references/<uuid>-<name>`.
- [x] Frame sampling with scene detection (8–24 frames) — `apps/worker/src/art-style/frame-sampling.ts`:
      ffmpeg `scdet=threshold=30` for scene changes, 3 evenly spaced frames
      (25/50/75%), 1 s dedupe, cap 24 (prefers high-scoring scene frames),
      padded to 8 equally spaced frames when a reference has few cuts.
      Saves PNG to `$DATA_DIR/frames/<artStyleId>/` (default `.data`).
      9 unit tests (mock ffmpeg/ffprobe).
      Artifact (real ffmpeg 9.0.2, synthetic 4-scene 40 s clip): 8 frames —
      2 scene cuts at 10.00 s (score 0.52) and 30.00 s (score 0.59) plus 6
      spaced. The 10→20 s cut scored 0.28, below threshold, and was covered by
      the spaced frames as designed.
      Fixed during the numeric pass: `showinfo` no longer prints `scene_score`
      in current ffmpeg, so the select-based detector found **zero** cuts on a
      real video; switched to `scdet` at `-v info`.
- [x] Numeric analysis: k-means palette, stroke density, edge energy, saturation —
      `packages/core/src/style/palette.ts` (farthest-point k-means, deterministic,
      weighted hex palette) + `packages/core/src/style/stats.ts` (`lineStats`,
      `saturationStats`, `contrastStats`, `brightnessStats`, `safeAreaStats`,
      `percentile`); `apps/worker/src/art-style/frame-decode.ts` decodes PNG →
      RGB24 through ffmpeg `-f rawvideo` (no PNG dependency);
      `apps/worker/src/art-style/numeric-analysis.ts` averages metrics across
      frames and computes one palette over all of them, then parses the result
      through `numericStyleProfileSchema` (`packages/contracts/src/art-style.ts`).
      12 contract + 20 core + 16 worker tests.
      Artifact (same real 40 s clip, 8 decoded frames): palette recovered every
      colour drawn into the clip — `#f1bf4d` 37.5 %, `#1a283f` 36.1 %,
      `#fefefe` 20.8 %, `#020202` 4.1 %, `#e2562d` 1.4 % — against painted
      `#f2c14e / #1b2a41 / #ffffff / #000000 / #e4572e`, with the weights
      matching the frame composition exactly (3 yellow frames, 3 navy, 2 white,
      plus a bar and a rectangle). `strokeDensity` 0.0059 and `edgeEnergy`
      0.0068 on a clip that is mostly flat colour; `safeArea.edgeContentRatio`
      0.044.
- [x] VLM pass - medium / composition / character bible / typography -
      `packages/contracts/src/style-vision.ts` (`styleVisionAnswerSchema` +
      `styleVisionSchema` with `adapter`/`degradedFrom`; enums for line weight,
      texture and shading; unique kebab-case character ids; typography style
      required only when present). `apps/worker/src/art-style/vision/`:
      `prompt.ts`, `parse.ts`, `frames.ts` (6 frames max, 384 px long edge,
      JPEG base64), `cloudflare.ts`, `gemini.ts`, `heuristic.ts`, `chain.ts`,
      `factory.ts`. `STYLE=cloudflare,gemini,heuristic` replaces the placeholder
      `vlm` name in `.env.example`, docs/03 section 7 and docs/06 section 1.5.
      16 contract + 69 worker tests.
      Artifact (same real 8 frames as the numeric run, heuristic path):
      `promptPrefix` "landscape frame, thin outlines, medium-saturation palette,
      flat colour areas", `shading: "flat"`, `background: "clean, simple
      background with empty edges"`, `composition: "landscape 1.78:1 frame, low
      edge content, subject kept away from the edges"`, `medium: "unknown"`,
      no characters, no typography - every clause traceable to a measured number.
      **Not proven:** Cloudflare/Gemini descriptions against a live model; no
      credentials locally, so those adapters are tested against recorded HTTP
      shapes only.
- [x] `StyleProfile` schema + merge of numeric + VLM output —
      `packages/contracts/src/style-profile.ts` (`version: 1` literal, `measured`
      block for the numeric fields not already top-level, `source` with the
      vision adapter + `degradedFrom`, and a rule that `line.color` must be one
      of `palette.hex`). Pure `lineColorFor` / `seedBaseFor` in
      `packages/core/src/style/profile.ts`; the schema-validated
      `mergeStyleProfile` is in `apps/worker/src/art-style/merge.ts` because
      `packages/core` is dependency-free and cannot import contracts.
      14 contract + 8 core + 9 worker tests.
      Artifact (real numeric pass + heuristic vision on the same 8 frames):
      ink `#020202` (darkest measured colour, in the palette), seed
      `676166201` identical on a second run, `measured` keeps tone/aspect/
      safeArea/frameCount, `source` `{ adapter: "heuristic", degradedFrom: [] }`,
      and the whole object validates through `styleProfileSchema`.
      At this point previews and generated images were not yet proven; the tasks below supersede
      that limitation one artifact at a time.
- [x] Preview grid + 6 s preview clip; `status=ready` only when previews exist —
      `build-art-style` is enqueued atomically with the `building` row and consumed by the real
      worker entry point. Eight evenly spread sampled frames + one measured-palette card become
      `preview.png`; the silent clip concatenates the same nine cells to exactly 180 frames /
      6.000 s at 30 fps. ffprobe verifies codec, dimensions, stream count, frame count, fps and
      duration before `ready`. API/worker share `DATA_DIR`; client filenames never become paths;
      failures reject so the queue's one retry is real. 825 hermetic tests.
      Artifact (real ffmpeg, synthetic 40 s reference with audio): sample → numeric → heuristic
      vision → merge → grid + clip → verify returned `ready`; 8 measured frames, schema-valid
      profile, 1280×720 PNG and silent 180-frame clip.
- [~] `ImagePort` + adapters: cloudflare flux-schnell, pollinations, comfyui, procedural.
      - [x] Shared zod boundary + `ImagePort` + procedural floor — request carries final prompt,
        negative, seed, size and `StyleProfile`; result carries PNG bytes, geometry, seed and
        provenance. Procedural renders deterministic palette-only geometry at 1024×576 /
        576×1024 and uses a dependency-free RGB8 PNG encoder over Node zlib. 7 contract + 6
        adapter tests; gate 838. Artifact: both outputs decode through ffprobe as `png/rgb24`,
        were opened visually, and identical input is byte-identical.
      - [x] Cloudflare Flux Schnell adapter — account-scoped endpoint with caller seed and 1–8
        steps; bounded base64 JPEG/PNG/WebP input; real ffmpeg centre-crop into exact 1024×576 /
        576×1024 RGB24 PNG; typed retryability through the shared HTTP transport. 9 adapter + 3
        normalizer tests; both orientations decoded and inspected through a stubbed provider
        envelope. Live generation remains opt-in because it consumes Cloudflare neurons.
      - [x] Pollinations adapter — current authenticated image endpoint, canonical Flux Schnell,
        exact geometry + seed, bearer key, full-body timeout, 25 MiB streaming cap, matching raster
        MIME/magic, known legacy-host rejection and shared RGB24 normalization. 13 hermetic tests.
        Artifact: both orientations decoded from the exact stubbed HTTP path; the live keyless
        legacy path was rejected because it visibly watermarks output even with `nologo=true`
        (the current endpoint returns 401 without a key). No watermark-removal workaround.
      - [x] ComfyUI adapter — model-agnostic API-format workflow with typed prompt/negative/seed/
        dimension placeholders; `/prompt` submission, HTTP history polling and `/view` download;
        one configured image output, one end-to-end deadline, 25 MiB raster cap and shared RGB24
        normalization. 16 hermetic tests including the committed SDXL workflow-shape fixture.
        Artifact: real localhost HTTP flow and real ffmpeg for both orientations; no local
        ComfyUI/model/GPU was available, so semantic quality remains unobserved.
      - [x] Ordered image adapter chain + env factory (`IMAGE=...`) with degradation provenance.
        `image/chain` returns the first schema-valid image and fills `degradedFrom` from runtime
        failures in attempt order; `ImageChainError` is retryable only when every failure was
        transient. `image/factory` skips unconfigured adapters with a warning (not degradation),
        ignores unknown/duplicate names, and falls back to `procedural` when `IMAGE` is unset or
        names nothing runnable. 6 chain + 8 factory tests. Artifact: `IMAGE=` with all four
        adapters, hosted Cloudflare 503/Pollinations 429 stubbed at the HTTP boundary, local
        ComfyUI stub and real ffmpeg → both orientations returned `adapter=comfyui` with
        `degradedFrom=[cloudflare,pollinations]`; no API key or neuron/Pollen was spent.
      - [x] Palette colour correction + per-scene consistency check + one-shot regenerate.
        `packages/core/src/style/color.ts` is pure: sRGB⇄CIELAB (D65), `deltaE76`, weighted
        `paletteLab`, bounded `correctTowardPalette` (one whole-image translation, ≤6 ΔE, input
        never mutated), soft 4×4×4 `rgbHistogram` and total-variation `histogramDistance`.
        `apps/worker/src/image/postprocess.ts` injects decode/encode (ffmpeg + the extracted
        `image/png.ts` in production), corrects, compares the nearest accepted-scene distance to
        a 0.35 strict-`>` threshold, and on an outlier regenerates **once** with the same seed and
        `, same character, same palette as previous scene` (prompt truncated to stay ≤1000
        characters); a still-outlier second attempt is accepted, never retried. 18 core + 11
        worker tests (offline: fake raster codec, no provider call). Artifact (real ffmpeg):
        provider teal `#2c898a` → `#41857f`, ΔE 6; off-palette green scene 2 at distance 0.563
        regenerated once to 0.049 with the clause; scene 3 at 0.039 needed zero draw calls; all
        three accepted stills 1024×576 RGB24 and now share `#41857f`/`#438580`/`#448581`.
        A soft-bin fix was required: hard bins scored byte-adjacent identical scenes 0.885.
- [x] `GET /v1/art-styles[/:id/export]` - catalog read only, no new vendor.
      `packages/db/src/art-styles.ts` keeps the SQL out of the api (the api lint boundary
      forbids `drizzle-orm`/`pg`): `listReadyArtStyles` filters `status='ready'` and orders
      newest-first, `findArtStyle` returns any status so the route can choose 404 vs 409; both
      parse rows through `artStyleRowSchema`. `GET /v1/art-styles` re-filters on `ready` (a fake
      or future repository cannot leak a half-built style), rewrites storage keys to
      `/files/<key>` and leaves absolute URLs alone, and omits `portraitPreviewUrl` when unset.
      `GET /v1/art-styles/:id/export` returns `{version: 1, name, formats, profile}` with the
      whole `StyleProfile` re-validated out of the jsonb column and no id/key/timestamp, so the
      file can move between machines; `409 conflict` while building, `404 not_found`,
      `400 invalid_request` + `field: "id"`, `500 internal` for a corrupt profile. 4 contract +
      8 api tests, offline (fake catalog, no Postgres). Observed only through unit/route tests:
      the two SQL statements are typechecked, not executed, because no local Postgres exists.
      The returned paths now resolve: `GET /files/*` serves `DATA_DIR` (no key, MIME, `HEAD`,
      `Range`) as of 2026-11-12, and `POST /v1/files`/TTS write keys under that same root.
      Artifact (real Hono server on 127.0.0.1:3199, real HTTP): list `200` with both previews and
      the sample clip rewritten to `/files/...`, export `200` with an 868-byte portable profile,
      and `409`/`404`/`400` envelopes for building/unknown/malformed ids. The artifact caught two
      things the tests had missed: `sampleVideoUrls` was still `z.url()`, so any non-empty local
      sample key turned the list into a plain-text 500 (now `urlOrPathSchema`, like the two
      preview fields), and an unhandled throw had no envelope at all (`app.onError` now returns
      `500 {error:{code:"internal"}}` with a fixed message and logs the real error).

**Gate:** build a style from a 2-minute reference; 6 new scenes look like the same channel to
my eye; portrait + landscape both render; rejected inputs give clear 400s.

**Artifact check:** `preview.png` grid next to real frames from the reference video.

---

## P4 — Captions + render

- [x] Caption cue builder (word limits, line limits, Tamil grapheme safety, punctuation priority).
- [x] ASS writer with karaoke `\k` spans + bundled Noto Sans / Noto Sans Tamil.
- [x] Caption templates (≥6 built-ins, negative ids) + `GET /v1/caption-templates`.
- [x] Emoji sprinkling (allow-list, opt-in, ≤1 per 2 cues).
- [x] ffmpeg composer: stills → `zoompan` clips → concat → audio → burn subs → mux.
- [x] `format=greenscreen` variant; `frameRate` 30/60; 1080p/2K/4K.
- [x] `srt` / `vtt` / `ass` / `json` caption exports.
- [x] Thumbnail extraction.

**Gate:** Tamil glyph golden-frame test green; duration within 100 ms; determinism test green;
a 60 s video with correct Tamil captions plays.

**Artifact check:** watch the 60 s render — captions land on the spoken word, Tamil shapes
correctly, no audio/video drift at the end.

---

## P5 — V3 pipeline end to end

- [x] Steps: `create-scenes`, `create-vocal`, `create-images`, `create-captions`, `render`.
- [x] Idempotency + lock + per-step ledger tx.
- [x] Retry-from-step endpoint/behaviour; artifacts preserved.
      `POST /v1/videos/:id/retry` on a `failed` video clears `error`, re-enqueues only the
      recorded `step` and returns the `video` in `processing` (or `rendering` for a failed
      `render`). Earlier steps and their ledger rows are untouched; the transition itself writes
      no ledger row. `409` for `processing`/`rendering`/`completed`, `404` for an unknown id.
- [x] `GET /v1/videos/:id` with `status`/`step`/`error`/`videoUrl`.
- [x] `POST /v1/videos/:id/render` with 409 guard.
- [x] `voiceoverUrl` intake: download caps, ASR transcript, narration = uploaded audio.
      Implemented as the Caption Video pipeline (`POST /v1/caption-videos`): multipart
      upload → store file → create-scenes reads from storage → faster-whisper ASR →
      sentence-boundary scene split → create-vocal (re-derive timings) →
      create-images → create-captions (burned from ASR words) → render.
      Gate: typecheck + lint clean, all DB tests pass.
      Intake is implemented end to end (download guardrails → ASR → `create-scenes` plan +
      transaction, `create-vocal` pass-through; docs/04 §1b), and the real-Postgres commit test
      passes. Still open: a **successful live transcript** (faster-whisper cannot install on
      Python 3.14 here) and loudness normalisation + AAC re-encode of the upload — the stored
      narration is the received container.
- [x] `job_event` observability rows.
- [x] Real 3-minute mixed-language artifact: `scripts/e2e-video.ts` drives all five production
      handlers against real Postgres, edge-tts and ffmpeg (no fakes, no API process) and writes
      the MP4, thumbnail, ASS and observed `summary.json` to `.data/artifacts/p5-gate/`.
- [x] Real 60 fps re-render: `scripts/e2e-video.ts --rerender` runs the production transition
      (`beginRender` + enqueue in one transaction) and the real `render` handler again on the
      finished 3-minute video. The 30 fps MP4 stays byte-identical, the new artifact is
      1920×1080 H.264 60/1 + AAC 48 kHz stereo under `render-1080p-60-standard.mp4`, and the
      second `action=render` ledger row bills the doubled unit cost (20). Supported by a
      real-Postgres/ffmpeg case in `steps/render.db.test.ts`.

**Gate:** a real 3-minute mixed-language video completes; kill-and-resume test passes with no
double charge; re-render at 60fps works; a `failed` job resumes at the right step.

Gate status: kill-and-resume **proven** both ways — a simulated redelivery
(`steps/pipeline-resume.db.test.ts`: committed step is `stale`, one artifact set, one debit)
and a real `SIGKILL` of a spawned worker process inside `create-vocal` (the retried job takes
over the expired lock, finishes the pipeline and still leaves one debit per action); the real
3-minute video **proven** (`scripts/e2e-video.ts`: 3:04 Tanglish video, 12 scenes, H.264
1920×1080 30/1 + AAC 48 kHz, one ledger row per step, five `committed` events); retry-from-step
proven at the API and queue layers; the 60 fps re-render **proven** on the same 3-minute video
(new 60/1 artifact, old MP4 byte-identical, second render charge at 20/min, sixth `committed`
event). All four gate items are now proven.

**Artifact check:** the 3-minute video, end to end, from a Tanglish script I wrote by hand —
reproduced by `scripts/e2e-video.ts`, output in `.data/artifacts/p5-gate/`.

---

## P5.5 — Video Editor Workflow (NEW)

Goal: staged pipeline (auto-scenes/vocal/video/captions → editor → manual render), real timeline editor with video clips, OTIO timeline.

- [x] **Staged pipeline flag** — `POST /v1/ai-videos-v3` accepts `render: false` (default `true`). When `false`, pipeline stops after `create-captions`, video reaches `status=completed`, `step=null`, `render: true`, returns `editorUrl`.
- [ ] **`create-videos` step** — replaces `create-images` when `VIDEO` env is set.
  - New `VideoPort` in `apps/worker/src/ports/video.ts` (mirrors `ImagePort`).
  - Adapters: `video/luma` (Luma Dream Machine API), `video/pollinations` (Pollinations video), `video/procedural` (Ken Burns fallback) — only the procedural adapter exists (unwired); no `create-videos` handler or step id yet.
  - Chain: `VIDEO=luma,pollinations,procedural-video` in `apps/worker/src/video/chain.ts` + `factory.ts`.
  - Output: MP4 clips per scene, stored as `kind: 'video'` assets, OTIO timeline updated.
- [x] **OTIO Timeline** — `packages/contracts/src/timeline.ts` with OTIO schema (`Timeline.1`), `video.timeline` JSONB column (migration `0005_ordinary_cyclops.sql`).
  - Still-image projects write the timeline in `create-captions` (Video stills + Audio narration + Subtitle captions); `render` reads the saved timeline for clip order/duration and falls back to scene rows when absent.
  - Video-clip generation (`create-videos`) is still the separate unchecked item above.
- [x] **Editor Timeline Endpoints** — `GET/POST /v1/videos/:id/timeline` (docs/07 §2.4c), validated and tested.
  - `GET` returns OTIO JSONB for editor load.
  - `POST` `{timeline}` validates OTIO schema and workspace-scoped media keys, updates `video.timeline` JSONB, returns `{ok: true}`.
- [x] **Timeline editor (served by `apps/web`)** — the studio Editor loads `GET /v1/videos/:id/timeline`, renders Video/Audio/Subtitle lanes, edits Video clip start/duration, normalises the track contiguously and saves `POST {timeline}`. `render` already consumes the saved timeline. Covered by Playwright (`editor loads the OTIO timeline, trims a clip and saves it`).
  - The standalone React/Remotion prototype under `apps/web/remotion-editor/` remains unshipped; the served editor adds no new runtime dependency.
  - Frame-accurate preview (Remotion Player at 30/60fps) and caption text/timing editing remain future work.
- [ ] **Prompt Regenerate** — Right-click clip → "Regenerate" → prompt input → `create-videos` for that scene via `POST /v1/videos/:id/scenes/:idx/redraw` (extended to video).
- [ ] **Export Render** — `POST /v1/videos/:id/render` reads OTIO timeline, composes video clips.
- [x] **Staged Create Flag** — `render: false` in `POST /v1/ai-videos-v3` body.

**Gate:** create video with `render: false` → editor loads OTIO → trim clip → save → render → MP4 plays.

---

## P6 — API v1, keys, credits, webhooks

- [x] API key create/list/revoke (hash at rest, show once).
      `packages/contracts/src/api-keys.ts` (`apiKeyTokenSchema`, key/list/create/revoke shapes),
      `packages/db/src/api-keys.ts` (`vp_` + 20 random bytes, `sha256` at rest, 60 s
      `last_used_at` throttle, workspace-scoped revoke), Bearer `withWorkspace()` in
      `apps/api/src/auth.ts`, and `/v1/keys` in `apps/api/src/api-keys.ts`. `POST` is the only
      response with the secret; `DELETE` is idempotent and keeps the first `revokedAt`; a
      revoked/unknown key is `401` with `WWW-Authenticate: Bearer`. The first key comes from
      `npm run key:create`; `npm run e2e:keys` is the live artifact check.
- [x] Rate limits on `withWorkspace()` — `apps/api/src/rate-limit.ts` implements two
      fixed one-minute windows (per key and per workspace) with `RATE_LIMIT_KEY_PER_MINUTE`
      / `RATE_LIMIT_WORKSPACE_PER_MINUTE` overrides; the middleware answers `429 rate_limited`
      with `Retry-After` and checks auth first. Counters are per api process; a shared limiter
      is required before horizontal scaling.
- [x] Workspace scoping on every existing `/v1` router — `withWorkspace()` now guards videos,
      plan, art-styles and caption-templates. Video reads/transitions take the authenticated
      workspace id, art-style list/export use published-or-own visibility, and uploads store the
      real `workspace_id` instead of `null`. A foreign id is `404`, and the live check is
      `npm run e2e:auth`. This closes “revoked key → `401` everywhere”; the remaining P6 routes
      below still need to be created.
- [ ] All `/v1/*` routes from [07](./07-api-and-mcp.md) §2 with the documented defaults.
- [ ] Credits: plans, ledger, `402` in paid mode, `selfhost` unlimited mode.
- [ ] Webhook delivery queue, retry schedule, HMAC signing, dedupe header, SSRF guard.
- [ ] Libraries: voices, art-styles, caption-templates, background-videos, sound-effects, files.
- [ ] `POST /v1/text-to-speech` (mixed-aware).

**Gate:** contract tests green; a script using only `curl` creates a video and receives a
webhook; revoked key → 401 everywhere; delivered webhook verifies with the HMAC secret.

**Artifact check:** `docs/examples/curl.sh` runs top to bottom against a local server.

---

## P7 — MCP server

- [ ] `/mcp` Streamable HTTP with JSON-RPC 2.0 + SSE.
- [ ] Tool registry generated from the route table (so 1:1 parity is enforced by a test).
- [ ] OAuth: metadata endpoints, DCR, PKCE S256 authorize/consent, token, refresh rotation, revoke.
- [ ] Static bearer fallback for header-only clients.
- [ ] Tool errors as text, not protocol errors.
- [ ] Extra tools: `plan_video`, `preview_script_split`, `list_languages`.

**Gate:** MCP Inspector connects; a real client (Claude Code) creates a video via
`create_ai_video_v3`; OAuth flow completes from a cold client with only the URL.

**Artifact check:** a recorded client transcript: `list_art_styles` → `create_ai_video_v3` →
`read` → `videoUrl`.

---

## P8 — Web app

- [x] Landing (own copy + own artwork) with template gallery + plan/credits panel.
- [x] Auth: sign in with a workspace API key (self-host default). Magic link / GitHub OAuth
      remain optional and unimplemented.
- [x] Studio: script box (Tamil/English/Tanglish), style picker, size, voice pair, captions,
      render and webhook options. (Cost preview pending: the API has no cost endpoint yet.)
- [x] Job view: live step progress, error panel, retry, download + share link.
- [x] Editor: scene list, redraw, script edit → selective re-narrate, caption style preview,
      waveform timeline, render panel. Scene list + voice plan + render panel are done, the
      caption inspector shows the stored cues and previews/downloads all four sidecars, and the
      waveform timeline decodes `narrationUrl` with Web Audio and scrubs by click or arrow keys.
      `POST /v1/videos/:id/captions/preview` lets the editor try a template, a words-per-cue value
      and emoji emphasis against the stored timings without saving. "Save style and re-render"
      posts the same group to `POST /v1/videos/:id/captions`; the request stores the template and
      per-video spec, the worker regroups the stored words, rewrites the four sidecars and ASS and
      queues `render`, while audio and artwork stay untouched. The plan card reads
      `GET /v1/videos/:id/plan` and shows the planner adapter plus each scene's motion, emphasis
      and image prompt. A completed video offers one Redraw button per scene plus an optional
      direction field; the button posts `POST /v1/videos/:id/scenes/:idx/redraw`, the worker
      regenerates that one still and queues `render`, and the editor hides the action while the
      video is back in flight. The same completed video makes each scene's text editable:
      "Re-narrate changed scenes" posts only the edited `{scenes: [{idx, text}]}` to
      `POST /v1/videos/:id/narration`, the worker re-stitches the master (unchanged scenes are
      media-cache hits), charges only the changed characters, rebuilds the captions and re-renders
      without touching the artwork.
- [x] Voice-plan inspector (which runs went to which voice + override). The plan is returned by
      `GET /v1/videos/:id` and rendered in the editor with per-run language, text and voice.
- [x] Downloads + share link.
- [x] Pricing page (public; the plan catalog lives in `@facelesspro/contracts` so the page and the
      API enforce the same limits; this build ships no prices because billing is
      deployment-specific).

**Gate:** Playwright studio + editor specs green; axe has no critical violations; the whole
flow works at 375 px width.

**Artifact check:** screen recording of script → finished video without opening a terminal.

---

## P9 — Remaining templates

- [x] AI Video V2 (16 image styles, `smooth`/`strong-swipe` transitions). Contract, route,
      preset expansion, all five worker branches and a complete 30.6 s production artifact were
      verified 2026-11-18 (`steps/v2-pipeline.db.test.ts`, `LIVE=1` edge-tts narration). Local
      CPU ComfyUI + DreamShaper 8 + Ollama qwen2.5:7b produced `images.productionReady: true`,
      `images.adapters: ["comfyui"]` with `planner.describe: "ollama"` (Ollama planner fell back
      to heuristic; describer succeeded). `strong-swipe` is the documented alternating lateral
      pan; a real cross-fade transition is P5.3, and the listening gate is separate. Artifact at
      `.data/artifacts/p9-v2/v2-30s-live.mp4`.
- [x] Quiz video (`standard`, `multi-levels`, comments, question images). API route + create-scenes + create-images (scene images + background/question images conditional on flags) + create-captions + render (background + question cards) done 2026-11-20; e2e test produces a watchable 30 s artifact with background, question images as centred cards, and the five-step pipeline green.
- [x] Fake Text video (9 skins, group chats, `autoSplit`, per-character voices, Tinder match line).
      All five worker branches done 2026-11-23: `create-scenes` (autoSplit at
      `FAKE_TEXT_SCENE_CHAR_LIMIT`), `create-vocal` (per-character voice from
      `character.voiceId`), `create-images` (9 chat skin templates, iPhone/WhatsApp/Instagram/
      Tinder/Cantina + dark variants, SVG→PNG via resvg), `create-captions` (template `-1`),
      `render` (portrait 1080×1920, optional `backgroundVideoId` + `backgroundVideoStartFrom`
      video background with seek/trim). Two artifacts: `.data/artifacts/p9-fake-text/
      fake-text-30s-fixture.mp4` (single scene) and `.data/artifacts/p9-fake-text-autosplit/
      fake-text-autosplit-60s-fixture.mp4` (20 messages → 4 scenes). Both are fixture TTS
      (tone, not speech) and procedural chat-skin images: the offline floor the P9 gate asks
      for. **Not proven:** production chat-skin quality needs a model image adapter; the
      listening gate for real narration is still open (tracked with P1).
- [x] Roblox Rant (`voicePitch`, `captionWordLimit`, emoji, gameplay background).
      All five worker branches done 2026-11-23: `create-scenes` (portrait CINEMATIC preset),
      `create-vocal` (pitch via `voicePitchPercent` from core), `create-captions` (template -1,
      `captionWordLimit`/`autoAddEmoji` from request), `create-images` (background video asset
      + dummy transparent PNG for scene placeholder), `render` (composites background video +
      dummy scene images + narration + captions). Media service TTS engine and cache updated
      for `pitch_percent`. Core render `audioInputIndex` fix counts `-i` occurrences instead
      of array length / 2. Artifact: `.data/artifacts/p9-roblox/roblox-30s-fixture.mp4`
      (portrait 1080×1920, 30 fps, H.264/yuv420p, AAC 48 kHz). Gate: 1562 unit + 63 db tests pass.
- [x] Caption video (upload ≤500 MB / ≤2 h, ASR → burn).
      Implemented as `POST /v1/caption-videos` with multipart upload. The uploaded
      file is stored, `create-scenes` reads it from storage, runs faster-whisper
      ASR to get transcript + word timings, splits into scenes at sentence
      boundaries, then the standard pipeline burns captions from ASR words.
- [x] Background video + sound effect libraries (CC0 assets, credited).
      10 background videos (gameplay, driving, parkour, nature, city, ocean) and
      8 sound effects (swish, click, ding, pop, whoosh, chime, camera-shutter,
      typewriter) with CC0 attribution (Pexels, Freesound, community submissions).
      Schemas extended with `license`, `author`, `sourceUrl` fields.
      `data/assets/CREDITS.md` documents all assets per docs/11 §4.

**Gate:** one e2e test per template; each produces a watchable 30 s video.

---

## P10 — Premium extras

- [x] Image animation — Ken Burns (zoompan: kenburns-in, kenburns-out, pan-left, pan-right, none). Heuristic planner cycles motions. Tested in core + art.
- [ ] Image animation — SVD/AnimateDiff (GPU flag, video generation from stills).
- [ ] Avatar video + lip-sync 720p (Wav2Lip/MuseTalk behind a flag).
- [x] 2K/4K render profiles + resolution gating by plan (via P11 limits).
- [x] Team collaboration: members, roles, shared workspace, seat limits — four roles
      (`owner`/`admin`/`editor`/`viewer`) over `/v1/workspace/members`; seats come from the
      plan and the owner cannot be demoted or removed. Role gates cover team management, not
      video actions yet.
- [ ] Per-style LoRA training hook (optional accelerator).
- [x] Background music with sidechain ducking — `music {key, gainDb, ducking}` on V3/V2, the
      key being an upload from `POST /v1/files`; the bed is looped to the narration length and
      ducked 10.6 dB under speech in the measured artifact.
- [ ] SFX placement at scene boundaries.

**Gate:** each extra has an e2e + a quality check; nothing becomes a hard dependency on GPU.

---

## P11 — Launch

- [x] Docker images for api / worker / media / render / web; one compose file.
- [x] Migrations on boot, health checks, graceful shutdown.
- [x] Limits: max minutes, max concurrent jobs, storage quota, per-plan caps.
- [x] Monitoring: structured logs, job dashboard, alert on failure rate.
- [x] Docs site (public API + MCP, generated from the same specs).
- [x] `THIRD_PARTY_NOTICES.md` + licence audit of every model/font/asset.
- [ ] Resolve the edge-tts licensing question ([11](./11-legal-and-compliance.md)).
- [x] Backups + restore drill (`npm run restore:drill` passes against the live compose stack).

**Gate:** a fresh machine goes from `git clone` to a working video in < 15 minutes; restore
drill succeeds; licence audit signed off.

---

## Post-launch / optional

- Affiliate programme, cash balance, top-ups (Stripe).
- Marketplace for community styles.
- Mobile share targets / PWA.
- Batch API (create 20 videos from a CSV).
- Scheduled series (one episode per day from a story bible).
