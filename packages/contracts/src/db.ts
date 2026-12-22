/**
 * Postgres row shapes (docs/03 §3).
 *
 * Snake_case because these are rows, not API bodies: the API converts at the
 * edge, which is the only place casing changes. `jsonb` columns are typed with
 * the same schema the producer used where one exists, so a worker reading a
 * column cannot get a shape the writer would have rejected.
 *
 * Two type choices worth knowing:
 * - `workspace.credits` is nullable: `null` means unlimited (`selfhost`).
 *   JSON has no Infinity and neither does a Postgres integer.
 * - `voice.id` is text, not uuid: engine voice ids (`ta-IN-PallaviNeural`) are
 *   the natural key and must stay stable across re-seeds.
 */

import { z } from 'zod';

import {
  artStyleStatusSchema,
  assetKindSchema,
  balanceKindSchema,
  captionTemplateIdSchema,
  creditActionSchema,
  engineSchema,
  frameRateSchema,
  idSchema,
  isoDateTimeSchema,
  MAX_SCENES,
  memberRoleSchema,
  planIdSchema,
  renderFormatSchema,
  renderStatusSchema,
  resolutionSchema,
  sizeSchema,
  videoKindSchema,
  videoStatusSchema,
  videoStepSchema,
  voiceIdSchema,
} from './common';
import { captionCueSchema, captionSpecSchema } from './responses';
import { narrationPlanSchema, wordTimingSchema } from './media';

/** Table names in dependency order; migrations and seeds use this list. */
export const DB_TABLES = [
  'workspace',
  'user',
  'member',
  'api_key',
  'credit_ledger',
  'balance_ledger',
  'art_style',
  'voice',
  'caption_tpl',
  'asset',
  'video',
  'scene',
  'narration',
  'caption_track',
  'render',
  'job_lock',
  'webhook_event',
  'job_event',
] as const;

const jsonb = z.record(z.string(), z.unknown());

// --- identity ---------------------------------------------------------------

export const workspaceRowSchema = z.strictObject({
  id: idSchema,
  name: z.string().min(1),
  plan_id: planIdSchema,
  /** `null` = unlimited (selfhost); a paid plan always has a number. */
  credits: z.number().nullable(),
  balance_cents: z.int(),
  created_at: isoDateTimeSchema,
});
export type WorkspaceRow = z.infer<typeof workspaceRowSchema>;

/** Postgres reserves `user`; Drizzle quotes it. Kept as documented. */
export const userRowSchema = z.strictObject({
  id: idSchema,
  email: z.email(),
  name: z.string().min(1),
  password_hash: z.string().min(1).nullish(),
  created_at: z.string().datetime(),
});
export type UserRow = z.infer<typeof userRowSchema>;

export const memberRowSchema = z.strictObject({
  workspace_id: idSchema,
  user_id: idSchema,
  role: memberRoleSchema,
});
export type MemberRow = z.infer<typeof memberRowSchema>;

export const apiKeyRowSchema = z.strictObject({
  id: idSchema,
  workspace_id: idSchema,
  /** The user who created this key; null for legacy keys. */
  user_id: idSchema.nullish(),
  name: z.string().min(1),
  /** sha256 of the key; the key itself is shown once and never stored. */
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  /** The visible `vp_` prefix, for "which key is this" in settings. */
  prefix: z.string().min(1),
  last_used_at: isoDateTimeSchema.nullish(),
  revoked_at: isoDateTimeSchema.nullish(),
});
export type ApiKeyRow = z.infer<typeof apiKeyRowSchema>;

// --- ledgers ----------------------------------------------------------------

export const creditLedgerRowSchema = z.strictObject({
  id: idSchema,
  workspace_id: idSchema,
  video_id: idSchema.nullish(),
  action: creditActionSchema,
  units: z.number().min(0),
  unit_cost: z.number().min(0),
  /** Negative for a charge, positive for a refund. */
  delta: z.number(),
  created_at: isoDateTimeSchema,
});
export type CreditLedgerRow = z.infer<typeof creditLedgerRowSchema>;

export const balanceLedgerRowSchema = z.strictObject({
  id: idSchema,
  workspace_id: idSchema,
  kind: balanceKindSchema,
  amount_cents: z.int(),
  meta: jsonb.nullish(),
  created_at: isoDateTimeSchema,
});
export type BalanceLedgerRow = z.infer<typeof balanceLedgerRowSchema>;

// --- libraries --------------------------------------------------------------

export const artStyleRowSchema = z.strictObject({
  id: idSchema,
  /** `null` = built-in / published globally. */
  workspace_id: idSchema.nullish(),
  name: z.string().min(1),
  published: z.boolean(),
  formats: z.array(sizeSchema).min(1),
  /** StyleProfile document; see docs/04 §4. */
  profile: jsonb,
  preview_url: z.string().nullish(),
  portrait_preview_url: z.string().nullish(),
  sample_video_urls: z.array(z.string()),
  status: artStyleStatusSchema,
  created_at: isoDateTimeSchema,
});
export type ArtStyleRow = z.infer<typeof artStyleRowSchema>;

export const voiceRowSchema = z.strictObject({
  id: voiceIdSchema,
  /** `null` = bundled. */
  workspace_id: idSchema.nullish(),
  engine: engineSchema,
  /** Provider-side id when it differs from ours. */
  external_id: z.string().min(1),
  name: z.string().min(1),
  languages: z.array(z.string().min(2)),
  meta: jsonb,
});
export type VoiceRow = z.infer<typeof voiceRowSchema>;

export const captionTemplateRowSchema = z.strictObject({
  /** Negative = built-in (parity). */
  id: captionTemplateIdSchema,
  /** `null` = built-in. */
  workspace_id: idSchema.nullish(),
  name: z.string().min(1),
  spec: captionSpecSchema,
});
export type CaptionTemplateRow = z.infer<typeof captionTemplateRowSchema>;

export const assetRowSchema = z.strictObject({
  id: idSchema,
  workspace_id: idSchema,
  kind: assetKindSchema,
  /** Storage key, never a user-controlled path. */
  key: z.string().min(1),
  bytes: z.int().min(0),
  mime: z.string().min(1),
  meta: jsonb,
  created_at: isoDateTimeSchema,
});
export type AssetRow = z.infer<typeof assetRowSchema>;

// --- video pipeline ---------------------------------------------------------

/**
 * The normalised create request, stored so a retry or a re-render replays the
 * same input. `kind` selects which `create*RequestSchema` produced `body`.
 */
export const videoRequestRowSchema = z.strictObject({
  kind: videoKindSchema,
  body: jsonb,
});
export type VideoRequestRow = z.infer<typeof videoRequestRowSchema>;

/**
 * A one-scene redraw waiting for `create-images`.
 *
 * Stored on the video row rather than in the queue payload, because a job
 * payload is only `{videoId}` (docs/03 §4). It is cleared by the step's commit,
 * so a redelivered job cannot redraw twice.
 */
export const redrawStateSchema = z.strictObject({
  sceneIdx: z.int().min(0),
  /** A nudge appended to the stored scene prompt. */
  prompt: z.string().trim().min(1).max(500).optional(),
});
export type RedrawState = z.infer<typeof redrawStateSchema>;

/**
 * A selective re-narrate waiting for `create-vocal`.
 *
 * The indexes are the scenes whose text changed; they are the only scenes
 * charged to the ledger (the rest are media-cache hits). Cleared by the step's
 * commit, so a redelivered job cannot charge twice.
 */
export const revocalStateSchema = z.strictObject({
  sceneIdxs: z.array(z.int().min(0)).min(1).max(MAX_SCENES),
});
export type RevocalState = z.infer<typeof revocalStateSchema>;

export const videoRowSchema = z.strictObject({
  id: idSchema,
  workspace_id: idSchema,
  kind: videoKindSchema,
  status: videoStatusSchema,
  /** Current (or last failed) step; `null` once a render completed. */
  step: videoStepSchema.nullable(),
  error: jsonb.nullish(),
  request: videoRequestRowSchema,
  plan: jsonb.nullish(),
  redraw: redrawStateSchema.nullish(),
  revocal: revocalStateSchema.nullish(),
  webhook_url: z.string().nullish(),
  duration_ms: z.int().min(0).nullish(),
  video_url: z.string().nullish(),
  editor_seen_at: isoDateTimeSchema.nullish(),
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
  /** OTIO timeline for editorial edits (create-videos step). */
  timeline: jsonb.nullish(),
});
export type VideoRow = z.infer<typeof videoRowSchema>;

export const sceneRowSchema = z.strictObject({
  id: idSchema,
  video_id: idSchema,
  idx: z.int().min(0),
  text: z.string(),
  image_asset_id: idSchema.nullish(),
  video_asset_id: idSchema.nullish(),
  motion: jsonb,
  start_ms: z.int().min(0),
  end_ms: z.int().min(0),
});
export type SceneRow = z.infer<typeof sceneRowSchema>;

export const narrationRowSchema = z.strictObject({
  video_id: idSchema,
  asset_id: idSchema,
  duration_ms: z.int().min(0),
  word_timings: z.array(wordTimingSchema),
  voice_plan: narrationPlanSchema,
});
export type NarrationRow = z.infer<typeof narrationRowSchema>;

export const captionTrackRowSchema = z
  .strictObject({
    video_id: idSchema,
    template_id: captionTemplateIdSchema,
    cues: z.array(captionCueSchema).min(1),
  })
  .superRefine((track, ctx) => {
    for (let index = 1; index < track.cues.length; index += 1) {
      const previous = track.cues[index - 1];
      const cue = track.cues[index];
      if (previous !== undefined && cue !== undefined && cue.startMs < previous.endMs) {
        ctx.addIssue({
          code: 'custom',
          message: 'caption track cues must not overlap',
          path: ['cues', index, 'startMs'],
        });
      }
    }
  });
export type CaptionTrackRow = z.infer<typeof captionTrackRowSchema>;

export const renderRowSchema = z.strictObject({
  id: idSchema,
  video_id: idSchema,
  resolution: resolutionSchema,
  fps: frameRateSchema,
  format: renderFormatSchema,
  asset_id: idSchema.nullish(),
  status: renderStatusSchema,
  created_at: isoDateTimeSchema,
});
export type RenderRow = z.infer<typeof renderRowSchema>;

/** Resumability guard. A live lock means "someone is on this step". */
export const jobLockRowSchema = z.strictObject({
  video_id: idSchema,
  step: videoStepSchema,
  attempt: z.int().min(1),
  started_at: isoDateTimeSchema,
});
export type JobLockRow = z.infer<typeof jobLockRowSchema>;

export const webhookEventRowSchema = z.strictObject({
  id: idSchema,
  video_id: idSchema,
  event: z.enum(['completed', 'failed']),
  attempts: z.int().min(0),
  next_at: isoDateTimeSchema,
  delivered_at: isoDateTimeSchema.nullish(),
  payload: jsonb,
});
export type WebhookEventRow = z.infer<typeof webhookEventRowSchema>;

/**
 * One step attempt, append-only (docs/04 §9).
 *
 * `outcome` is `StepOutcome` plus `retryable`, which never surfaces as a result
 * because the error is rethrown to pg-boss. Metric fields are nullable: a step
 * that has nothing to say leaves them empty rather than inventing zeros.
 */
export const JOB_EVENT_OUTCOMES = [
  'committed',
  'reused',
  'stale',
  'locked',
  'superseded',
  'failed',
  'retryable',
  'missing',
] as const;
export const jobEventOutcomeSchema = z.enum(JOB_EVENT_OUTCOMES);
export type JobEventOutcome = z.infer<typeof jobEventOutcomeSchema>;

export const jobEventRowSchema = z.strictObject({
  id: idSchema,
  video_id: idSchema,
  step: videoStepSchema,
  /** Absent when the attempt never reached a lock (stale/missing). */
  attempt: z.int().min(1).nullish(),
  outcome: jobEventOutcomeSchema,
  error: jsonb.nullish(),
  duration_ms: z.int().min(0),
  adapter: z.string().nullish(),
  items: z.int().min(0).nullish(),
  ok: z.int().min(0).nullish(),
  failed: z.int().min(0).nullish(),
  bytes: z.int().min(0).nullish(),
  cost_units: z.number().min(0).nullish(),
  degraded_from: z.string().nullish(),
  created_at: isoDateTimeSchema,
});
export type JobEventRow = z.infer<typeof jobEventRowSchema>;
