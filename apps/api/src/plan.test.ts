import { describe, expect, it } from 'vitest';

import { apiErrorBodySchema, planVideoResponseSchema } from '@facelesspro/contracts';

import { createApp } from './app';
import { testAuth, testClient, NOW, WORKSPACE_ID } from './test-auth';


function appWith(probes: { db: () => Promise<void>; queue: () => Promise<void> }) {
  return testClient(createApp({
    probes,
    now: () => new Date('2026-10-27T09:00:00.000Z'),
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
    queueRender: async () => ({ kind: 'not_found' as const }),
    queueRetry: async () => ({ kind: 'not_found' as const }),
      queueCancel: async () => ({ kind: 'not_found' as const }),
    queueRedraw: async () => ({ kind: 'not_found' as const }),
    queueRevocal: async () => ({ kind: 'not_found' as const }),
    queueRecaption: async () => ({ kind: 'not_found' as const }),
      queueTimeline: async () => ({ kind: 'not_found' as const }),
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

    publicBaseUrl: 'http://api.test',
    listMembers: async () => [],
    checkSeatLimit: async () => ({ limit: 10, current: 1, exceeded: false }),
    findUserByEmail: async () => null,
    createUser: async () => ({ id: "test-user", email: "test@test.com", name: "Test" }),
    addMember: async () => ({ id: "test-user", workspaceId: WORKSPACE_ID, userId: "test-user", email: "test@test.com", name: "Test", role: "editor", joinedAt: NOW.toISOString() }),
    updateMemberRole: async () => ({ id: "test-user", workspaceId: WORKSPACE_ID, userId: "test-user", email: "test@test.com", name: "Test", role: "editor", joinedAt: NOW.toISOString() }),
    removeMember: async () => {},
  }));
}

const healthy = async () => {};
const app = appWith({ db: healthy, queue: healthy });

const baseScript = 'வணக்கம் நண்பர்களே. இன்று ஒரு சிறிய விஷயம் பேசுவோம்.';

async function errorBody(res: Response) {
  return apiErrorBodySchema.parse(await res.json());
}
describe('POST /v1/videos/plan', () => {
  it('requires an API key like every other /v1 route', async () => {
    const res = await app.raw('/v1/videos/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ script: baseScript }),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: { code: 'unauthorized', message: 'missing or invalid API key' },
    });
  });

  it('returns 200 with an estimate that parses through the response schema', async () => {
    const res = await app.request('/v1/videos/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ script: baseScript }),
    });
    expect(res.status).toBe(200);

    const body = planVideoResponseSchema.parse(await res.json());
    expect(body.adapter).toBe('heuristic');
    expect(body.sceneCount).toBe(body.scenes.length);
    expect(body.totalMs).toBe(body.scenes.at(-1)!.endMs);
    expect(body.scenes[0]!.startMs).toBe(0);
  });

  it('joins back to the script and never overlaps', async () => {
    const res = await app.request('/v1/videos/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ script: baseScript }),
    });
    const body = planVideoResponseSchema.parse(await res.json());

    expect(body.scenes.map((scene) => scene.text).join(' ')).toContain(
      baseScript.trim(),
    );
    for (let i = 1; i < body.scenes.length; i += 1) {
      expect(body.scenes[i]!.startMs).toBeGreaterThanOrEqual(
        body.scenes[i - 1]!.endMs,
      );
    }
  });

  it('reports mixed language for a Tamil/English script', async () => {
    const res = await app.request('/v1/videos/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ script: 'வணக்கம் நண்பர்களே. Hello friends.' }),
    });
    const body = planVideoResponseSchema.parse(await res.json());
    expect(body.language.run).toBe('mixed');
    expect(body.language.words.ta).toBeGreaterThan(0);
    expect(body.language.words.en).toBeGreaterThan(0);
  });

  it('does not call the health probes: a throwing db probe still returns 200', async () => {
    const exploding = appWith({
      db: async () => {
        throw new Error('db is down');
      },
      queue: healthy,
    });
    const res = await exploding.request('/v1/videos/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ script: baseScript }),
    });
    expect(res.status).toBe(200);
    expect(planVideoResponseSchema.parse(await res.json()).adapter).toBe(
      'heuristic',
    );
  });

  it('rejects invalid JSON with invalid_request', async () => {
    const res = await app.request('/v1/videos/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    });
    expect(res.status).toBe(400);
    const body = await errorBody(res);
    expect(body.error.code).toBe('invalid_request');
  });

  it('rejects a blank script with field script', async () => {
    const res = await app.request('/v1/videos/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ script: '   ' }),
    });
    expect(res.status).toBe(400);
    const body = await errorBody(res);
    expect(body.error.code).toBe('invalid_request');
    expect(body.error.field).toBe('script');
  });

  it('rejects punctuation-only input with field script', async () => {
    const res = await app.request('/v1/videos/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ script: '...!!!' }),
    });
    expect(res.status).toBe(400);
    const body = await errorBody(res);
    expect(body.error.code).toBe('invalid_request');
    expect(body.error.field).toBe('script');
  });

  it('rejects a script over the portrait ceiling with field script', async () => {
    const res = await app.request('/v1/videos/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ size: 'portrait', script: 'x'.repeat(4001) }),
    });
    expect(res.status).toBe(400);
    const body = await errorBody(res);
    expect(body.error.code).toBe('invalid_request');
    expect(body.error.field).toBe('script');
  });

  it('rejects an unknown key instead of dropping it', async () => {
    const res = await app.request('/v1/videos/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ script: baseScript, voiceId: 'pallavi' }),
    });
    expect(res.status).toBe(400);
    const body = await errorBody(res);
    expect(body.error.code).toBe('invalid_request');
  });

  it('requires a script', async () => {
    const res = await app.request('/v1/videos/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    const body = await errorBody(res);
    expect(body.error.code).toBe('invalid_request');
    expect(body.error.field).toBe('script');
  });
});
