/**
 * Extract a consistent character bible from a reference image using free Vision APIs
 * (Gemini Flash -> Cloudflare LLaVA), with graceful fallback when no keys are set.
 */

import { postJson } from '../planner/http';

const CHARACTER_PROMPT =
  'Describe ONLY the main character in this image as a concise, comma-separated English image-prompt clause (under 220 characters). Include: age/gender or species, hair style and colour, facial features, exact outfit and colours, key accessories, and art style. Output ONLY the clause, no full sentences, no quotes.';

const DEFAULT_GEMINI_MODEL = 'gemini-2.0-flash';
const DEFAULT_CLOUDFLARE_MODEL = '@cf/llava-hf/llava-1.5-7b-hf';
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_CHARACTER_CLAUSE_CHARS = 260;

export interface CharacterVisionOptions {
  readonly env?: Record<string, string | undefined>;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly logger?: (message: string) => void;
}

export type DescribeCharacterImage = (
  bytes: Uint8Array,
) => Promise<string | null>;

/** Detect image MIME from magic bytes; returns null if not JPEG/PNG/WebP. */
export function detectImageMime(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 12 &&
    Buffer.from(bytes.subarray(0, 4)).toString('ascii') === 'RIFF' &&
    Buffer.from(bytes.subarray(8, 12)).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function cleanClause(raw: string): string | null {
  const cleaned = raw
    .replace(/^["'`]+|["'`]+$/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (cleaned.length === 0) return null;
  if (cleaned.length <= MAX_CHARACTER_CLAUSE_CHARS) return cleaned;
  // Trim by whole word so we never split a multi-codepoint cluster.
  const words = cleaned.split(' ');
  let out = '';
  for (const word of words) {
    const next = out ? `${out} ${word}` : word;
    if (next.length > MAX_CHARACTER_CLAUSE_CHARS) break;
    out = next;
  }
  return out || cleaned.slice(0, MAX_CHARACTER_CLAUSE_CHARS);
}

async function describeWithGemini(
  bytes: Uint8Array,
  mimeType: string,
  apiKey: string,
  model: string,
  timeoutMs: number,
  fetchImpl: typeof fetch | undefined,
): Promise<string | null> {
  const payload = await postJson({
    url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    headers: { 'x-goog-api-key': apiKey },
    body: {
      contents: [
        {
          role: 'user',
          parts: [
            { text: CHARACTER_PROMPT },
            { inline_data: { mime_type: mimeType, data: Buffer.from(bytes).toString('base64') } },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 256,
      },
    },
    adapter: 'gemini',
    timeoutMs,
    fetchImpl,
  });

  if (typeof payload !== 'object' || payload === null) return null;
  const candidates = (payload as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates)) return null;
  const parts = (candidates[0] as { content?: { parts?: Array<{ text?: unknown }> } } | undefined)
    ?.content?.parts;
  const text = Array.isArray(parts)
    ? parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('')
    : '';
  return cleanClause(text);
}

async function describeWithCloudflare(
  bytes: Uint8Array,
  accountId: string,
  apiToken: string,
  model: string,
  timeoutMs: number,
  fetchImpl: typeof fetch | undefined,
): Promise<string | null> {
  const payload = await postJson({
    url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`,
    headers: { Authorization: `Bearer ${apiToken}` },
    body: {
      image: Array.from(bytes),
      prompt: CHARACTER_PROMPT,
      max_tokens: 256,
    },
    adapter: 'cloudflare',
    timeoutMs,
    fetchImpl,
  });

  const text = (payload as { result?: { description?: unknown; response?: unknown } } | null)?.result;
  const raw = typeof text?.description === 'string'
    ? text.description
    : typeof text?.response === 'string'
      ? text.response
      : '';
  return cleanClause(raw);
}

/**
 * Create a character-image describer from environment credentials.
 * Tries Gemini Vision first, then Cloudflare Vision; returns `null` when
 * neither is configured or both fail (caller falls back to user description).
 */
export function createCharacterDescriberFromEnv(
  options: CharacterVisionOptions = {},
): DescribeCharacterImage {
  const env = options.env ?? process.env;
  const logger = options.logger ?? ((msg: string) => console.warn(msg));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const geminiKey = env.GEMINI_API_KEY?.trim();
  const geminiModel = env.GEMINI_VISION_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const cfAccount = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const cfToken = env.CLOUDFLARE_API_TOKEN?.trim();
  const cfModel = env.CLOUDFLARE_VISION_MODEL?.trim() || DEFAULT_CLOUDFLARE_MODEL;

  return async (bytes: Uint8Array): Promise<string | null> => {
    const mime = detectImageMime(bytes);
    if (!mime) {
      logger('character reference image is not a valid PNG, JPEG, or WebP');
      return null;
    }

    if (geminiKey) {
      try {
        const result = await describeWithGemini(
          bytes,
          mime,
          geminiKey,
          geminiModel,
          timeoutMs,
          options.fetchImpl,
        );
        if (result) return result;
      } catch (error) {
        logger(
          `character vision (gemini) failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    if (cfAccount && cfToken) {
      try {
        const result = await describeWithCloudflare(
          bytes,
          cfAccount,
          cfToken,
          cfModel,
          timeoutMs,
          options.fetchImpl,
        );
        if (result) return result;
      } catch (error) {
        logger(
          `character vision (cloudflare) failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    return null;
  };
}
