import { describe, expect, it, vi } from 'vitest';

import { createApp } from './app';
import { createScriptGeneratorFromEnv } from './scripts';
import { testAuth, TEST_TOKEN, WORKSPACE_ID } from './test-auth';

function testApp(overrides: Record<string, unknown> = {}) {
  return createApp({
    ...testAuth(WORKSPACE_ID),
    storageRoot: '.data',
    publicBaseUrl: 'http://localhost:3003',
    probes: { db: async () => {}, queue: async () => {} },
    submitArtStyle: vi.fn() as never,
    submitVideo: vi.fn() as never,
    listArtStyles: vi.fn(async () => []),
    readArtStyle: vi.fn(async () => null),
    listCaptionTemplates: vi.fn(async () => []),
    readVideo: vi.fn(async () => null),
    readVideoScenes: vi.fn(async () => []),
    readVideoVoicePlan: vi.fn(async () => null),
    readVideoCaptions: vi.fn(async () => null),
    readVideoNarrationKey: vi.fn(async () => null),
    readVideoWordTimings: vi.fn(async () => null),
    queueRender: vi.fn() as never,
    queueRetry: vi.fn() as never,
    queueCancel: vi.fn() as never,
    queueRedraw: vi.fn() as never,
    queueRevocal: vi.fn() as never,
    queueRecaption: vi.fn() as never,
      queueTimeline: vi.fn() as never,
    createApiKey: vi.fn() as never,
    listApiKeys: vi.fn(async () => []),
    revokeApiKey: vi.fn(async () => null),
    findWorkspace: vi.fn(async () => null),
    listCreditLogs: vi.fn(async () => []),
    listBalanceLogs: vi.fn(async () => []),
    topUpBalance: vi.fn() as never,
    listMembers: vi.fn(async () => []),
    checkSeatLimit: vi.fn(async () => ({ limit: 10, current: 1, exceeded: false })),
    findUserByEmail: vi.fn(async () => null),
    createUser: vi.fn() as never,
    addMember: vi.fn() as never,
    updateMemberRole: vi.fn() as never,
    removeMember: vi.fn(async () => undefined),
    storeFile: vi.fn() as never,
    listVoices: vi.fn(async () => []),
    listSoundEffects: vi.fn(async () => []),
    listBackgroundVideos: vi.fn(async () => []),
    synthesizeTts: vi.fn() as never,
    ...overrides,
  });
}

describe('POST /v1/scripts/generate', () => {
  it('requires authentication', async () => {
    const app = testApp();
    const res = await app.request('/v1/scripts/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: 'Chennai street food' }),
    });
    expect(res.status).toBe(401);
  });

  it('rejects invalid request body with 400 and field name', async () => {
    const app = testApp();
    const res = await app.request('/v1/scripts/generate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
      body: JSON.stringify({ topic: 'hi' }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; field?: string } };
    expect(body.error.code).toBe('invalid_request');
    expect(body.error.field).toBe('topic');
  });

  it('returns the generated script when generateScript succeeds', async () => {
    const generateScript = vi.fn(async () => ({
      title: 'The Midnight Tea Stall',
      script: '# The Midnight Tea Stall\n\n**Visual:** street stall\n**Voiceover:**\n"வணக்கம்!"',
      adapter: 'gemini' as const,
      degradedFrom: [],
      estimatedSeconds: 90,
    }));
    const app = testApp({ generateScript });
    const res = await app.request('/v1/scripts/generate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
      body: JSON.stringify({
        topic: 'The Midnight Tea Stall in Madurai',
        language: 'tanglish',
        targetSeconds: 90,
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { title: string; adapter: string };
    expect(body.title).toBe('The Midnight Tea Stall');
    expect(body.adapter).toBe('gemini');
    expect(generateScript).toHaveBeenCalledTimes(1);
  });
});

describe('createScriptGeneratorFromEnv', () => {
  it('uses Gemini when GEMINI_API_KEY is configured', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      title: 'Madurai Mystery',
                      script: '# Madurai Mystery\n\n**Voiceover:**\n"இன்னைக்கு ஒரு secret story."',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const generate = createScriptGeneratorFromEnv({
      env: { GEMINI_API_KEY: 'gk_test' },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const result = await generate({
      topic: 'Madurai Mystery',
      language: 'tanglish',
      tone: 'thriller',
      targetSeconds: 60,
      includeVisuals: true,
    });

    expect(result.adapter).toBe('gemini');
    expect(result.degradedFrom).toEqual([]);
    expect(result.title).toBe('Madurai Mystery');
  });

  it('falls back to deterministic template when no keys are configured', async () => {
    const generate = createScriptGeneratorFromEnv({ env: {} });
    const result = await generate({
      topic: 'A brave fisherman in Rameswaram',
      language: 'tamil',
      tone: 'storytelling',
      targetSeconds: 90,
      characterHint: 'elderly fisherman in white veshti',
      includeVisuals: true,
    });

    expect(result.adapter).toBe('template');
    expect(result.script).toContain('elderly fisherman in white veshti');
    expect(result.script).toContain('**Voiceover:**');
  });
});
