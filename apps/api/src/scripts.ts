/**
 * `POST /v1/scripts/generate` — generate a YouTube story script from a topic
 * using free LLM APIs (Gemini -> Groq -> Cloudflare -> Ollama -> template).
 */

import { Hono } from 'hono';

import {
  apiError,
  generateScriptRequestSchema,
  generateScriptResponseSchema,
} from '@facelesspro/contracts';
import type {
  GenerateScriptRequestParsed,
  GenerateScriptResponse,
  ScriptGenerationAdapter,
} from '@facelesspro/contracts';

import { withWorkspace } from './auth';
import type { AuthDeps } from './auth';

export type GenerateScriptFn = (
  input: GenerateScriptRequestParsed,
) => Promise<GenerateScriptResponse>;

export interface ScriptRouteDeps extends AuthDeps {
  readonly generateScript?: GenerateScriptFn;
}

const DEFAULT_TIMEOUT_MS = 30_000;

function buildStoryPrompt(input: GenerateScriptRequestParsed): string {
  const targetWords = Math.max(40, Math.round((input.targetSeconds / 60) * 140));
  const langInstruction =
    input.language === 'tamil'
      ? 'Write the narration strictly in natural spoken Tamil script (தமிழ்).'
      : input.language === 'english'
        ? 'Write the narration in clear, engaging conversational English.'
        : 'Write the narration in natural Tamil + English code-mixed Tanglish (Tamil script for Tamil phrases and Latin script for everyday English loanwords, the way Tamil YouTubers speak).';
  const characterLine = input.characterHint
    ? `Main character to feature consistently in every visual: ${input.characterHint}.`
    : '';
  const formatLine = input.includeVisuals
    ? `Format the script using production sections:\n# <TITLE>\n\n### [0:00-0:20] <SECTION>\n**Visual:** <English visual direction for image generation>\n**Voiceover:**\n"<spoken narration>"`
    : 'Return plain narration paragraphs ready for voiceover.';

  return `You are an expert YouTube story scriptwriter.
Write a ${input.tone} story script about: "${input.topic}".
Target length: approximately ${targetWords} spoken words (~${input.targetSeconds} seconds).
${langInstruction}
${characterLine}
${formatLine}

Return ONLY valid JSON with no markdown fences:
{"title":"Short YouTube title","script":"Full script text"}`;
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function parseLlmScriptJson(raw: string, fallbackSeconds: number): { title: string; script: string } | null {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1)) as { title?: unknown; script?: unknown };
    if (typeof parsed.title === 'string' && typeof parsed.script === 'string') {
      const title = parsed.title.trim();
      const script = parsed.script.trim();
      if (title.length > 0 && script.length > 0) {
        return { title, script };
      }
    }
  } catch {
    return null;
  }
  void fallbackSeconds;
  return null;
}

function templateFallback(input: GenerateScriptRequestParsed): { title: string; script: string } {
  const title = input.topic.slice(0, 80);
  const char = input.characterHint ? `${input.characterHint}, ` : '';
  const targetMinutes = Math.max(1, Math.ceil(input.targetSeconds / 60));

  const intro =
    input.language === 'tamil'
      ? `இன்று நாம் பார்க்கப் போவது ${input.topic} பற்றிய ஒரு சுவாரசியமான கதை.`
      : input.language === 'english'
        ? `Today we are diving into an unforgettable story about ${input.topic}.`
        : `இன்னைக்கு நாம பார்க்கப் போறது ${input.topic} பத்தின ஒரு interesting story.`;
  const middle =
    input.language === 'tamil'
      ? 'முதலில் எல்லாம் சாதாரணமாகத் தெரிந்தாலும், அடுத்த நிமிடத்தில் நடக்கப் போகும் திருப்பம் அனைத்தையும் மாற்றியது.'
      : input.language === 'english'
        ? 'At first everything seemed ordinary, until one unexpected turn changed everything forever.'
        : 'First-ல எல்லாம் normal-ஆ இருந்தாலும், அடுத்த second நடந்த twist எல்லாத்தையும் மாத்திடுச்சு.';
  const outro =
    input.language === 'tamil'
      ? 'இந்தக் கதை உங்களுக்குப் பிடித்திருந்தால், தொடர்ந்து இணைந்திருங்கள்.'
      : input.language === 'english'
        ? 'Stay tuned for the next chapter of this story.'
        : 'இந்த story உங்களுக்கு புடிச்சிருந்தா, channel-ஐ subscribe பண்ணுங்க.';

  if (!input.includeVisuals) {
    return { title, script: `${intro} ${middle} ${outro}` };
  }

  // Generate sections based on target duration
  const sections: string[] = [];
  const sectionDuration = Math.max(30, Math.floor(input.targetSeconds / 4)); // ~4 sections
  let currentTime = 0;

  // Opening hook
  sections.push(`# ${title}`, '');
  sections.push(`### [${formatTime(currentTime)}-${formatTime(currentTime + sectionDuration)}] OPENING HOOK`);
  sections.push(`**Visual:** ${char}dramatic wide shot introducing ${input.topic}, cinematic lighting`);
  sections.push('**Voiceover:**');
  sections.push(`"${intro}"`);
  sections.push('');
  currentTime += sectionDuration;

  // Build middle sections based on target duration
  const middleSections = Math.max(2, Math.floor(targetMinutes * 2)); // ~2 sections per minute
  for (let i = 1; i <= middleSections; i++) {
    const sectionEnd = Math.min(input.targetSeconds - 30, currentTime + sectionDuration);
    if (currentTime >= sectionEnd) break;

    const sectionTitles = [
      'THE JOURNEY BEGINS',
      'CHALLENGES & STRUGGLES',
      'THE TURNING POINT',
      'DEEPER DISCOVERY',
      'CLIMAX APPROACHES',
      'RESOLUTION',
    ];

    sections.push(`### [${formatTime(currentTime)}-${formatTime(sectionEnd)}] ${sectionTitles[i - 1] || `PART ${i}`}`);
    sections.push(`**Visual:** ${char}cinematic scene showing progression of ${input.topic}, detailed environment`);
    sections.push('**Voiceover:**');
    sections.push(`"${middle}"`);
    sections.push('');
    currentTime = sectionEnd;
  }

  // Outro
  sections.push(`### [${formatTime(currentTime)}-${formatTime(input.targetSeconds)}] CONCLUSION`);
  sections.push(`**Visual:** ${char}uplifting wide shot at golden hour, warm light`);
  sections.push('**Voiceover:**');
  sections.push(`"${outro}"`);

  return { title, script: sections.join('\n') };
}

function formatTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export interface ScriptGeneratorOptions {
  readonly env?: Record<string, string | undefined>;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

export function createScriptGeneratorFromEnv(
  options: ScriptGeneratorOptions = {},
): GenerateScriptFn {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return async (input) => {
    const prompt = buildStoryPrompt(input);
    const degradedFrom: ScriptGenerationAdapter[] = [];

    // 1. Gemini (free tier)
    const geminiKey = env.GEMINI_API_KEY?.trim();
    if (geminiKey) {
      try {
        const model = env.GEMINI_PLANNER_MODEL?.trim() || 'gemini-2.0-flash';
        const payload = (await postJson(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          { 'x-goog-api-key': geminiKey },
          {
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.7,
              maxOutputTokens: 4096,
              responseMimeType: 'application/json',
            },
          },
          fetchImpl,
          timeoutMs,
        )) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
        const raw = payload?.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
        const parsed = parseLlmScriptJson(raw, input.targetSeconds);
        if (parsed) {
          return generateScriptResponseSchema.parse({
            ...parsed,
            adapter: 'gemini',
            degradedFrom,
            estimatedSeconds: input.targetSeconds,
          });
        }
        degradedFrom.push('gemini');
      } catch {
        degradedFrom.push('gemini');
      }
    }

    // 2. Groq (free tier)
    const groqKey = env.GROQ_API_KEY?.trim();
    if (groqKey) {
      try {
        const model = env.GROQ_PLANNER_MODEL?.trim() || 'llama-3.1-8b-instant';
        const baseUrl = (env.GROQ_PLANNER_BASE_URL?.trim() || 'https://api.groq.com/openai/v1').replace(/\/+$/u, '');
        const payload = (await postJson(
          `${baseUrl}/chat/completions`,
          { Authorization: `Bearer ${groqKey}` },
          {
            model,
            messages: [
              { role: 'system', content: 'You are a YouTube story scriptwriter. Respond with JSON only.' },
              { role: 'user', content: prompt },
            ],
            temperature: 0.7,
            max_tokens: 4096,
            response_format: { type: 'json_object' },
          },
          fetchImpl,
          timeoutMs,
        )) as { choices?: Array<{ message?: { content?: string } }> };
        const raw = payload?.choices?.[0]?.message?.content ?? '';
        const parsed = parseLlmScriptJson(raw, input.targetSeconds);
        if (parsed) {
          return generateScriptResponseSchema.parse({
            ...parsed,
            adapter: 'groq',
            degradedFrom,
            estimatedSeconds: input.targetSeconds,
          });
        }
        degradedFrom.push('groq');
      } catch {
        degradedFrom.push('groq');
      }
    }

    // 3. Cloudflare Workers AI (free daily neurons)
    const cfAccount = env.CLOUDFLARE_ACCOUNT_ID?.trim();
    const cfToken = env.CLOUDFLARE_API_TOKEN?.trim();
    if (cfAccount && cfToken) {
      try {
        const model = env.CLOUDFLARE_PLANNER_MODEL?.trim() || '@cf/meta/llama-3.1-8b-instruct';
        const payload = (await postJson(
          `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfAccount)}/ai/run/${model}`,
          { Authorization: `Bearer ${cfToken}` },
          {
            messages: [
              { role: 'system', content: 'You are a YouTube story scriptwriter. Respond with JSON only.' },
              { role: 'user', content: prompt },
            ],
            temperature: 0.7,
            max_tokens: 4096,
          },
          fetchImpl,
          timeoutMs,
        )) as { result?: { response?: string } };
        const raw = payload?.result?.response ?? '';
        const parsed = parseLlmScriptJson(raw, input.targetSeconds);
        if (parsed) {
          return generateScriptResponseSchema.parse({
            ...parsed,
            adapter: 'cloudflare',
            degradedFrom,
            estimatedSeconds: input.targetSeconds,
          });
        }
        degradedFrom.push('cloudflare');
      } catch {
        degradedFrom.push('cloudflare');
      }
    }

    // 4. Deterministic template fallback (zero-key guaranteed)
    const fallback = templateFallback(input);
    return generateScriptResponseSchema.parse({
      ...fallback,
      adapter: 'template',
      degradedFrom,
      estimatedSeconds: input.targetSeconds,
    });
  };
}

export function createScriptRoutes(deps: ScriptRouteDeps): Hono {
  const router = new Hono();
  const generate = deps.generateScript ?? createScriptGeneratorFromEnv();

  router.use('*', withWorkspace(deps));

  router.post('/generate', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json(apiError('invalid_request', 'request body must be JSON'), 400);
    }

    const parsed = generateScriptRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue?.path.map(String).join('.') || undefined;
      return c.json(
        apiError('invalid_request', issue?.message ?? 'invalid script generation request', field),
        400,
      );
    }

    const result = await generate(parsed.data);
    return c.json(result, 200);
  });

  return router;
}
