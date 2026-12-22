/**
 * API client for the FacelessPro web app.
 *
 * All calls go to `/v1/*` on the same origin (the dev server proxies to the
 * API server). Auth uses `Authorization: Bearer vp_<key>` stored in
 * `localStorage`.
 */

import type { OtioTimeline } from '@facelesspro/contracts';

export type { OtioTimeline } from '@facelesspro/contracts';

const API_BASE = '/v1';

let token: string | null = null;

export function setAuthToken(value: string | null): void {
  token = value;
  if (value) {
    try {
      localStorage.setItem('facelesspro_token', value);
    } catch {
      // localStorage unavailable; ignore.
    }
  } else {
    try {
      localStorage.removeItem('facelesspro_token');
    } catch {
      // ignore.
    }
  }
}

export function clearAuthToken(): void {
  token = null;
  try {
    localStorage.removeItem('facelesspro_token');
  } catch {
    // localStorage unavailable; ignore.
  }
}

export function getAuthToken(): string | null {
  if (token !== null) return token;
  try {
    token = localStorage.getItem('facelesspro_token');
  } catch {
    // ignore.
  }
  return token;
}

export async function apiRequest(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (init.body && !(init.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }
  const t = getAuthToken();
  if (t) headers.Authorization = `Bearer ${t}`;

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { ...headers, ...init.headers },
  });
  return res;
}

export async function apiJson<T = unknown>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await apiRequest(path, init);
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const err = new Error(
      `API ${res.status}: ${errText || res.statusText}`,
    ) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  const text = await res.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

export interface Video {
  id: string;
  kind: string;
  status: string;
  step: string | null;
  render: boolean;
  videoUrl: string | null;
  thumbnailUrl: string | null;
  durationMs: number | null;
  error: { code: string; message: string } | null;
  editorUrl: string;
  createdAt: string;
  updatedAt: string;
  scenes?: Array<{
    id: string;
    idx: number;
    text: string;
    imageUrl?: string;
    motion?: Record<string, unknown>;
    startMs: number;
    endMs: number;
  }>;
  /** Present once `create-vocal` has committed; which runs went Tamil vs English. */
  voicePlan?: {
    script: string;
    spokenText: string;
    runs: Array<{
      text: string;
      lang: 'ta' | 'en';
      voice: string;
      script: 'tamil' | 'latin' | 'tanglish';
    }>;
    overrides: Array<{ start: number; end: number; lang: 'ta' | 'en' }>;
    pair: string | null;
  };
  /** Public narration master, present once `create-vocal` has committed. */
  narrationUrl?: string;
}

export async function getVideo(id: string): Promise<Video> {
  return apiJson<Video>(`/videos/${encodeURIComponent(id)}`);
}

/** What `create-scenes` committed, including which planner adapter produced it. */
export interface PlannedScene {
  text: string;
  imagePrompt: string;
  motion: 'kenburns-in' | 'kenburns-out' | 'pan-left' | 'pan-right' | 'none';
  emphasis: string[];
  startMs: number;
  endMs: number;
}

export interface ScenePlan {
  scenes: PlannedScene[];
  adapter: 'cloudflare' | 'groq' | 'gemini' | 'ollama' | 'heuristic';
  degradedFrom: Array<'cloudflare' | 'groq' | 'gemini' | 'ollama' | 'heuristic'>;
  totalMs: number;
}

export interface VideoPlan {
  plan: ScenePlan;
  /** The same routing `GET /v1/videos/:id` returns, or null before narration. */
  voicePlan: NonNullable<Video['voicePlan']> | null;
}

export async function getVideoPlan(id: string): Promise<VideoPlan> {
  return apiJson<VideoPlan>(`/videos/${encodeURIComponent(id)}/plan`);
}
/** The editor's OTIO timeline, once `create-captions` has committed it. */
export async function getVideoTimeline(id: string): Promise<OtioTimeline> {
  return apiJson<OtioTimeline>(`/videos/${encodeURIComponent(id)}/timeline`);
}

/** Save editor changes. The API validates the OTIO shape and workspace keys. */
export async function saveVideoTimeline(
  id: string,
  timeline: OtioTimeline,
): Promise<void> {
  await apiJson<{ ok: true }>(`/videos/${encodeURIComponent(id)}/timeline`, {
    method: 'POST',
    body: JSON.stringify({ timeline }),
  });
}

export async function listArtStyles(): Promise<ArtStyle[]> {
  return apiJson<{ styles: ArtStyle[] }>('/art-styles').then((r) => r.styles);
}

export async function createVideoV3(body: {
  artStyleId: string;
  script?: string;
  voiceoverUrl?: string;
  size?: 'landscape' | 'portrait';
  speed?: 'slow' | 'standard';
  voiceId?: string;
  voiceStyle?: {
    stability: number;
    similarityBoost: number;
    style: number;
    speed: number;
  };
  captions?: boolean;
  captionTemplateId?: number;
  captionSpec?: CaptionSpec;
  render?: { resolution: number; frameRate: number; format: string };
  music?: { key: string; gainDb?: number; ducking?: boolean };
  characterReference?: { imageKey?: string; description?: string };
  webhookUrl?: string;
}): Promise<{
  id: string;
  status: string;
  render: boolean;
  createdAt: string;
  editorUrl: string;
}> {
  return apiJson(`/ai-videos-v3`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function renderVideo(
  id: string,
  body: {
    resolution?: number;
    frameRate?: number;
    format?: string;
    webhookUrl?: string;
  },
): Promise<Video> {
  return apiJson<Video>(`/videos/${encodeURIComponent(id)}/render`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function retryVideo(id: string): Promise<Video> {
  return apiJson<Video>(`/videos/${encodeURIComponent(id)}/retry`, {
    method: 'POST',
  });
}

export async function cancelVideo(id: string): Promise<Video> {
  return apiJson<Video>(`/videos/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
  });
}

/**
 * Regenerate one scene of a completed video.
 *
 * `prompt` is a nudge appended to the stored scene prompt, never a replacement:
 * the planner's composition and the style clause still apply. The API answers
 * `202` with the video already moved to `processing`/`create-images`; the
 * worker redraws that one scene and queues `render` itself.
 */
export async function redrawScene(
  id: string,
  sceneIdx: number,
  body: { prompt?: string } = {},
): Promise<Video> {
  return apiJson<Video>(
    `/videos/${encodeURIComponent(id)}/scenes/${sceneIdx}/redraw`,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

/**
 * Replace the text of some scenes and re-narrate.
 *
 * Only changed scenes are sent: untouched text is a media-cache hit, so it
 * costs nothing. The API re-stitches the whole master and re-renders because a
 * changed scene's duration shifts every later scene.
 */
export async function revocalNarration(
  id: string,
  scenes: readonly { idx: number; text: string }[],
): Promise<Video> {
  return apiJson<Video>(`/videos/${encodeURIComponent(id)}/narration`, {
    method: 'POST',
    body: JSON.stringify({ scenes }),
  });
}

export interface Workspace {
  id: string;
  name: string;
  plan: {
    id: string;
    minutesPerMonth: number | null;
    creditsPerMonth: number | null;
    maxVideoMinutes: number;
    maxResolution: number;
    seats: number;
  };
  credits: number | null;
  owner: { id: string; email: string; name: string };
}

export async function getWorkspace(): Promise<Workspace> {
  return apiJson<Workspace>('/workspace');
}

export interface CreditLog {
  id: string;
  videoId: string | null;
  action: string;
  units: number;
  unitCost: number;
  delta: number;
  createdAt: string;
}

export async function getCreditLogs(): Promise<CreditLog[]> {
  return apiJson<{ logs: CreditLog[] }>('/credit-logs').then((r) => r.logs);
}

export interface BalanceLog {
  id: string;
  kind: string;
  amountCents: number;
  meta: Record<string, unknown> | null;
  createdAt: string;
}

export async function getBalanceLogs(): Promise<BalanceLog[]> {
  return apiJson<{ logs: BalanceLog[] }>('/balance-logs').then((r) => r.logs);
}

export interface ArtStyle {
  id: string;
  name: string;
  published: boolean;
  formats: string[];
  previewUrl: string;
  portraitPreviewUrl: string | null;
  sampleVideoUrls: string[];
  status: string;
  createdAt: string;
}

export async function getArtStyles(): Promise<ArtStyle[]> {
  return apiJson<{ styles: ArtStyle[] }>('/art-styles').then((r) => r.styles);
}

export interface Voice {
  id: string;
  name: string;
  description?: string;
  gender?: string;
  accent?: string;
  age?: string;
  useCase?: string;
  previewUrl?: string;
  languages: string[];
  mixesEnglish: boolean;
  engine: string;
  sampleRate?: number;
  wordTimings: boolean;
}

export async function getVoices(): Promise<Voice[]> {
  return apiJson<{ voices: Voice[] }>('/voices').then((r) => r.voices);
}

export interface SoundEffect {
  id: string;
  name: string;
  url: string;
  durationMs?: number;
  tags?: string[];
}

export async function getSoundEffects(): Promise<SoundEffect[]> {
  return apiJson<{ soundEffects: SoundEffect[] }>(
    '/sound-effects',
  ).then((r) => r.soundEffects);
}

export interface BackgroundVideo {
  id: string;
  name: string;
  url: string;
  durationMs?: number;
  thumbnailUrl?: string;
  tags?: string[];
}

export async function getBackgroundVideos(): Promise<BackgroundVideo[]> {
  return apiJson<{ backgroundVideos: BackgroundVideo[] }>(
    '/background-videos',
  ).then((r) => r.backgroundVideos);
}

export interface TTSRequest {
  text: string;
  voiceId?: string;
  voiceStyle?: Record<string, unknown>;
}

export interface TTSResponse {
  audioUrl: string;
  durationMs: number;
  voiceId: string;
}

export async function synthesizeTTS(body: TTSRequest): Promise<TTSResponse> {
  return apiJson<TTSResponse>('/text-to-speech', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export interface ApiKeyRow {
  id: string;
  workspace_id: string;
  name: string;
  prefix: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export async function createApiKey(name: string): Promise<{
  key: string;
  apiKey: ApiKeyRow;
}> {
  return apiJson(`/keys`, { method: 'POST', body: JSON.stringify({ name }) });
}

export async function listApiKeys(): Promise<ApiKeyRow[]> {
  return apiJson<{ keys: ApiKeyRow[] }>('/keys').then((r) => r.keys);
}

export async function revokeApiKey(id: string): Promise<ApiKeyRow> {
  return apiJson(`/keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export interface CaptionTemplate {
  id: number;
  name: string;
  spec: Record<string, unknown>;
}

export async function getCaptionTemplates(): Promise<CaptionTemplate[]> {
  return apiJson<{ templates: CaptionTemplate[] }>(
    '/caption-templates',
  ).then((r) => r.templates);
}

export type CaptionSidecarFormat = 'srt' | 'vtt' | 'ass' | 'json';

export interface CaptionCue {
  index: number;
  startMs: number;
  endMs: number;
  lines: string[];
  words: Array<{ text: string; startMs: number; endMs: number }>;
  emoji?: string;
}

/** Versioned `captions.json` document (docs/07 §2.4). */
export interface CaptionDocument {
  version: 1;
  durationMs: number;
  cues: CaptionCue[];
}

export async function getCaptionDocument(id: string): Promise<CaptionDocument> {
  return apiJson<CaptionDocument>(
    `/videos/${encodeURIComponent(id)}/captions?format=json`,
  );
}

/** The fields the preview endpoint reads; other style fields do not move cues. */
export interface CaptionSpec {
  wordLimit?: number;
  maxLines?: number;
  emoji?: boolean;
}

/**
 * Regroup the stored word timings without persisting anything. The response is
 * the same versioned document as `?format=json`, so the inspector can reuse its
 * renderer.
 */
export async function previewCaptions(
  id: string,
  body: { templateId?: number; spec?: CaptionSpec },
): Promise<CaptionDocument> {
  return apiJson<CaptionDocument>(
    `/videos/${encodeURIComponent(id)}/captions/preview`,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

/**
 * Save a caption style and rebuild the track + MP4.
 *
 * The body is the complete choice: `templateId` and `spec` replace what the
 * stored request holds. The worker regroups the stored word timings, rewrites
 * the four sidecars and ASS, then re-renders; audio and artwork are untouched.
 */
export async function updateCaptionStyle(
  id: string,
  body: { templateId?: number; spec?: CaptionSpec },
): Promise<Video> {
  return apiJson<Video>(`/videos/${encodeURIComponent(id)}/captions`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** One sidecar as text, for previewing or downloading. */
export async function getCaptionSidecar(
  id: string,
  format: CaptionSidecarFormat,
): Promise<{ contents: string; mime: string }> {
  const res = await apiRequest(
    `/videos/${encodeURIComponent(id)}/captions?format=${format}`,
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const err = new Error(
      `API ${res.status}: ${errText || res.statusText}`,
    ) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return {
    contents: await res.text(),
    mime: res.headers.get('content-type') ?? 'text/plain',
  };
}

export async function uploadFile(file: File): Promise<{
  key: string;
  url: string;
  bytes: number;
  mime: string;
}> {
  const formData = new FormData();
  formData.append('file', file);
  return apiJson(`/files`, { method: 'POST', body: formData });
}

export async function generateScript(body: {
  topic: string;
  language?: 'tamil' | 'english' | 'tanglish';
  tone?: 'storytelling' | 'educational' | 'cinematic' | 'motivational' | 'thriller';
  targetSeconds?: number;
  characterHint?: string;
  includeVisuals?: boolean;
}): Promise<{
  title: string;
  script: string;
  adapter: string;
  degradedFrom: string[];
  estimatedSeconds: number;
}> {
  return apiJson('/scripts/generate', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}
