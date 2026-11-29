import { describe, expect, it, vi } from 'vitest';

import {
  createCharacterDescriberFromEnv,
  detectImageMime,
} from './character-vision';

const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

describe('detectImageMime', () => {
  it('identifies PNG, JPEG and rejects non-images', () => {
    expect(detectImageMime(PNG_BYTES)).toBe('image/png');
    expect(detectImageMime(JPEG_BYTES)).toBe('image/jpeg');
    expect(detectImageMime(new TextEncoder().encode('hello world'))).toBeNull();
  });
});

describe('createCharacterDescriberFromEnv', () => {
  it('extracts a clean character clause from Gemini Vision when configured', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { text: '"young South Indian man, short curly black hair, yellow hoodie, round glasses, flat vector art"' },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const describe = createCharacterDescriberFromEnv({
      env: { GEMINI_API_KEY: 'gk_test' },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const clause = await describe(PNG_BYTES);
    expect(clause).toBe(
      'young South Indian man, short curly black hair, yellow hoodie, round glasses, flat vector art',
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('degrades to Cloudflare Vision when Gemini fails', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response('rate limit', { status: 429 });
      }
      return new Response(
        JSON.stringify({ result: { description: 'girl in blue saree, braided hair, anime style' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const logger = vi.fn();
    const describe = createCharacterDescriberFromEnv({
      env: {
        GEMINI_API_KEY: 'gk_test',
        CLOUDFLARE_ACCOUNT_ID: 'acc',
        CLOUDFLARE_API_TOKEN: 'tok',
      },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      logger,
    });

    const clause = await describe(JPEG_BYTES);
    expect(clause).toBe('girl in blue saree, braided hair, anime style');
    expect(logger).toHaveBeenCalledWith(expect.stringContaining('gemini'));
  });

  it('returns null gracefully when no keys are configured', async () => {
    const describe = createCharacterDescriberFromEnv({ env: {} });
    await expect(describe(PNG_BYTES)).resolves.toBeNull();
  });
});
