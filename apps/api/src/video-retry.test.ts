import { describe, expect, it, vi } from 'vitest';

import {
  createAiVideoV3RequestSchema,
  type VideoRow,
} from '@facelesspro/contracts';

import { createApp } from './app';
import { testAuth, testClient, NOW, WORKSPACE_ID } from './test-auth';
import type { QueueCancelInput, QueueCancelResult, QueueRetryInput, QueueRetryResult } from './videos';

const VIDEO_ID = '11111111-1111-4111-8111-111111111111';
const STYLE_ID = '33333333-3333-4333-8333-333333333333';
const BASE = 'http://api.test';
const RENDER_KEY = `ws/${WORKSPACE_ID}/videos/${VIDEO_ID}/render-1080p-30-standard.mp4`;

const body = createAiVideoV3RequestSchema.parse({
  artStyleId: STYLE_ID,
  script: 'வணக்கம் நண்பர்களே. Today fire!',
  captions: true,
  render: { resolution: 1080, frameRate: 30, format: 'standard' },
});

function row(overrides: Partial<VideoRow> = {}): VideoRow {
  return {
    id: VIDEO_ID,
    workspace_id: WORKSPACE_ID,
    kind: 'ai-video-v3',
    status: 'failed',
    step: 'create-images',
    error: { code: 'upstream_failed', message: 'image provider timed out' },
    request: { kind: 'ai-video-v3', body },
    plan: null,
    webhook_url: null,
    duration_ms: null,
    video_url: null,
    editor_seen_at: null,
    created_at: '2026-11-05T08:00:00.000Z',
    updated_at: '2026-11-05T08:03:00.000Z',
    ...overrides,
  };
}

function appWith(
  queueRetry: (input: QueueRetryInput) => Promise<QueueRetryResult>,
  queueCancel: (input: QueueCancelInput) => Promise<QueueCancelResult>,
) {
  return testClient(createApp({
    probes: { db: async () => {}, queue: async () => {} },
    storageRoot: '.data-test',
    submitArtStyle: async () => {},
    listArtStyles: async () => [],
    readArtStyle: async () => null,
    listCaptionTemplates: async () => [],
    findWorkspace: async () => null,
    listCreditLogs: async () => [],
    listVoices: async () => [],    listSoundEffects: async () => [],
    listBackgroundVideos: async () => [],    synthesizeTts: async () => ({
      audioUrl: "http://api.test/files/tts/abc.mp3",
      durationMs: 5000,
      voiceId: "edge:ta-IN-ValluvarNeural",
    }),


    listBalanceLogs: async () => [],
    topUpBalance: async () => ({ balance: 0, entry: { id: '', kind: 'topup', amountCents: 0, meta: null, createdAt: '' } }),
    readVideo: async () => null,
    readVideoScenes: async () => [],
    readVideoVoicePlan: async () => null,
    readVideoCaptions: async () => null,
    readVideoNarrationKey: async () => null,
    readVideoWordTimings: async () => null,
    queueRender: async () => ({ kind: 'not_found' }),
    queueRetry,
    queueCancel,
    queueRedraw: async () => ({ kind: 'not_found' }),
    queueRevocal: async () => ({ kind: 'not_found' }),
    queueRecaption: async () => ({ kind: 'not_found' }),
    queueTimeline: async () => ({ kind: 'not_found' }),
    ...testAuth(WORKSPACE_ID),
    createApiKey: async () => {
      throw new Error('api keys are not used in this suite');
    },
    listApiKeys: async () => [],
    revokeApiKey: async () => null,
    submitVideo: async () => {
      throw new Error("ai-videos-v3 is not used in this suite");
    },
    storeFile: async () => ({
      key: "test-key",
      bytes: 0,
      mime: "application/octet-stream",
    }),

    publicBaseUrl: BASE,
    listMembers: async () => [],
    checkSeatLimit: async () => ({ limit: 10, current: 1, exceeded: false }),
    findUserByEmail: async () => null,
    createUser: async () => ({ id: "test-user", email: "test@test.com", name: "Test" }),
    addMember: async () => ({ id: "test-user", workspaceId: WORKSPACE_ID, userId: "test-user", email: "test@test.com", name: "Test", role: "editor", joinedAt: NOW.toISOString() }),
    updateMemberRole: async () => ({ id: "test-user", workspaceId: WORKSPACE_ID, userId: "test-user", email: "test@test.com", name: "Test", role: "editor", joinedAt: NOW.toISOString() }),
    removeMember: async () => {},
  }));
}

async function retry(app: ReturnType<typeof appWith>): Promise<Response> {
  return app.request(`/v1/videos/${VIDEO_ID}/retry`, { method: 'POST' });
}

describe('POST /v1/videos/:id/retry', () => {
  it('answers 401 without a key and never touches the queue', async () => {
    const queueRetry = vi.fn(
      async (_input: QueueRetryInput): Promise<QueueRetryResult> => ({
        kind: 'not_found',
      }),
    );
    const queueCancel = vi.fn(
      async (_input: QueueCancelInput): Promise<QueueCancelResult> => ({
        kind: 'not_found',
      }),
    );
    const response = await appWith(queueRetry, queueCancel).raw(`/v1/videos/${VIDEO_ID}/retry`, {
      method: 'POST',
    });

    expect(response.status).toBe(401);
    expect(queueRetry).not.toHaveBeenCalled();
  });

  it('resumes a failed generation step and clears the error', async () => {
    const queueRetry = vi.fn(
      async (_input: QueueRetryInput): Promise<QueueRetryResult> => ({
        kind: 'queued',
        step: 'create-images',
        video: row({ status: 'processing', error: null }),
      }),
    );
    const queueCancel = vi.fn(
      async (_input: QueueCancelInput): Promise<QueueCancelResult> => ({
        kind: 'not_found',
      }),
    );
    const response = await retry(appWith(queueRetry, queueCancel));

    expect(response.status).toBe(202);
    expect(queueRetry).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      videoId: VIDEO_ID,
    });
    expect(await response.json()).toEqual({
      id: VIDEO_ID,
      kind: 'ai-video-v3',
      status: 'processing',
      step: 'create-images',
      render: true,
      error: null,
      editorUrl: `${BASE}/editor?id=${VIDEO_ID}`,
      createdAt: '2026-11-05T08:00:00.000Z',
      updatedAt: '2026-11-05T08:03:00.000Z',
    });
  });

  it('returns a failed render to rendering and keeps the old mp4 playable', async () => {
    const queueRetry = vi.fn(
      async (_input: QueueRetryInput): Promise<QueueRetryResult> => ({
        kind: 'queued',
        step: 'render',
        video: row({
          status: 'rendering',
          step: 'render',
          error: null,
          duration_ms: 180_000,
          video_url: RENDER_KEY,
        }),
      }),
    );
    const queueCancel = vi.fn(
      async (_input: QueueCancelInput): Promise<QueueCancelResult> => ({
        kind: 'not_found',
      }),
    );
    const response = await retry(appWith(queueRetry, queueCancel));

    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({
      status: 'rendering',
      step: 'render',
      error: null,
      durationMs: 180_000,
      videoUrl: `${BASE}/files/${RENDER_KEY}`,
    });
  });

  it.each([
    ['processing', 'processing'],
    ['rendering', 'rendering'],
    ['completed', 'completed'],
  ] as const)('refuses to retry a %s video', async (status, reported) => {
    const queueRetry = vi.fn(
      async (_input: QueueRetryInput): Promise<QueueRetryResult> => ({
        kind: 'conflict',
        status,
      }),
    );
    const queueCancel = vi.fn(
      async (_input: QueueCancelInput): Promise<QueueCancelResult> => ({
        kind: 'not_found',
      }),
    );
    const response = await retry(appWith(queueRetry, queueCancel));

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: { code: 'conflict', message: `video is ${reported}` },
    });
  });

  it('answers 404 for an unknown id', async () => {
    const queueRetry = vi.fn(
      async (_input: QueueRetryInput): Promise<QueueRetryResult> => ({ kind: 'not_found' }),
    );
    const queueCancel = vi.fn(
      async (_input: QueueCancelInput): Promise<QueueCancelResult> => ({ kind: 'not_found' }),
    );
    const response = await retry(appWith(queueRetry, queueCancel));

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: 'not_found', message: 'video not found' },
    });
  });

  it('answers 400 for a malformed id without touching the queue', async () => {
    const queueRetry = vi.fn(
      async (_input: QueueRetryInput): Promise<QueueRetryResult> => ({ kind: 'not_found' }),
    );
    const queueCancel = vi.fn(
      async (_input: QueueCancelInput): Promise<QueueCancelResult> => ({ kind: 'not_found' }),
    );
    const response = await appWith(queueRetry, queueCancel).request('/v1/videos/nope/retry', {
      method: 'POST',
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: 'invalid_request', message: 'id must be a UUID', field: 'id' },
    });
    expect(queueRetry).not.toHaveBeenCalled();
  });

  it('answers 500 when the resumed row does not match the video contract', async () => {
    const queueRetry = vi.fn(
      async (_input: QueueRetryInput): Promise<QueueRetryResult> => ({
        kind: 'queued',
        step: 'create-images',
        video: { ...row(), status: 'done' } as unknown as VideoRow,
      }),
    );
    const queueCancel = vi.fn(
      async (_input: QueueCancelInput): Promise<QueueCancelResult> => ({ kind: 'not_found' }),
    );
    const response = await retry(appWith(queueRetry, queueCancel));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: 'internal', message: 'stored video row is invalid' },
    });
  });
});
