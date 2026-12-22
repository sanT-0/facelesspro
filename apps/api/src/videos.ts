/**
 * `/v1/videos/:id` — the pipeline cursor and its actions.
 *
 * `GET` answers `videoResponseSchema` (the same object webhooks carry) and
 * rewrites the stored render key through `PUBLIC_BASE_URL` + the api's stable
 * `/files/*` prefix; the row → wire mapping lives in `video-response.ts` so no
 * response can drift from the others.
 *
 * `POST /:id/render` only moves a **completed** video back to `rendering`.
 * Generation that has not finished, or that failed, is a `409`: a failure is
 * resumed with `POST /:id/retry` (docs/01 §2), not by rendering a half-built
 * project.
 *
 * `POST /:id/retry` re-enqueues the step recorded on a `failed` video and
 * clears `error`; a `render` failure returns to `rendering`, every other step
 * to `processing`. Earlier steps are untouched, so their artifacts and charges
 * stay as they were.
 *
 * `GET /:id/captions` re-serializes the stored cue track as SRT, VTT, ASS or
 * JSON (docs/07 §2.4). It reads the same rows the render used, so the sidecar
 * and the burned-in captions cannot disagree.
 *
 * `POST /:id/scenes/:idx/redraw` marks one scene of a **completed** video for
 * regeneration; the worker redraws that still and re-renders. The prompt is a
 * nudge on the stored one, and captions/narration are untouched.
 *
 * Every guarded transition and its enqueue share one transaction in the
 * injected queue dependency.
 */

import { Hono } from 'hono';

import {
  CAPTION_MAX_CHARS_PER_LINE,
  DEFAULT_CAPTION_TEMPLATE_ID,
  buildCaptionJsonDocument,
  buildCaptionTrack,
  exportCaptions,
  renderDimensions,
} from '@facelesspro/core';
import {
  apiError,
  captionExportFormatSchema,
  captionJsonExportSchema,
  captionPreviewRequestSchema,
  idSchema,
  redrawSceneRequestSchema,
  renderRequestSchema,
  revocalNarrationRequestSchema,
  saveTimelineRequestSchema,
  scenePlanSchema,
  updateCaptionsRequestSchema,
  videoPlanResponseSchema,
  videoResponseSchema,
  videoRowSchema,
} from '@facelesspro/contracts';
import type {
  CaptionSpec,
  CaptionTrackRow,
  NarrationPlan,
  OtioTimeline,
  RenderOptions,
  SceneRow,
  VideoResponse,
  VideoRow,
  VideoStatus,
  VideoStep,
  WordTiming,
} from '@facelesspro/contracts';

import { withWorkspace } from './auth';
import type { AuthDeps, WorkspaceEnv } from './auth';
import type { CaptionTemplateDeps } from './caption-templates';
import { toVideoResponse, UnpublishableVideo } from './video-response';
import type { VideoArtifacts } from './video-response';

export interface QueueRenderInput {
  /** The authenticated workspace; the guard is scoped to it. */
  readonly workspaceId: string;
  readonly videoId: string;
  /** The profile the render step will read from `video.request.body.render`. */
  readonly render: RenderOptions;
  /** Replaces the stored webhook when present. */
  readonly webhookUrl?: string;
}

export type QueueRenderResult =
  | { readonly kind: 'queued'; readonly video: VideoRow }
  | { readonly kind: 'not_found' }
  /** The video is not in a terminal-generation state; nothing was queued. */
  | { readonly kind: 'conflict'; readonly status: VideoStatus };

export type QueueRender = (input: QueueRenderInput) => Promise<QueueRenderResult>;

export type QueueRetryResult =
  | { readonly kind: 'queued'; readonly video: VideoRow; readonly step: VideoStep }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'conflict'; readonly status: VideoStatus };

export type QueueRetryInput = {
  readonly workspaceId: string;
  readonly videoId: string;
};

export type QueueRetry = (input: QueueRetryInput) => Promise<QueueRetryResult>;

export type QueueCancelInput = {
  readonly workspaceId: string;
  readonly videoId: string;
};

export type QueueCancelResult =
  | { readonly kind: 'queued'; readonly video: VideoRow }
  | { readonly kind: 'not_found' }
  /** Only a `processing` or `rendering` video can be cancelled. */
  | { readonly kind: 'conflict'; readonly status: VideoStatus };

export type QueueCancel = (input: QueueCancelInput) => Promise<QueueCancelResult>;

export interface QueueRedrawInput {
  /** The authenticated workspace; the guard is scoped to it. */
  readonly workspaceId: string;
  readonly videoId: string;
  /** Zero-based scene index from the stored plan. */
  readonly sceneIdx: number;
  /** A nudge appended to the stored scene prompt. */
  readonly prompt?: string;
}

export type QueueRedrawResult =
  | { readonly kind: 'queued'; readonly video: VideoRow }
  | { readonly kind: 'not_found' }
  /** The video has no scene at that index. */
  | { readonly kind: 'scene_not_found' }
  /** Only a completed video can redraw; generation in flight is a conflict. */
  | { readonly kind: 'conflict'; readonly status: VideoStatus };

export type QueueRedraw = (input: QueueRedrawInput) => Promise<QueueRedrawResult>;

export interface QueueRevocalInput {
  /** The authenticated workspace; the guard is scoped to it. */
  readonly workspaceId: string;
  readonly videoId: string;
  /** Only the scenes whose text changed. */
  readonly edits: readonly { readonly idx: number; readonly text: string }[];
}

export type QueueRevocalResult =
  | { readonly kind: 'queued'; readonly video: VideoRow }
  | { readonly kind: 'not_found' }
  /** No stored scene has that index. */
  | { readonly kind: 'scene_not_found'; readonly idx: number }
  /** Every submitted text already matches the stored one. */
  | { readonly kind: 'unchanged' }
  /** An uploaded voiceover cannot be re-narrated from text. */
  | { readonly kind: 'voiceover' }
  /** The video has no editable scene narration (not an AI-video V3 project). */
  | { readonly kind: 'not_narratable' }
  /** Only a completed video can be re-narrated. */
  | { readonly kind: 'conflict'; readonly status: VideoStatus }
  /** The edited script no longer fits the stored request. */
  | {
      readonly kind: 'invalid_request';
      readonly message: string;
      readonly field: string;
    };

export type QueueRevocal = (
  input: QueueRevocalInput,
) => Promise<QueueRevocalResult>;

export interface QueueRecaptionInput {
  /** The authenticated workspace; the guard is scoped to it. */
  readonly workspaceId: string;
  readonly videoId: string;
  /** Replaces the request's template; absent keeps the current one. */
  readonly templateId?: number;
  /** Replaces the request's spec override; absent clears it. */
  readonly spec?: CaptionSpec;
}

export type QueueRecaptionResult =
  | { readonly kind: 'queued'; readonly video: VideoRow }
  | { readonly kind: 'not_found' }
  /** Captions are off, or the video is not an AI-video V3 project. */
  | { readonly kind: 'no_captions' }
  /** Only a completed video can change its caption style. */
  | { readonly kind: 'conflict'; readonly status: VideoStatus };

export type QueueRecaption = (
  input: QueueRecaptionInput,
) => Promise<QueueRecaptionResult>;

export interface QueueTimelineInput {
  /** The authenticated workspace; the guard is scoped to it. */
  readonly workspaceId: string;
  readonly videoId: string;
  /** The OTIO timeline to store. */
  readonly timeline: OtioTimeline;
}

export type QueueTimelineResult =
  | { readonly kind: 'queued'; readonly video: VideoRow }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'conflict'; readonly status: VideoStatus };

export type QueueTimeline = (
  input: QueueTimelineInput,
) => Promise<QueueTimelineResult>;

export interface VideoRouteDeps extends AuthDeps, CaptionTemplateDeps {
  /** Any status inside this workspace, so the route can answer 404. */
  readonly readVideo: (
    workspaceId: string,
    id: string,
  ) => Promise<VideoRow | null>;
  /** Guarded render transition + enqueue in one Postgres transaction. */
  readonly queueRender: QueueRender;
  /** Guarded failed-step resume + enqueue in one Postgres transaction. */
  readonly queueRetry: QueueRetry;
  /** Guarded cancel transition in one Postgres transaction (no job enqueued). */
  readonly queueCancel: QueueCancel;
  /** Guarded one-scene redraw + enqueue in one Postgres transaction. */
  readonly queueRedraw: QueueRedraw;
  /** Guarded selective re-narrate + enqueue in one Postgres transaction. */
  readonly queueRevocal: QueueRevocal;
  /** Guarded caption-style save + enqueue in one Postgres transaction. */
  readonly queueRecaption: QueueRecaption;
  /** Guarded timeline update in one Postgres transaction. */
  readonly queueTimeline: QueueTimeline;
  /** Scene rows + still keys, ordered by `idx`, scoped to the workspace. */
  readonly readVideoScenes: (
    workspaceId: string,
    id: string,
  ) => Promise<
    readonly { readonly scene: SceneRow; readonly imageKey: string | null }[]
  >;
  /** The stored narration plan, or `null` before `create-vocal` commits. */
  readonly readVideoVoicePlan: (
    workspaceId: string,
    id: string,
  ) => Promise<NarrationPlan | null>;
  /** Storage key of the narration master, or `null` before `create-vocal` commits. */
  readonly readVideoNarrationKey: (
    workspaceId: string,
    id: string,
  ) => Promise<string | null>;
  /** The stored cue track, or `null` before `create-captions` commits. */
  readonly readVideoCaptions: (
    workspaceId: string,
    id: string,
  ) => Promise<CaptionTrackRow | null>;
  /** The stored narration word timings, or `null` before `create-vocal` commits. */
  readonly readVideoWordTimings: (
    workspaceId: string,
    id: string,
  ) => Promise<readonly WordTiming[] | null>;
  /** Absolute origin that serves `/files/*`, e.g. `http://127.0.0.1:3001`. */
  readonly publicBaseUrl: string;
}

type MappedVideo =
  | { readonly ok: true; readonly body: VideoResponse }
  | { readonly ok: false; readonly message: string };

function mapStoredVideo(
  stored: VideoRow,
  base: string,
  artifacts: VideoArtifacts = {},
): MappedVideo {
  const row = videoRowSchema.safeParse(stored);
  if (!row.success) {
    return { ok: false, message: 'stored video row is invalid' };
  }
  try {
    return {
      ok: true,
      body: videoResponseSchema.parse(
        toVideoResponse(row.data, base, artifacts),
      ),
    };
  } catch (failure) {
    if (failure instanceof UnpublishableVideo) {
      return { ok: false, message: failure.message };
    }
    throw failure;
  }
}

/** Parse the body; an empty body means "render with the defaults". */
async function readRenderBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text.trim().length === 0) return {};
  return JSON.parse(text) as unknown;
}

/**
 * The stored create request is `unknown`, so a size is read defensively. An
 * unrecognised or absent size is the documented default (`landscape`).
 */
function storedSize(body: unknown): 'landscape' | 'portrait' {
  if (typeof body === 'object' && body !== null) {
    const size = (body as { size?: unknown }).size;
    if (size === 'portrait') return 'portrait';
  }
  return 'landscape';
}

/** Zod issue → the `field` a client can highlight, matching the other routes. */
function issueField(issue: {
  readonly path: readonly PropertyKey[];
  readonly code: string;
  readonly keys?: readonly string[];
} | undefined): string | undefined {
  if (issue === undefined) return undefined;
  if (issue.path.length > 0) return issue.path.map(String).join('.');
  if (issue.code === 'unrecognized_keys' && issue.keys !== undefined) {
    return issue.keys[0];
  }
  return undefined;
}

const STORAGE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Every media reference must live under this workspace's storage prefix. */
function firstForeignReference(timeline: OtioTimeline, workspaceId: string): string | null {
  const prefix = `ws/${workspaceId}/`;
  for (const [trackIndex, track] of timeline.tracks.entries()) {
    for (const [childIndex, child] of track.children.entries()) {
      const url = child.media_reference.external_url;
      const valid =
        url.startsWith(prefix) &&
        url
          .slice(prefix.length)
          .split('/')
          .every((segment) => STORAGE_SEGMENT.test(segment));
      if (!valid) {
        return `timeline.tracks.${trackIndex}.children.${childIndex}.media_reference.external_url`;
      }
    }
  }
  return null;
}

export function createVideoRoutes(deps: VideoRouteDeps): Hono<WorkspaceEnv> {
  const app = new Hono<WorkspaceEnv>();
  const base = deps.publicBaseUrl.replace(/\/+$/, '');
  if (base.length === 0) throw new TypeError('publicBaseUrl is empty');

  // The key resolves the workspace once; every handler below is scoped by it.
  app.use('*', withWorkspace(deps));

  app.get('/:id/plan', async (c) => {
    const id = c.req.param('id');
    if (!idSchema.safeParse(id).success) {
      return c.json(apiError('invalid_request', 'id must be a UUID', 'id'), 400);
    }

    const workspaceId = c.get('workspaceId');
    const stored = await deps.readVideo(workspaceId, id);
    if (stored === null) {
      return c.json(apiError('not_found', 'video not found'), 404);
    }

    if (stored.plan === null || stored.plan === undefined) {
      return c.json(apiError('not_found', 'plan not available'), 404);
    }

    const plan = scenePlanSchema.safeParse(stored.plan);
    if (!plan.success) {
      return c.json(apiError('internal', 'stored plan is invalid'), 500);
    }

    const voicePlan = await deps.readVideoVoicePlan(workspaceId, id);
    return c.json(
      videoPlanResponseSchema.parse({ plan: plan.data, voicePlan }),
      200,
    );
  });

  app.get('/:id', async (c) => {
    const id = c.req.param('id');
    if (!idSchema.safeParse(id).success) {
      return c.json(apiError('invalid_request', 'id must be a UUID', 'id'), 400);
    }

    const stored = await deps.readVideo(c.get('workspaceId'), id);
    if (stored === null) {
      return c.json(apiError('not_found', 'video not found'), 404);
    }

    const workspaceId = c.get('workspaceId');
    const [scenes, voicePlan, narrationKey] = await Promise.all([
      deps.readVideoScenes(workspaceId, id),
      deps.readVideoVoicePlan(workspaceId, id),
      deps.readVideoNarrationKey(workspaceId, id),
    ]);

    const mapped = mapStoredVideo(stored, base, {
      scenes,
      ...(voicePlan === null ? {} : { voicePlan }),
      ...(narrationKey === null ? {} : { narrationKey }),
    });
    if (!mapped.ok) return c.json(apiError('internal', mapped.message), 500);
    return c.json(mapped.body, 200);
  });

  /**
   * One stored cue track, re-serialized as the requested sidecar. The cues are
   * the same rows the render used, so SRT/VTT/JSON cannot drift from the video.
   * ASS uses the 1080p design canvas (libass scales it to 2K/4K) and the stored
   * template's style when that template still exists.
   */
  app.get('/:id/captions', async (c) => {
    const id = c.req.param('id');
    if (!idSchema.safeParse(id).success) {
      return c.json(apiError('invalid_request', 'id must be a UUID', 'id'), 400);
    }

    const format = captionExportFormatSchema.safeParse(c.req.query('format') ?? 'srt');
    if (!format.success) {
      return c.json(
        apiError('invalid_request', 'format must be srt, vtt, ass or json', 'format'),
        400,
      );
    }

    const workspaceId = c.get('workspaceId');
    const stored = await deps.readVideo(workspaceId, id);
    if (stored === null) {
      return c.json(apiError('not_found', 'video not found'), 404);
    }

    const track = await deps.readVideoCaptions(workspaceId, id);
    if (track === null) {
      return c.json(apiError('not_found', 'captions not available'), 404);
    }

    const templates = await deps.listCaptionTemplates();
    const template = templates.find((candidate) => candidate.id === track.template_id);

    try {
      const exported = exportCaptions(track.cues, format.data, {
        dimensions: renderDimensions(1080, storedSize(stored.request.body)),
        ...(template === undefined ? {} : { style: template.spec }),
      });
      c.header('content-type', exported.mimeType);
      c.header(
        'content-disposition',
        `inline; filename="captions.${exported.extension}"`,
      );
      c.header('cache-control', 'private, max-age=300');
      return c.body(exported.contents, 200);
    } catch {
      return c.json(apiError('internal', 'stored caption track is invalid'), 500);
    }
  });

  /**
   * Re-group the stored word timings with another template or spec, without
   * writing anything. The words are the narrator's global timings (`run.start +
   * word.local`), so a preview cannot invent a timing the render would not use.
   */
  app.post('/:id/captions/preview', async (c) => {
    const id = c.req.param('id');
    if (!idSchema.safeParse(id).success) {
      return c.json(apiError('invalid_request', 'id must be a UUID', 'id'), 400);
    }

    let payload: unknown;
    try {
      payload = await readRenderBody(c.req.raw);
    } catch {
      return c.json(apiError('invalid_request', 'request body must be JSON'), 400);
    }

    const parsed = captionPreviewRequestSchema.safeParse(payload);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      let field: string | undefined;
      if (issue !== undefined) {
        if (issue.path.length > 0) {
          field = issue.path.join('.');
        } else if (issue.code === 'unrecognized_keys' && issue.keys.length > 0) {
          field = issue.keys[0];
        }
      }
      return c.json(
        apiError('invalid_request', issue?.message ?? 'invalid request', field),
        400,
      );
    }

    const workspaceId = c.get('workspaceId');
    const stored = await deps.readVideo(workspaceId, id);
    if (stored === null) {
      return c.json(apiError('not_found', 'video not found'), 404);
    }

    const words = await deps.readVideoWordTimings(workspaceId, id);
    if (words === null) {
      return c.json(apiError('not_found', 'captions not available'), 404);
    }

    const requestedTemplateId = parsed.data.templateId;
    const templateId = requestedTemplateId ?? DEFAULT_CAPTION_TEMPLATE_ID;
    const templates = await deps.listCaptionTemplates();
    const template = templates.find((candidate) => candidate.id === templateId);
    if (template === undefined && requestedTemplateId !== undefined) {
      return c.json(
        apiError('invalid_request', 'unknown caption template', 'templateId'),
        400,
      );
    }

    const spec = { ...(template?.spec ?? {}), ...(parsed.data.spec ?? {}) };
    const size = storedSize(stored.request.body);

    try {
      const cues = buildCaptionTrack(
        words.map((word) => ({
          text: word.text,
          startMs: word.start_ms,
          endMs: word.end_ms,
        })),
        {
          wordLimit: spec.wordLimit,
          maxLines: spec.maxLines,
          maxCharsPerLine: CAPTION_MAX_CHARS_PER_LINE[size],
          emoji: spec.emoji ?? false,
        },
      );
      const document = captionJsonExportSchema.parse(
        buildCaptionJsonDocument(cues),
      );
      return c.json(document, 200);
    } catch {
      return c.json(
        apiError('internal', 'stored narration timings are invalid'),
        500,
      );
    }
  });

  app.post('/:id/render', async (c) => {
    const id = c.req.param('id');
    if (!idSchema.safeParse(id).success) {
      return c.json(apiError('invalid_request', 'id must be a UUID', 'id'), 400);
    }

    let payload: unknown;
    try {
      payload = await readRenderBody(c.req.raw);
    } catch {
      return c.json(apiError('invalid_request', 'request body must be JSON'), 400);
    }

    const parsed = renderRequestSchema.safeParse(payload);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      let field: string | undefined;
      if (issue !== undefined) {
        if (issue.path.length > 0) {
          field = issue.path.join('.');
        } else if (issue.code === 'unrecognized_keys' && issue.keys.length > 0) {
          // `{unknown: true}` has no path; name the offending key instead.
          field = issue.keys[0];
        }
      }
      return c.json(
        apiError(
          'invalid_request',
          issue?.message ?? 'invalid request',
          field,
        ),
        400,
      );
    }

    const { webhookUrl, ...render } = parsed.data;
    const result = await deps.queueRender({
      workspaceId: c.get('workspaceId'),
      videoId: id,
      render,
      ...(webhookUrl === undefined ? {} : { webhookUrl }),
    });

    switch (result.kind) {
      case 'not_found':
        return c.json(apiError('not_found', 'video not found'), 404);
      case 'conflict':
        return c.json(apiError('conflict', `video is ${result.status}`), 409);
      case 'queued': {
        const mapped = mapStoredVideo(result.video, base);
        if (!mapped.ok) return c.json(apiError('internal', mapped.message), 500);
        return c.json(mapped.body, 202);
      }
    }
  });

  app.post('/:id/retry', async (c) => {
    const id = c.req.param('id');
    if (!idSchema.safeParse(id).success) {
      return c.json(apiError('invalid_request', 'id must be a UUID', 'id'), 400);
    }

    const result = await deps.queueRetry({
      workspaceId: c.get('workspaceId'),
      videoId: id,
    });
    switch (result.kind) {
      case 'not_found':
        return c.json(apiError('not_found', 'video not found'), 404);
      case 'conflict':
        return c.json(apiError('conflict', `video is ${result.status}`), 409);
      case 'queued': {
        const mapped = mapStoredVideo(result.video, base);
        if (!mapped.ok) return c.json(apiError('internal', mapped.message), 500);
        return c.json(mapped.body, 202);
      }
    }
  });

  app.post('/:id/cancel', async (c) => {
    const id = c.req.param('id');
    if (!idSchema.safeParse(id).success) {
      return c.json(apiError('invalid_request', 'id must be a UUID', 'id'), 400);
    }

    const result = await deps.queueCancel({
      workspaceId: c.get('workspaceId'),
      videoId: id,
    });
    switch (result.kind) {
      case 'not_found':
        return c.json(apiError('not_found', 'video not found'), 404);
      case 'conflict':
        return c.json(apiError('conflict', `video is ${result.status}`), 409);
      case 'queued': {
        const mapped = mapStoredVideo(result.video, base);
        if (!mapped.ok) return c.json(apiError('internal', mapped.message), 500);
        return c.json(mapped.body, 200);
      }
    }
  });

  app.post('/:id/scenes/:idx/redraw', async (c) => {
    const id = c.req.param('id');
    if (!idSchema.safeParse(id).success) {
      return c.json(apiError('invalid_request', 'id must be a UUID', 'id'), 400);
    }

    const idxText = c.req.param('idx');
    if (!/^(0|[1-9]\d*)$/.test(idxText)) {
      return c.json(
        apiError('invalid_request', 'idx must be a non-negative integer', 'idx'),
        400,
      );
    }
    const sceneIdx = Number(idxText);
    // Postgres `integer` tops out at 2^31-1; a longer index is a bad request,
    // not a 500 from the driver.
    if (!Number.isSafeInteger(sceneIdx) || sceneIdx > 2_147_483_647) {
      return c.json(
        apiError('invalid_request', 'idx must fit in a 32-bit integer', 'idx'),
        400,
      );
    }

    let payload: unknown;
    try {
      payload = await readRenderBody(c.req.raw);
    } catch {
      return c.json(apiError('invalid_request', 'request body must be JSON'), 400);
    }

    const parsed = redrawSceneRequestSchema.safeParse(payload);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      let field: string | undefined;
      if (issue !== undefined) {
        if (issue.path.length > 0) {
          field = issue.path.join('.');
        } else if (issue.code === 'unrecognized_keys' && issue.keys.length > 0) {
          field = issue.keys[0];
        }
      }
      return c.json(
        apiError('invalid_request', issue?.message ?? 'invalid request', field),
        400,
      );
    }

    const result = await deps.queueRedraw({
      workspaceId: c.get('workspaceId'),
      videoId: id,
      sceneIdx,
      ...(parsed.data.prompt === undefined ? {} : { prompt: parsed.data.prompt }),
    });

    switch (result.kind) {
      case 'not_found':
        return c.json(apiError('not_found', 'video not found'), 404);
      case 'scene_not_found':
        return c.json(apiError('not_found', 'scene not found'), 404);
      case 'conflict':
        return c.json(apiError('conflict', `video is ${result.status}`), 409);
      case 'queued': {
        const mapped = mapStoredVideo(result.video, base);
        if (!mapped.ok) return c.json(apiError('internal', mapped.message), 500);
        return c.json(mapped.body, 202);
      }
    }
  });

  app.post('/:id/narration', async (c) => {
    const id = c.req.param('id');
    if (!idSchema.safeParse(id).success) {
      return c.json(apiError('invalid_request', 'id must be a UUID', 'id'), 400);
    }

    let payload: unknown;
    try {
      payload = await readRenderBody(c.req.raw);
    } catch {
      return c.json(apiError('invalid_request', 'request body must be JSON'), 400);
    }

    const parsed = revocalNarrationRequestSchema.safeParse(payload);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      let field: string | undefined;
      if (issue !== undefined) {
        if (issue.path.length > 0) {
          field = issue.path.join('.');
        } else if (issue.code === 'unrecognized_keys' && issue.keys.length > 0) {
          field = issue.keys[0];
        }
      }
      return c.json(
        apiError('invalid_request', issue?.message ?? 'invalid request', field),
        400,
      );
    }

    const result = await deps.queueRevocal({
      workspaceId: c.get('workspaceId'),
      videoId: id,
      edits: parsed.data.scenes,
    });

    switch (result.kind) {
      case 'not_found':
        return c.json(apiError('not_found', 'video not found'), 404);
      case 'scene_not_found':
        return c.json(apiError('not_found', `scene ${result.idx} not found`), 404);
      case 'unchanged':
        return c.json(
          apiError('invalid_request', 'no scene text changed', 'scenes'),
          400,
        );
      case 'voiceover':
        return c.json(
          apiError('conflict', 'video narration is an uploaded voiceover'),
          409,
        );
      case 'not_narratable':
        return c.json(
          apiError('conflict', 'video has no editable narration'),
          409,
        );
      case 'invalid_request':
        return c.json(
          apiError('invalid_request', result.message, result.field),
          400,
        );
      case 'conflict':
        return c.json(apiError('conflict', `video is ${result.status}`), 409);
      case 'queued': {
        const mapped = mapStoredVideo(result.video, base);
        if (!mapped.ok) return c.json(apiError('internal', mapped.message), 500);
        return c.json(mapped.body, 202);
      }
    }
  });

  app.post('/:id/captions', async (c) => {
    const id = c.req.param('id');
    if (!idSchema.safeParse(id).success) {
      return c.json(apiError('invalid_request', 'id must be a UUID', 'id'), 400);
    }

    let payload: unknown;
    try {
      payload = await readRenderBody(c.req.raw);
    } catch {
      return c.json(apiError('invalid_request', 'request body must be JSON'), 400);
    }

    const parsed = updateCaptionsRequestSchema.safeParse(payload);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      let field: string | undefined;
      if (issue !== undefined) {
        if (issue.path.length > 0) {
          field = issue.path.join('.');
        } else if (issue.code === 'unrecognized_keys' && issue.keys.length > 0) {
          field = issue.keys[0];
        }
      }
      return c.json(
        apiError('invalid_request', issue?.message ?? 'invalid request', field),
        400,
      );
    }

    // An unknown template would fail inside the worker after the video has
    // already moved; reject it here like the preview route does.
    if (parsed.data.templateId !== undefined) {
      const templates = await deps.listCaptionTemplates();
      if (!templates.some((template) => template.id === parsed.data.templateId)) {
        return c.json(
          apiError('invalid_request', 'unknown caption template', 'templateId'),
          400,
        );
      }
    }

    const result = await deps.queueRecaption({
      workspaceId: c.get('workspaceId'),
      videoId: id,
      ...(parsed.data.templateId === undefined
        ? {}
        : { templateId: parsed.data.templateId }),
      ...(parsed.data.spec === undefined ? {} : { spec: parsed.data.spec }),
    });

    switch (result.kind) {
      case 'not_found':
        return c.json(apiError('not_found', 'video not found'), 404);
      case 'no_captions':
        return c.json(apiError('conflict', 'video has no captions'), 409);
      case 'conflict':
        return c.json(apiError('conflict', `video is ${result.status}`), 409);
      case 'queued': {
        const mapped = mapStoredVideo(result.video, base);
        if (!mapped.ok) return c.json(apiError('internal', mapped.message), 500);
        return c.json(mapped.body, 202);
      }
    }
  });

  /**
   * GET /:id/timeline — returns the stored OTIO timeline for editorial editing.
   * The timeline is written by the `create-videos` step and read by the editor.
   */
  app.get('/:id/timeline', async (c) => {
    const id = c.req.param('id');
    if (!idSchema.safeParse(id).success) {
      return c.json(apiError('invalid_request', 'id must be a UUID', 'id'), 400);
    }

    const stored = await deps.readVideo(c.get('workspaceId'), id);
    if (stored === null) {
      return c.json(apiError('not_found', 'video not found'), 404);
    }

    if (stored.timeline === null || stored.timeline === undefined) {
      return c.json(apiError('not_found', 'timeline not available'), 404);
    }

    return c.json(stored.timeline, 200);
  });

  /**
   * POST /:id/timeline — updates the OTIO timeline (e.g., after editor edits).
   * Only completed videos can have their timeline updated.
   */
  app.post('/:id/timeline', async (c) => {
    const id = c.req.param('id');
    if (!idSchema.safeParse(id).success) {
      return c.json(apiError('invalid_request', 'id must be a UUID', 'id'), 400);
    }

    let payload: unknown;
    try {
      payload = await readRenderBody(c.req.raw);
    } catch {
      return c.json(apiError('invalid_request', 'request body must be JSON'), 400);
    }

    const parsed = saveTimelineRequestSchema.safeParse(payload);
    if (!parsed.success) {
      return c.json(
        apiError(
          'invalid_request',
          parsed.error.issues[0]?.message ?? 'invalid timeline',
          issueField(parsed.error.issues[0]),
        ),
        400,
      );
    }

    const workspaceId = c.get('workspaceId');
    const badReference = firstForeignReference(parsed.data.timeline, workspaceId);
    if (badReference !== null) {
      return c.json(
        apiError(
          'invalid_request',
          'media_reference.external_url must be a storage key in this workspace',
          badReference,
        ),
        400,
      );
    }

    const result = await deps.queueTimeline({
      workspaceId,
      videoId: id,
      timeline: parsed.data.timeline,
    });

    switch (result.kind) {
      case 'not_found':
        return c.json(apiError('not_found', 'video not found'), 404);
      case 'conflict':
        return c.json(apiError('conflict', `video is ${result.status}`), 409);
      case 'queued':
        return c.json({ ok: true }, 200);
    }
  });

  return app;
}
