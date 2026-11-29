/**
 * Studio view — create a new AI video.
 *
 * Form fields map 1:1 to POST /v1/ai-videos-v3 request fields.
 * On submit, calls createAiVideoV3 and shows the created video.
 */

import {
  createVideoV3,
  generateScript,
  getArtStyles,
  getCaptionTemplates,
  getVoices,
  uploadFile,
  type CaptionTemplate,
  type Voice,
} from '../api';
import { loadSession } from '../session';
import { bindChrome, escapeHtml, headerHtml } from '../ui';

export async function renderStudio(_params: Record<string, string>): Promise<HTMLElement> {
  const container = document.createElement('div');
  container.className = 'app';

  const session = await loadSession();

  container.innerHTML = `
    ${headerHtml({ active: '/studio', workspaceName: session?.name })}

    <section class="card mt-3">
      <h1 class="card-title">Create a video</h1>
      <p class="text-muted mt-2">
        Generate an AI video from a script or voiceover. Choose an art style,
        voice, and render settings below.
      </p>
    </section>

    <form id="create-form" class="card mt-3">
      <details class="mb-3" id="story-generator-panel">
        <summary class="form-label" style="cursor:pointer;">Generate Story Script with Free AI (Idea &rarr; Script)</summary>
        <div class="mt-2" style="padding:0.75rem; border:1px solid var(--color-border); border-radius:var(--radius-sm);">
          <div class="form-group">
            <label class="form-label" for="story-topic">Story topic / idea</label>
            <input
              type="text"
              id="story-topic"
              class="form-input"
              placeholder="e.g. A street food vendor in Chennai discovers a secret 100-year-old recipe"
            />
          </div>
          <div class="grid-2 mt-2">
            <div class="form-group">
              <label class="form-label" for="story-lang">Language</label>
              <select id="story-lang" class="form-select">
                <option value="tanglish">Tanglish (Tamil + English)</option>
                <option value="tamil">Tamil</option>
                <option value="english">English</option>
              </select>
            </div>
            <div class="form-group">
              <label class="form-label" for="story-tone">Tone</label>
              <select id="story-tone" class="form-select">
                <option value="storytelling">Storytelling</option>
                <option value="cinematic">Cinematic</option>
                <option value="thriller">Thriller</option>
                <option value="educational">Educational</option>
                <option value="motivational">Motivational</option>
              </select>
            </div>
          </div>
          <div class="grid-2 mt-2">
            <div class="form-group">
              <label class="form-label" for="story-duration">Target length</label>
              <select id="story-duration" class="form-select">
                <option value="60">60 seconds (Short / Reel)</option>
                <option value="90" selected>90 seconds</option>
                <option value="180">3 minutes (YouTube)</option>
                <option value="300">5 minutes (YouTube)</option>
              </select>
            </div>
            <div class="form-group" style="display:flex; align-items:flex-end;">
              <button type="button" class="btn btn-secondary" id="generate-script-btn">
                Generate story script
              </button>
            </div>
          </div>
          <p id="story-gen-status" class="text-muted mt-1" style="font-size:0.875rem;"></p>
        </div>
      </details>

      <div class="form-group">
        <label class="form-label" for="script-input">Script</label>
        <textarea
          id="script-input"
          class="form-input"
          rows="6"
          placeholder="Paste your script here (Tamil, English or Tanglish)…"
        ></textarea>
        <p class="text-muted mt-1">Exactly one of script or voiceover URL is required.</p>
        <details class="mt-2">
          <summary class="text-muted cursor-pointer">Production script format (Visual + Voiceover)</summary>
          <pre class="text-xs mt-1 p-2 bg-muted/30 rounded overflow-auto">
# TITLE

### [0:00–0:30] SECTION HEADING

**Visual:** What the camera sees. Drives image prompts.

**Voiceover:**
"Only this text is narrated. Markdown, quotes, emoji and end-screen CTA are removed."
          </pre>
        </details>
      </div>

      <div class="form-group">
        <label class="form-label" for="voiceover-url">Voiceover URL (optional)</label>
        <input
          type="url"
          id="voiceover-url"
          class="form-input"
          placeholder="https://cdn.example.com/voice.mp3"
        />
        <p class="text-muted mt-1">MP3, M4A, WAV, OGG, AAC, FLAC. Max 200 MB.</p>
      </div>

      <div class="grid-2 mt-3">
        <div class="form-group">
          <label class="form-label" for="art-style">Art style</label>
          <select id="art-style" class="form-select">
            <option value="">Loading styles…</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label" for="size">Size</label>
          <select id="size" class="form-select">
            <option value="landscape">Landscape (16:9)</option>
            <option value="portrait">Portrait (9:16)</option>
          </select>
        </div>
      </div>

      <div class="grid-2 mt-3">
        <div class="form-group">
          <label class="form-label" for="voice-id">Voice</label>
          <select id="voice-id" class="form-select">
            <option value="">Default voice</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label" for="speed">Speed</label>
          <select id="speed" class="form-select">
            <option value="standard">Standard</option>
            <option value="slow">Slow (−10% cost)</option>
          </select>
        </div>
      </div>

      <div class="mt-3" style="padding:0.75rem; border:1px solid var(--color-border); border-radius:var(--radius-sm);">
        <div class="form-label">Character Reference Image (optional)</div>
        <p class="text-muted mt-1" style="font-size:0.875rem;">
          Upload a character image so every scene in the video follows that same character.
        </p>
        <div class="grid-2 mt-2">
          <div class="form-group">
            <label class="form-label" for="character-image-file">Reference image (PNG / JPG / WebP)</label>
            <input
              type="file"
              id="character-image-file"
              class="form-input"
              accept="image/png,image/jpeg,image/webp"
            />
            <div class="mt-1" style="display:flex; align-items:center; gap:0.5rem;">
              <span id="character-upload-status" class="text-muted" style="font-size:0.8125rem;"></span>
              <button type="button" class="btn btn-secondary hidden" id="character-clear-btn" style="padding:0.25rem 0.5rem; font-size:0.75rem;">Remove</button>
            </div>
            <img id="character-image-preview" class="hidden mt-2" alt="Character reference preview" style="max-height:120px; border-radius:var(--radius-sm); border:1px solid var(--color-border);" />
          </div>
          <div class="form-group">
            <label class="form-label" for="character-description">Character notes / fallback description</label>
            <input
              type="text"
              id="character-description"
              class="form-input"
              maxlength="400"
              placeholder="e.g. young man in yellow hoodie, round glasses"
            />
          </div>
        </div>
      </div>

      <div class="mt-3">
        <label class="form-label" style="display:flex; align-items:center; gap:0.5rem; cursor:pointer;">
          <input type="checkbox" id="captions-toggle" />
          <span>Enable captions</span>
        </label>
        <div id="caption-options" class="grid-2 mt-2 hidden">
          <div class="form-group">
            <label class="form-label" for="caption-template">Caption template</label>
            <select id="caption-template" class="form-select">
              <option value="">Default template</option>
            </select>
          </div>
          <div class="form-group" style="display:flex; align-items:flex-end;">
            <label class="form-label" style="display:flex; align-items:center; gap:0.5rem; cursor:pointer;">
              <input type="checkbox" id="caption-emoji-toggle" />
              <span>Animated emoji</span>
            </label>
          </div>
        </div>
      </div>

      <div class="mt-3">
        <label class="form-label" for="render">Render (MP4)</label>
        <select id="render" class="form-select">
          <option value="">Don't render (editable project)</option>
          <option value="1080/30">1080p / 30fps / standard</option>
          <option value="1080/60">1080p / 60fps / standard</option>
          <option value="1440/30">2K (1440p) / 30fps / standard</option>
          <option value="2160/60">4K (2160p) / 60fps / standard</option>
        </select>
      </div>

      <details class="mt-3">
        <summary class="form-label" style="cursor:pointer;">Background Music Bed (optional, auto-ducked)</summary>
        <div class="grid-2 mt-2" style="padding:0.75rem; border:1px solid var(--color-border); border-radius:var(--radius-sm);">
          <div class="form-group">
            <label class="form-label" for="music-file">Music audio (MP3 / WAV / M4A)</label>
            <input type="file" id="music-file" class="form-input" accept="audio/*" />
            <div class="mt-1" style="display:flex; align-items:center; gap:0.5rem;">
              <span id="music-upload-status" class="text-muted" style="font-size:0.8125rem;"></span>
              <button type="button" class="btn btn-secondary hidden" id="music-clear-btn" style="padding:0.25rem 0.5rem; font-size:0.75rem;">Remove</button>
            </div>
          </div>
          <div class="form-group">
            <label class="form-label" for="music-gain">Music level (dB): <span id="music-gain-val">-18</span></label>
            <input type="range" id="music-gain" min="-30" max="0" value="-18" step="1" class="form-input" />
            <label class="form-label mt-1" style="display:flex; align-items:center; gap:0.5rem; cursor:pointer;">
              <input type="checkbox" id="music-ducking" checked />
              <span>Duck music under voice</span>
            </label>
          </div>
        </div>
      </details>

      <div class="form-group mt-3">
        <label class="form-label" for="webhook-url">Webhook URL (optional)</label>
        <input
          type="url"
          id="webhook-url"
          class="form-input"
          placeholder="https://hooks.example.com/facelesspro"
        />
      </div>

      <div class="mt-3">
        <button type="submit" class="btn btn-primary" id="submit-btn">Create video</button>
      </div>
      <div id="create-result" class="mt-2"></div>
    </form>
  `;

  const form = container.querySelector('#create-form') as HTMLFormElement;
  const scriptInput = container.querySelector('#script-input') as HTMLTextAreaElement;
  const voiceoverUrlInput = container.querySelector('#voiceover-url') as HTMLInputElement;
  const artStyleSelect = container.querySelector('#art-style') as HTMLSelectElement;
  const sizeSelect = container.querySelector('#size') as HTMLSelectElement;
  const voiceSelect = container.querySelector('#voice-id') as HTMLSelectElement;
  const speedSelect = container.querySelector('#speed') as HTMLSelectElement;
  const captionsToggle = container.querySelector('#captions-toggle') as HTMLInputElement;
  const captionOptions = container.querySelector('#caption-options') as HTMLDivElement;
  const captionTemplateSelect = container.querySelector('#caption-template') as HTMLSelectElement;
  const captionEmojiToggle = container.querySelector('#caption-emoji-toggle') as HTMLInputElement;
  const renderSelect = container.querySelector('#render') as HTMLSelectElement;
  const webhookUrlInput = container.querySelector('#webhook-url') as HTMLInputElement;
  const submitBtn = container.querySelector('#submit-btn') as HTMLButtonElement;
  const resultDiv = container.querySelector('#create-result') as HTMLDivElement;

  // Story generator elements
  const storyTopicInput = container.querySelector('#story-topic') as HTMLInputElement;
  const storyLangSelect = container.querySelector('#story-lang') as HTMLSelectElement;
  const storyToneSelect = container.querySelector('#story-tone') as HTMLSelectElement;
  const storyDurationSelect = container.querySelector('#story-duration') as HTMLSelectElement;
  const generateScriptBtn = container.querySelector('#generate-script-btn') as HTMLButtonElement;
  const storyGenStatus = container.querySelector('#story-gen-status') as HTMLParagraphElement;

  // Character reference elements
  const charFileInput = container.querySelector('#character-image-file') as HTMLInputElement;
  const charUploadStatus = container.querySelector('#character-upload-status') as HTMLSpanElement;
  const charClearBtn = container.querySelector('#character-clear-btn') as HTMLButtonElement;
  const charPreviewImg = container.querySelector('#character-image-preview') as HTMLImageElement;
  const charDescInput = container.querySelector('#character-description') as HTMLInputElement;

  // Music bed elements
  const musicFileInput = container.querySelector('#music-file') as HTMLInputElement;
  const musicUploadStatus = container.querySelector('#music-upload-status') as HTMLSpanElement;
  const musicClearBtn = container.querySelector('#music-clear-btn') as HTMLButtonElement;
  const musicGainInput = container.querySelector('#music-gain') as HTMLInputElement;
  const musicGainVal = container.querySelector('#music-gain-val') as HTMLSpanElement;
  const musicDuckingInput = container.querySelector('#music-ducking') as HTMLInputElement;

  let characterImageKey: string | undefined;
  let musicKey: string | undefined;

  captionsToggle.addEventListener('change', () => {
    captionOptions.classList.toggle('hidden', !captionsToggle.checked);
  });

  musicGainInput.addEventListener('input', () => {
    musicGainVal.textContent = musicGainInput.value;
  });

  generateScriptBtn.addEventListener('click', async () => {
    const topic = storyTopicInput.value.trim();
    if (topic.length < 3) {
      storyGenStatus.textContent = 'Enter a story topic (at least 3 characters).';
      return;
    }
    generateScriptBtn.disabled = true;
    generateScriptBtn.textContent = 'Generating…';
    storyGenStatus.textContent = 'Writing story script…';
    try {
      const generated = await generateScript({
        topic,
        language: storyLangSelect.value as 'tamil' | 'english' | 'tanglish',
        tone: storyToneSelect.value as 'storytelling' | 'educational' | 'cinematic' | 'motivational' | 'thriller',
        targetSeconds: Number(storyDurationSelect.value) || 90,
        characterHint: charDescInput.value.trim() || undefined,
        includeVisuals: true,
      });
      scriptInput.value = generated.script;
      storyGenStatus.textContent = `Generated "${generated.title}" via ${generated.adapter}.`;
    } catch (err) {
      storyGenStatus.textContent = `Generation failed: ${(err as Error).message}`;
    } finally {
      generateScriptBtn.disabled = false;
      generateScriptBtn.textContent = 'Generate story script';
    }
  });

  charFileInput.addEventListener('change', async () => {
    const file = charFileInput.files?.[0];
    if (!file) return;
    charUploadStatus.textContent = 'Uploading reference image…';
    try {
      const uploaded = await uploadFile(file);
      characterImageKey = uploaded.key;
      charUploadStatus.textContent = `Uploaded (${Math.round(uploaded.bytes / 1024)} KB)`;
      charPreviewImg.src = uploaded.url;
      charPreviewImg.classList.remove('hidden');
      charClearBtn.classList.remove('hidden');
    } catch (err) {
      characterImageKey = undefined;
      charUploadStatus.textContent = `Upload failed: ${(err as Error).message}`;
    }
  });

  charClearBtn.addEventListener('click', () => {
    characterImageKey = undefined;
    charFileInput.value = '';
    charPreviewImg.src = '';
    charPreviewImg.classList.add('hidden');
    charClearBtn.classList.add('hidden');
    charUploadStatus.textContent = '';
  });

  musicFileInput.addEventListener('change', async () => {
    const file = musicFileInput.files?.[0];
    if (!file) return;
    musicUploadStatus.textContent = 'Uploading music…';
    try {
      const uploaded = await uploadFile(file);
      musicKey = uploaded.key;
      musicUploadStatus.textContent = `Uploaded (${Math.round(uploaded.bytes / 1024)} KB)`;
      musicClearBtn.classList.remove('hidden');
    } catch (err) {
      musicKey = undefined;
      musicUploadStatus.textContent = `Upload failed: ${(err as Error).message}`;
    }
  });

  musicClearBtn.addEventListener('click', () => {
    musicKey = undefined;
    musicFileInput.value = '';
    musicClearBtn.classList.add('hidden');
    musicUploadStatus.textContent = '';
  });

  // Load art styles, voices and caption templates.
  let styles: Awaited<ReturnType<typeof getArtStyles>> = [];
  let voices: Voice[] = [];
  let captionTemplates: CaptionTemplate[] = [];

  try {
    [styles, voices, captionTemplates] = await Promise.all([
      getArtStyles(),
      getVoices(),
      getCaptionTemplates().catch(() => []),
    ]);
  } catch {
    // Auth may not be set yet.
  }

  // Populate art style dropdown.
  artStyleSelect.innerHTML = styles.map(
    (s) => `<option value="${s.id}">${escapeHtml(s.name)} (${s.status})</option>`
  ).join('');

  // Populate voice dropdown.
  voices.forEach((v) => {
    const option = document.createElement('option');
    option.value = v.id;
    option.textContent = `${v.name} (${v.languages.join(', ')})`;
    voiceSelect.appendChild(option);
  });

  // Populate caption templates dropdown.
  captionTemplates.forEach((t) => {
    const option = document.createElement('option');
    option.value = String(t.id);
    option.textContent = t.name;
    captionTemplateSelect.appendChild(option);
  });

  form.addEventListener('submit', async (e: Event) => {
    e.preventDefault();
    submitBtn.disabled = true;
    submitBtn.textContent = 'Creating…';
    resultDiv.innerHTML = '';

    const script = scriptInput.value.trim();
    const voiceoverUrl = voiceoverUrlInput.value.trim();
    const artStyleId = artStyleSelect.value;
    const size = sizeSelect.value as 'landscape' | 'portrait';
    const voiceId = voiceSelect.value || undefined;
    const speed = speedSelect.value as 'slow' | 'standard';
    const captions = captionsToggle.checked;
    const captionTemplateId = captionTemplateSelect.value
      ? Number(captionTemplateSelect.value)
      : undefined;
    const renderValue = renderSelect.value;
    const webhookUrl = webhookUrlInput.value.trim();
    const charDescription = charDescInput.value.trim();

    const body: Parameters<typeof createVideoV3>[0] = {
      artStyleId,
      size,
      speed,
      captions,
    };

    if (script) body.script = script;
    if (voiceoverUrl) body.voiceoverUrl = voiceoverUrl;
    if (voiceId) body.voiceId = voiceId;
    if (captions && captionTemplateId !== undefined) {
      body.captionTemplateId = captionTemplateId;
    }
    if (captions && captionEmojiToggle.checked) {
      body.captionSpec = { emoji: true };
    }
    if (characterImageKey || charDescription) {
      body.characterReference = {
        ...(characterImageKey ? { imageKey: characterImageKey } : {}),
        ...(charDescription ? { description: charDescription } : {}),
      };
    }
    if (musicKey) {
      body.music = {
        key: musicKey,
        gainDb: Number(musicGainInput.value),
        ducking: musicDuckingInput.checked,
      };
    }
    if (webhookUrl) body.webhookUrl = webhookUrl;

    if (renderValue) {
      const [res, fps] = renderValue.split('/') as [string, string];
      body.render = {
        resolution: parseInt(res, 10),
        frameRate: parseInt(fps, 10),
        format: 'standard',
      };
    }

    try {
      const result = await createVideoV3(body);
      resultDiv.innerHTML = `
        <div style="border:1px solid var(--color-success); padding:1rem; border-radius:var(--radius-sm); background:rgba(34,197,94,0.1);">
          <div class="form-label">Video created!</div>
          <div style="font-family:var(--font-mono); font-size:0.875rem; margin:0.5rem 0;">
            ID: ${result.id}
          </div>
          <div style="font-size:0.875rem; color:var(--color-text-muted);">
            Status: ${result.status} | Render: ${result.render ? 'yes' : 'no'}
          </div>
          <a href="#" class="btn btn-primary mt-2" data-nav="/videos/${encodeURIComponent(result.id)}">Follow progress</a>
          <a href="/editor?id=${encodeURIComponent(result.id)}" class="btn btn-secondary mt-2">Open in editor</a>
        </div>
      `;
      bindChrome(resultDiv);
      scriptInput.value = '';
      voiceoverUrlInput.value = '';
    } catch (err) {
      resultDiv.innerHTML = `
        <div style="border:1px solid var(--color-danger); padding:1rem; border-radius:var(--radius-sm); background:rgba(239,68,68,0.1);">
          <div class="form-label" style="color:var(--color-danger);">Error creating video</div>
          <div style="font-size:0.875rem; margin:0.5rem 0;">${(err as Error).message}</div>
        </div>
      `;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Create video';
    }
  });

  // Wire up data-nav links.
  bindChrome(container);

  return container;
}
