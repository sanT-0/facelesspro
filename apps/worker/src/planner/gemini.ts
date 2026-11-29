/**
 * Gemini planner — Google Generative Language API (`gemini-2.0-flash`, docs/06 §1.1 rank 3).
 *
 * `POST /v1beta/models/{model}:generateContent` with `responseMimeType: 'application/json'`.
 * The key goes in `x-goog-api-key` rather than a query string so it cannot leak into logs.
 */

import type { PlannerAdapter, ScenePlan } from '@facelesspro/contracts';

import type { PlanRequest, PlannerPort } from '../ports/planner';
import { UpstreamError, postJson } from './http';
import { planWithRepair } from './repair';

const ADAPTER: PlannerAdapter = 'gemini';
export const DEFAULT_GEMINI_PLANNER_MODEL = 'gemini-2.0-flash';
const DEFAULT_TIMEOUT_MS = 45_000;

export interface GeminiPlannerOptions {
  apiKey: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export function geminiPlannerOptionsFromEnv(
  env: Record<string, string | undefined> = process.env,
): GeminiPlannerOptions {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('gemini planner is not configured: missing GEMINI_API_KEY');
  }

  return {
    apiKey,
    model: env.GEMINI_PLANNER_MODEL?.trim() || DEFAULT_GEMINI_PLANNER_MODEL,
    timeoutMs: Number(env.GEMINI_PLANNER_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS,
  };
}

export function createGeminiPlanner(
  options: GeminiPlannerOptions = geminiPlannerOptionsFromEnv(),
): PlannerPort {
  const model = options.model ?? DEFAULT_GEMINI_PLANNER_MODEL;

  return {
    name: ADAPTER,
    plan: async (request: PlanRequest): Promise<ScenePlan> => {
      return planWithRepair(request, ADAPTER, async (prompt) => {
        const payload = await postJson({
          url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          headers: { 'x-goog-api-key': options.apiKey },
          body: {
            systemInstruction: {
              parts: [{ text: 'You plan scenes. Answer with JSON only.' }],
            },
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.3,
              maxOutputTokens: 8192,
              responseMimeType: 'application/json',
            },
          },
          adapter: ADAPTER,
          timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          fetchImpl: options.fetchImpl,
        });

        const text = extractText(payload);
        if (text === null || text.trim().length === 0) {
          throw new UpstreamError(ADAPTER, 'response contained no text', { retryable: false });
        }
        return text;
      });
    },
  };
}

function extractText(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const candidates = (payload as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates)) return null;

  const texts: string[] = [];
  for (const candidate of candidates) {
    if (typeof candidate !== 'object' || candidate === null) continue;
    const parts = (candidate as { content?: { parts?: unknown } }).content?.parts;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      if (typeof part !== 'object' || part === null) continue;
      const text = (part as { text?: unknown }).text;
      if (typeof text === 'string') texts.push(text);
    }
  }
  return texts.length > 0 ? texts.join('') : null;
}
