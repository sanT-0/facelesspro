/**
 * `GET/POST /v1/videos/:id/timeline` — editor load and save of the OTIO timeline.
 *
 * The queue dependency is a fake here: the route validates the body, scopes
 * media references to the authenticated workspace and translates the guarded
 * transition into 200/400/404/409. Persistence itself is exercised against
 * Postgres in `videos.db.test.ts`.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  createAiVideoV3RequestSchema,
  msRangeToTimeRange,
  msToRationalTime,
  type OtioTimeline,
  type VideoRow,
} from '@facelesspro/contracts';

import { createApp } from './app';
import { testAuth, testClient, NOW, WORKSPACE_ID } from './test-auth';
import type { QueueTimelineInput, QueueTimelineResult } from './videos';

const VIDEO_ID = '11111111-1111-4111-8111-111111111111';
const STYLE_ID = '33333333-3333-4333-8333-333333333333';
const BASE = 'http://api.test';
const RATE = 30;
const VIDEO_PREFIX = `ws/${WORKSPACE_ID}/videos/${VIDEO_ID}`;

const body = createAiVideoV3RequestSchema.parse({
  artStyleId: STYLE_ID,
  script: 'வணக்கம் நண்பர்களே. Today fire!',
  captions: true,
  render: false,
});

function row(overrides: Partial<VideoRow> = {}): VideoRow {
  return {
    id: VIDEO_ID,
    workspace_id: WORKSPACE_ID,
    kind: 'ai-video-v3',
    status: 'completed',
    step: null,
    error: null,
    request: { kind: 'ai-video-v3', body },
    plan: null,
    redraw: null,
    revocal: null,
    webhook_url: null,
    duration_ms: 4000,
    video_url: null,
    editor_seen_at: null,
    created_at: '2026-11-05T08:00:00.000Z',
    updated_at: '2026-11-05T08:03:00.000Z',
    timeline: null,
    ...overrides,
  };
}

function clip(name: string, startMs: number, endMs: number) {
  return {
    name,
    source_range: msRangeToTimeRange(startMs, endMs, RATE),
    media_reference: { external_url: `${VIDEO_PREFIX}/frames/${name}.png` },
  };
}

function timeline(): OtioTimeline {
  return {
    OTIO_SCHEMA: 'Timeline.1',
    name: 'Test timeline',
    global_start_time: msToRationalTime(0, RATE),
    duration: msToRationalTime(4000, RATE),
    tracks: [
      {
        name: 'Video',
        kind: 'Video',
        children: [clip('0001', 0, 2000), clip('0002', 2000, 4000)],
      },
      {
        name: 'Audio',
        kind: 'Audio',
        children: [
          {
            name: 'Narration',
            source_range: msRangeToTimeRange(0, 4000, RATE),
            media_reference: { external_url: `${VIDEO_PREFIX}/audio/master.mp3` },
          },
        ],
      },
    ],
  };
}

function appWith(options: {
  readonly video?: VideoRow | null;
  readonly queueTimeline?: (input: QueueTimelineInput) => Promise<QueueTimelineResult>;
} = {}) {
  const queueTimeline = vi.fn(
    options.queueTimeline ??
      (async (): Promise<QueueTimelineResult> => ({ kind: 'queued', video: row() })),
  );
  const client = testClient(
    createApp({
      probes: { db: async () => {}, queue: async () => {} },
      storageRoot: '.data-test',
      submitArtStyle: async () => {},
      listArtStyles: async () => [],
      readArtStyle: async () => null,
      listCaptionTemplates: async () => [],
      findWorkspace: async () => null,
      listCreditLogs: async () => [],
      listVoices: async () => [],
      listSoundEffects: async () => [],
      listBackgroundVideos: async () => [],
      synthesizeTts: async () => ({
        audioUrl: 'http://api.test/files/tts/abc.mp3',
        durationMs: 5000,
        voiceId: 'edge:ta-IN-ValluvarNeural',
      }),
      listBalanceLogs: async () => [],
      topUpBalance: async () => ({
        balance: 0,
        entry: { id: '', kind: 'topup', amountCents: 0, meta: null, createdAt: '' },
      }),
      readVideo: async () => (options.video === undefined ? row() : options.video),
      readVideoScenes: async () => [],
      readVideoVoicePlan: async () => null,
      readVideoCaptions: async () => null,
      readVideoNarrationKey: async () => null,
      readVideoWordTimings: async () => null,
      queueRender: async () => ({ kind: 'not_found' }),
      queueRetry: async () => ({ kind: 'not_found' }),
      queueCancel: async () => ({ kind: 'not_found' }),
      queueRedraw: async () => ({ kind: 'not_found' }),
      queueRevocal: async () => ({ kind: 'not_found' }),
      queueRecaption: async () => ({ kind: 'not_found' }),
      queueTimeline,
      ...testAuth(WORKSPACE_ID),
      createApiKey: async () => {
        throw new Error('api keys are not used in this suite');
      },
      listApiKeys: async () => [],
      revokeApiKey: async () => null,
      submitVideo: async () => {
        throw new Error('ai-videos-v3 is not used in this suite');
      },
      storeFile: async () => ({
        key: 'test-key',
        bytes: 0,
        mime: 'application/octet-stream',
      }),
      publicBaseUrl: BASE,
      listMembers: async () => [],
      checkSeatLimit: async () => ({ limit: 10, current: 1, exceeded: false }),
      findUserByEmail: async () => null,
      createUser: async () => ({
        id: 'test-user',
        email: 'test@test.com',
        name: 'Test',
      }),
      addMember: async () => ({
        id: 'test-user',
        workspaceId: WORKSPACE_ID,
        userId: 'test-user',
        email: 'test@test.com',
        name: 'Test',
        role: 'editor',
        joinedAt: NOW.toISOString(),
      }),
      updateMemberRole: async () => ({
        id: 'test-user',
        workspaceId: WORKSPACE_ID,
        userId: 'test-user',
        email: 'test@test.com',
        name: 'Test',
        role: 'editor',
        joinedAt: NOW.toISOString(),
      }),
      removeMember: async () => {},
    }),
  );
  return { client, queueTimeline };
}

function save(
  client: ReturnType<typeof appWith>['client'],
  payload: unknown,
): Promise<Response> {
  return client.request(`/v1/videos/${VIDEO_ID}/timeline`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

describe('GET /v1/videos/:id/timeline', () => {
  it('returns the stored OTIO timeline', async () => {
    const stored = timeline();
    const { client } = appWith({ video: row({ timeline: stored }) });
    const response = await client.request(`/v1/videos/${VIDEO_ID}/timeline`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(stored);
  });

  it('answers 404 when the video has no timeline', async () => {
    const { client } = appWith({ video: row({ timeline: null }) });
    const response = await client.request(`/v1/videos/${VIDEO_ID}/timeline`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      error: { code: 'not_found', message: 'timeline not available' },
    });
  });

  it('answers 404 for an unknown video and 400 for a non-UUID id', async () => {
    const { client } = appWith({ video: null });
    const missing = await client.request(`/v1/videos/${VIDEO_ID}/timeline`);
    expect(missing.status).toBe(404);
    const invalid = await client.request('/v1/videos/not-a-uuid/timeline');
    expect(invalid.status).toBe(400);
  });
});

describe('POST /v1/videos/:id/timeline', () => {
  it('stores the timeline and returns {ok:true}', async () => {
    const payload = timeline();
    const { client, queueTimeline } = appWith();
    const response = await save(client, { timeline: payload });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(queueTimeline).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      videoId: VIDEO_ID,
      timeline: payload,
    });
  });

  it('rejects an unwrapped timeline, an unknown key and missing body', async () => {
    const { client, queueTimeline } = appWith();
    expect((await save(client, timeline())).status).toBe(400);
    expect((await save(client, { timeline: timeline(), extra: 1 })).status).toBe(400);
    const empty = await client.request(`/v1/videos/${VIDEO_ID}/timeline`, {
      method: 'POST',
    });
    expect(empty.status).toBe(400);
    expect(queueTimeline).not.toHaveBeenCalled();
  });

  it('rejects a non-contiguous timeline', async () => {
    const bad = timeline();
    bad.tracks[0]!.children[1] = clip('0002', 2500, 4000);
    const { client, queueTimeline } = appWith();
    const response = await save(client, { timeline: bad });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: 'invalid_request' },
    });
    expect(queueTimeline).not.toHaveBeenCalled();
  });

  it('rejects media references outside the authenticated workspace', async () => {
    const foreign = timeline();
    foreign.tracks[0]!.children[0]!.media_reference.external_url =
      'ws/33333333-3333-4333-8333-333333333333/videos/x/frames/0001.png';
    const { client, queueTimeline } = appWith();
    const response = await save(client, { timeline: foreign });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: {
        code: 'invalid_request',
        field: 'timeline.tracks.0.children.0.media_reference.external_url',
      },
    });
    expect(queueTimeline).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown video and 409 for a non-completed video', async () => {
    const missing = appWith({
      queueTimeline: async () => ({ kind: 'not_found' }),
    });
    expect((await save(missing.client, { timeline: timeline() })).status).toBe(404);

    const conflict = appWith({
      queueTimeline: async () => ({ kind: 'conflict', status: 'rendering' }),
    });
    const response = await save(conflict.client, { timeline: timeline() });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { code: 'conflict', message: 'video is rendering' },
    });
  });
});
