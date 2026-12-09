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
} from '../api';
import { loadSession } from '../session';
import { bindChrome, headerHtml, showToast, navigate, breadcrumbHtml, type BreadcrumbItem } from '../ui';

export async function renderStudio(_params: Record<string, string>): Promise<HTMLElement> {
  const container = document.createElement('div');
  container.className = 'app';

  const session = await loadSession();

  const breadcrumbs: BreadcrumbItem[] = [
    { label: 'Home', path: '/' },
    { label: 'Create Video', path: '/studio' },
    { label: 'New Project' },
  ];

  container.innerHTML = `
    ${headerHtml({ active: '/studio', workspaceName: session?.name })}
    ${breadcrumbHtml(breadcrumbs)}

    <div class="progress-steps mb-6" role="progressbar" aria-label="Video creation progress">
      <div class="progress-step is-completed" data-step="1">
        <span class="step-circle">1</span>
        <span class="step-label">Write Script</span>
      </div>
      <div class="progress-step" data-step="2">
        <span class="step-circle">2</span>
        <span class="step-label">Style & Voice</span>
      </div>
      <div class="progress-step" data-step="3">
        <span class="step-circle">3</span>
        <span class="step-label">Render</span>
      </div>
    </div>

    <form id="create-form" class="card mt-3">
      <section class="form-section" aria-labelledby="script-heading">
        <h2 class="form-section-title" id="script-heading">
          <svg class="section-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M11 4a2 2 0 1 1 0 4 2 2 0 0 1 0-4z"></path>
            <path d="M21 12c0 1.5-1 4-3 4-2 0-3-2.5-3-4"></path>
            <path d="M3 12c0 1.5 1 4 3 4 2 0 3-2.5-3-4"></path>
            <path d="M12 16v6"></path>
            <path d="M12 2v6"></path>
          </svg>
          <span>Script & Story</span>
        </h2>

        <details class="mb-3" id="story-generator-panel" open>
          <summary class="form-label" style="cursor:pointer;">AI Story Generator (Idea → Script)</summary>
          <div class="mt-2" style="padding:1rem; border:1px solid var(--color-border); border-radius:var(--radius-md); background: var(--color-bg);">
            <div class="form-group">
              <label class="form-label" for="story-topic">Story topic / idea</label>
              <div class="input-wrapper">
                <svg class="input-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M11 4a2 2 0 1 1 0 4 2 2 0 0 1 0-4z"></path>
                  <path d="M21 12c0 1.5-1 4-3 4-2 0-3-2.5-3-4"></path>
                  <path d="M3 12c0 1.5 1 4 3 4 2 0 3-2.5-3-4"></path>
                  <path d="M12 16v6"></path>
                  <path d="M12 2v6"></path>
                </svg>
                <input
                  type="text"
                  id="story-topic"
                  class="form-input has-icon"
                  placeholder="e.g. A street food vendor in Chennai discovers a secret 100-year-old recipe"
                />
              </div>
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
                  <option value="custom">Custom duration...</option>
                </select>
                <input type="number" id="story-duration-custom" class="form-input mt-2 hidden" min="30" max="600" step="10" placeholder="Duration in seconds (30-600)" />
              </div>
              <div class="form-group" style="display:flex; align-items:flex-end;">
                <button type="button" class="btn btn-secondary" id="generate-script-btn" style="width: 100%;" disabled>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M12 2L2 7l10 5 10-5-10-5z"></path>
                    <path d="M2 17l10 5 10-5"></path>
                    <path d="M2 12l10 5 10-5"></path>
                  </svg>
                  Generate Story Script
                </button>
              </div>
            </div>
            <p id="story-gen-status" class="text-muted mt-2" style="font-size:0.875rem;"></p>
          </div>
        </details>

        <div class="form-section mb-3" aria-labelledby="script-heading">
          <h3 id="script-heading" class="form-section-title">
            <svg class="section-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
              <polyline points="14 2 14 8 20 8"></polyline>
              <line x1="16" y1="13" x2="16" y2="16"></line>
              <line x1="8" y1="13" x2="8" y2="16"></line>
              <line x1="3" y1="13" x2="3" y2="16"></line>
            </svg>
            <span>Script</span>
          </h3>
          <p class="text-muted mt-1 mb-3" style="font-size: 0.875rem;">
            Paste your script here (Tamil, English or Tanglish). Use production format with <strong>Visual</strong> and <strong>Voiceover</strong> sections.
          </p>
          <div class="form-group">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.5rem;">
              <label class="form-label" style="margin-bottom: 0;" for="script-input">Script</label>
              <button type="button" class="btn btn-ghost btn-sm" id="clear-script-btn" aria-label="Clear script">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                Clear
              </button>
            </div>
            <textarea
              id="script-input"
              class="form-input form-textarea"
              rows="8"
              placeholder="Paste your script here (Tamil, English or Tanglish)…"
              aria-describedby="script-hint"
            ></textarea>
            <p id="script-hint" class="form-hint">Exactly one of script or voiceover URL is required.</p>
          </div>
          <details class="mt-2">
            <summary class="text-muted cursor-pointer">Production script format (Visual + Voiceover)</summary>
            <pre class="text-xs mt-2 p-3 bg-muted/30 rounded overflow-auto" style="font-size: 0.75rem; line-height: 1.6;">
# TITLE

### [0:00–0:30] SECTION HEADING

**Visual:** What the camera sees. Drives image prompts.

**Voiceover:**
"Only this text is narrated. Markdown, quotes, emoji and end-screen CTA are removed."
            </pre>
          </details>
          <p class="form-hint mt-2">
            Direct the voice inline with <code>[excited]</code>, <code>[laughing]</code> or
            <code>[whispering]</code>; <code>[break]</code> adds a pause. Fish Audio performs them,
            other engines drop the tag and keep the pause. Tags are never spoken or captioned.
          </p>
        </div>

        <div class="form-section" aria-labelledby="voiceover-heading">
          <h3 class="form-section-title" id="voiceover-heading">
            <svg class="section-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 1a3 3 0 0 0-3 3v3a3 3 0 0 0 6 0V4a3 3 0 0 1 6 0V1z"></path>
              <path d="M19 10v2a7 7 0 0 1-14 0V5"></path>
              <line x1="12" y1="19" x2="12" y2="22"></line>
            </svg>
            <span>Voiceover Upload (Optional)</span>
          </h3>
          <div class="form-group">
            <label class="form-label" for="voiceover-url">Voiceover URL</label>
            <div class="input-wrapper">
              <svg class="input-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                <polyline points="17 8 12 3 7 8"></polyline>
                <line x1="12" y1="3" x2="12" y2="15"></line>
              </svg>
              <input
                type="url"
                id="voiceover-url"
                class="form-input has-icon"
                placeholder="https://cdn.example.com/voice.mp3"
              />
            </div>
            <p class="form-hint">MP3, M4A, WAV, OGG, AAC, FLAC. Max 200 MB.</p>
          </div>
        </div>
      </section>

      <section class="form-section" aria-labelledby="style-heading">
        <h3 class="form-section-title" id="style-heading">
          <svg class="section-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="2" y="3" width="20" height="14" rx="2"></rect>
            <path d="M8 21h8"></path>
            <path d="M12 17v4"></path>
          </svg>
          <span>Art Style & Voice</span>
        </h3>

        <div class="field-row">
          <div class="form-group">
            <label class="form-label" for="art-style">Art Style</label>
            <select id="art-style" class="form-select" required>
              <option value="">Select an art style</option>
            </select>
          </div>
          <div class="form-group">
            <label class="form-label" for="size">Size</label>
            <select id="size" class="form-select" required>
              <option value="landscape">Landscape (16:9)</option>
              <option value="portrait">Portrait (9:16)</option>
            </select>
          </div>
        </div>

        <div class="field-row mt-2">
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
      </section>

      <section class="form-section" aria-labelledby="character-heading">
        <h3 class="form-section-title" id="character-heading">
          <svg class="section-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
            <circle cx="12" cy="7" r="4"></circle>
          </svg>
          <span>Character Reference (Optional)</span>
        </h3>
        <p class="text-muted mb-3" style="font-size: 0.875rem;">
          Upload a character image so every scene in the video follows that same character.
        </p>
        <div class="field-row">
          <div class="form-group">
            <label class="form-label" for="character-image-file">Reference Image (PNG / JPG / WebP)</label>
            <input
              type="file"
              id="character-image-file"
              class="form-input"
              accept="image/png,image/jpeg,image/webp"
            />
            <div class="mt-2" style="display:flex; align-items:center; gap:0.5rem;">
              <span id="character-upload-status" class="text-muted" style="font-size:0.8125rem;"></span>
              <button type="button" class="btn btn-secondary btn-sm hidden" id="character-clear-btn">Remove</button>
            </div>
            <img id="character-image-preview" class="hidden mt-3" alt="Character reference preview" style="max-height:140px; border-radius:var(--radius-md); border:1px solid var(--color-border);" />
          </div>
          <div class="form-group mt-2">
            <label class="form-label" for="character-description">Character Notes / Fallback Description</label>
            <input
              type="text"
              id="character-description"
              class="form-input"
              maxlength="400"
              placeholder="e.g. young man in yellow hoodie, round glasses"
            />
          </div>
        </div>
      </section>

      <section class="form-section" aria-labelledby="captions-heading">
        <h3 class="form-section-title" id="captions-heading">
          <svg class="section-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M4 7V4h16v3"></path>
            <path d="M9 20h6"></path>
            <path d="M12 4v16"></path>
            <rect x="2" y="8" width="20" height="12" rx="2"></path>
          </svg>
          <span>Captions</span>
        </h3>
        <label class="form-label" style="display:flex; align-items:center; gap:0.5rem; cursor:pointer;">
          <input type="checkbox" id="captions-toggle" />
          <span>Enable Captions</span>
        </label>
        <div id="caption-options" class="grid-2 mt-2 hidden">
          <div class="form-group">
            <label class="form-label" for="caption-template">Caption Template</label>
            <select id="caption-template" class="form-select">
              <option value="">Default template</option>
            </select>
          </div>
          <div class="form-group" style="display:flex; align-items:flex-end;">
            <label class="form-label" style="display:flex; align-items:center; gap:0.5rem; cursor:pointer;">
              <input type="checkbox" id="caption-emoji-toggle" />
              <span>Animated Emoji</span>
            </label>
          </div>
        </div>
      </section>

      <section class="form-section" aria-labelledby="render-heading">
        <h3 class="form-section-title" id="render-heading">
          <svg class="section-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="2" y="3" width="20" height="14" rx="2"></rect>
            <path d="M8 21h8"></path>
            <path d="M12 17v4"></path>
          </svg>
          <span>Render Settings</span>
        </h3>
        <select id="render" class="form-select">
          <option value="">Don't render (editable project)</option>
          <option value="1080/30">1080p / 30fps / Standard</option>
          <option value="1080/60">1080p / 60fps / Standard</option>
          <option value="1440/30">2K (1440p) / 30fps / Standard</option>
          <option value="2160/60">4K (2160p) / 60fps / Standard</option>
        </select>
      </section>

      <details class="mt-3">
        <summary class="form-label" style="cursor:pointer;">Background Music Bed (Optional, Auto-Ducked)</summary>
        <div class="mt-2" style="padding:1rem; border:1px solid var(--color-border); border-radius:var(--radius-md); background: var(--color-bg);">
          <div class="field-row">
            <div class="form-group">
              <label class="form-label" for="music-file">Music Audio (MP3 / WAV / M4A)</label>
              <input type="file" id="music-file" class="form-input" accept="audio/*" />
              <div class="mt-2" style="display:flex; align-items:center; gap:0.5rem;">
                <span id="music-upload-status" class="text-muted" style="font-size:0.8125rem;"></span>
                <button type="button" class="btn btn-secondary btn-sm hidden" id="music-clear-btn">Remove</button>
              </div>
            </div>
            <div class="form-group">
              <label class="form-label" for="music-gain">Music Level (dB): <span id="music-gain-val">-18</span></label>
              <input type="range" id="music-gain" min="-30" max="0" value="-18" step="1" class="form-input" />
            </div>
          </div>
          <div class="mt-3">
            <label class="form-label" style="display:flex; align-items:center; gap:0.5rem; cursor:pointer;">
              <input type="checkbox" id="music-ducking" checked />
              <span>Duck music under voice</span>
            </label>
          </div>
        </div>
      </details>

      <div class="form-group mt-3">
        <label class="form-label" for="webhook-url">Webhook URL (Optional)</label>
        <input
          type="url"
          id="webhook-url"
          class="form-input"
          placeholder="https://hooks.example.com/facelesspro"
        />
      </div>

      <div class="form-group mt-4">
        <div style="display: flex; gap: 0.75rem;">
          <button type="submit" class="btn btn-primary btn-lg" id="submit-btn" style="flex: 1;">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 2L2 7l10 5 10-5-10-5z"></path>
              <path d="M2 17l10 5 10-5"></path>
              <path d="M2 12l10 5 10-5"></path>
            </svg>
            Create Video
          </button>
          <button type="button" class="btn btn-secondary btn-lg hidden" id="cancel-btn" style="flex: 1;">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>
            Cancel
          </button>
        </div>
      </div>
      <div id="create-result" class="mt-3" aria-live="polite"></div>
    </form>
  `;

  bindChrome(container);

  // Initialize form elements
  const form = container.querySelector<HTMLFormElement>('#create-form')!;
  const scriptInput = container.querySelector<HTMLTextAreaElement>('#script-input')!;
  const storyTopicInput = container.querySelector<HTMLInputElement>('#story-topic')!;
  const generateScriptBtn = container.querySelector<HTMLButtonElement>('#generate-script-btn')!;
  const storyGenStatus = container.querySelector<HTMLElement>('#story-gen-status')!;
  const storyDurationSelect = container.querySelector<HTMLSelectElement>('#story-duration')!;
  const storyDurationCustom = container.querySelector<HTMLInputElement>('#story-duration-custom')!;
  const artStyleSelect = container.querySelector<HTMLSelectElement>('#art-style')!;
  const voiceSelect = container.querySelector<HTMLSelectElement>('#voice-id')!;
  const captionTemplateSelect = container.querySelector<HTMLSelectElement>('#caption-template')!;
  const captionsToggle = container.querySelector<HTMLInputElement>('#captions-toggle')!;
  const captionOptions = container.querySelector<HTMLElement>('#caption-options')!;
  const characterFileInput = container.querySelector<HTMLInputElement>('#character-image-file')!;
  const characterClearBtn = container.querySelector<HTMLButtonElement>('#character-clear-btn')!;
  const characterPreview = container.querySelector<HTMLImageElement>('#character-image-preview')!;
  const characterUploadStatus = container.querySelector<HTMLElement>('#character-upload-status')!;
  const musicFileInput = container.querySelector<HTMLInputElement>('#music-file')!;
  const musicClearBtn = container.querySelector<HTMLButtonElement>('#music-clear-btn')!;
  const musicUploadStatus = container.querySelector<HTMLElement>('#music-upload-status')!;
  const musicGainInput = container.querySelector<HTMLInputElement>('#music-gain')!;
  const musicGainVal = container.querySelector<HTMLElement>('#music-gain-val')!;
  const submitBtn = container.querySelector<HTMLButtonElement>('#submit-btn')!;
  const cancelBtn = container.querySelector<HTMLButtonElement>('#cancel-btn')!;
  const createResult = container.querySelector<HTMLElement>('#create-result')!;

  // Enable generate script button when topic is filled
  storyTopicInput.addEventListener('input', () => {
    generateScriptBtn.disabled = !storyTopicInput.value.trim();
  });

  // Custom duration toggle
  storyDurationSelect.addEventListener('change', () => {
    storyDurationCustom.classList.toggle('hidden', storyDurationSelect.value !== 'custom');
  });

  // Generate Story Script
  generateScriptBtn.addEventListener('click', async () => {
    const topic = storyTopicInput.value.trim();
    if (!topic) return;

    generateScriptBtn.disabled = true;
    generateScriptBtn.innerHTML = `
      <svg class="spinner" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="10" stroke-opacity="0.25"></circle>
        <path d="M12 2a10 10 0 0 1 10 10" stroke-opacity="1"></path>
      </svg>
      Generating...
    `;
    storyGenStatus.textContent = 'Generating story script...';

    try {
      const storyLang = container.querySelector<HTMLSelectElement>('#story-lang')!.value as 'tamil' | 'tanglish' | 'english';
      const storyTone = container.querySelector<HTMLSelectElement>('#story-tone')!.value as 'storytelling' | 'educational' | 'cinematic' | 'motivational' | 'thriller';
      const durationSelect = container.querySelector<HTMLSelectElement>('#story-duration')!;
      const storyDuration = durationSelect.value === 'custom'
        ? parseInt(storyDurationCustom.value, 10) || 90
        : parseInt(durationSelect.value, 10);

      const result = await generateScript({
        topic,
        language: storyLang,
        tone: storyTone,
        targetSeconds: storyDuration,
      });

      scriptInput.value = result.script;
      storyGenStatus.textContent = '';
      showToast({ type: 'success', title: 'Script generated', message: 'Story script has been created. Review and edit as needed.' });
    } catch (err) {
      storyGenStatus.textContent = '';
      showToast({ type: 'error', title: 'Generation failed', message: err instanceof Error ? err.message : 'Unknown error' });
    } finally {
      generateScriptBtn.disabled = false;
      generateScriptBtn.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 2L2 7l10 5 10-5-10-5z"></path>
          <path d="M2 17l10 5 10-5"></path>
          <path d="M2 12l10 5 10-5"></path>
        </svg>
        Generate Story Script
      `;
    }
  });

  // Captions toggle
  captionsToggle.addEventListener('change', () => {
    captionOptions.classList.toggle('hidden', !captionsToggle.checked);
  });

  // Clear script button
  const clearScriptBtn = container.querySelector<HTMLButtonElement>('#clear-script-btn')!;
  clearScriptBtn.addEventListener('click', () => {
    scriptInput.value = '';
    showToast({ type: 'info', title: 'Script cleared', message: 'Ready to start fresh' });
  });

  // Cancel button handler
  let abortController: AbortController | null = null;

  cancelBtn.addEventListener('click', () => {
    if (abortController) {
      abortController.abort();
      showToast({ type: 'warning', title: 'Cancelled', message: 'Video creation cancelled' });
    }
  });

  // Character image upload
  characterFileInput.addEventListener('change', () => {
    const file = characterFileInput.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      showToast({ type: 'error', title: 'Invalid file', message: 'Please select an image file (PNG, JPG, WebP)' });
      characterFileInput.value = '';
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      showToast({ type: 'error', title: 'File too large', message: 'Maximum file size is 5 MB' });
      characterFileInput.value = '';
      return;
    }

    characterUploadStatus.textContent = `Selected: ${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
    characterClearBtn.classList.remove('hidden');

    const reader = new FileReader();
    reader.onload = (e) => {
      characterPreview.src = e.target?.result as string;
      characterPreview.classList.remove('hidden');
    };
    reader.readAsDataURL(file);
  });

  characterClearBtn.addEventListener('click', () => {
    characterFileInput.value = '';
    characterPreview.src = '';
    characterPreview.classList.add('hidden');
    characterClearBtn.classList.add('hidden');
    characterUploadStatus.textContent = '';
  });

  // Music file upload
  musicFileInput.addEventListener('change', () => {
    const file = musicFileInput.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('audio/')) {
      showToast({ type: 'error', title: 'Invalid file', message: 'Please select an audio file (MP3, WAV, M4A)' });
      musicFileInput.value = '';
      return;
    }

    if (file.size > 50 * 1024 * 1024) {
      showToast({ type: 'error', title: 'File too large', message: 'Maximum file size is 50 MB' });
      musicFileInput.value = '';
      return;
    }

    musicUploadStatus.textContent = `Selected: ${file.name} (${(file.size / 1024 / 1024).toFixed(2)} MB)`;
    musicClearBtn.classList.remove('hidden');
  });

  musicClearBtn.addEventListener('click', () => {
    musicFileInput.value = '';
    musicClearBtn.classList.add('hidden');
    musicUploadStatus.textContent = '';
  });

  // Music gain slider display
  musicGainInput.addEventListener('input', () => {
    musicGainVal.textContent = musicGainInput.value;
  });

  // Load dropdowns
  async function loadDropdowns() {
    try {
      const [styles, voices, templates] = await Promise.all([
        getArtStyles(),
        getVoices(),
        getCaptionTemplates(),
      ]);

      // Art styles
      artStyleSelect.innerHTML = '<option value="">Select an art style</option>' +
        styles.map(s => `<option value="${s.id}">${s.name}</option>`).join('');

      // Voices
      voiceSelect.innerHTML = '<option value="">Default voice</option>' +
        voices.map(v => `<option value="${v.id}">${v.name} (${v.languages.join(', ')})</option>`).join('');

      // Caption templates
      captionTemplateSelect.innerHTML = '<option value="">Default template</option>' +
        templates.map(t => `<option value="${t.id}">${t.name}</option>`).join('');
    } catch (err) {
      showToast({ type: 'error', title: 'Failed to load options', message: err instanceof Error ? err.message : 'Unknown error' });
    }
  }

  // Form submission
  form.addEventListener('submit', async (e) => {
    e.preventDefault();

    const script = scriptInput.value.trim();
    const voiceoverUrl = (container.querySelector<HTMLInputElement>('#voiceover-url')!).value.trim();

    if (!script && !voiceoverUrl) {
      showToast({ type: 'error', title: 'Missing input', message: 'Provide either a script or a voiceover URL' });
      return;
    }

    const artStyle = artStyleSelect.value;
    if (!artStyle) {
      showToast({ type: 'error', title: 'Missing art style', message: 'Please select an art style' });
      return;
    }

    submitBtn.disabled = true;
    cancelBtn.classList.remove('hidden');
    submitBtn.innerHTML = `
      <svg class="spinner" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="10" stroke-opacity="0.25"></circle>
        <path d="M12 2a10 10 0 0 1 10 10" stroke-opacity="1"></path>
      </svg>
      Creating...
    `;

    abortController = new AbortController();

    try {
      let characterImageKey: string | undefined;
      const characterFile = characterFileInput.files?.[0];
      if (characterFile) {
        const uploadResult = await uploadFile(characterFile);
        characterImageKey = uploadResult.key;
      }
      const characterDesc = (container.querySelector<HTMLInputElement>('#character-description')!).value.trim();

      let musicKey: string | undefined;
      const musicFile = musicFileInput.files?.[0];
      if (musicFile) {
        const uploadResult = await uploadFile(musicFile);
        musicKey = uploadResult.key;
      }

      type CreateVideoBody = {
        artStyleId: string;
        size: 'landscape' | 'portrait';
        script?: string;
        voiceoverUrl?: string;
        voiceId?: string;
        speed: 'slow' | 'standard';
        characterReference?: { imageKey: string; description?: string };
        captions?: boolean;
        captionTemplateId?: number;
        captionSpec?: { emoji: boolean };
        music?: { key: string; gainDb: number; ducking: boolean };
        render?: { resolution: number; frameRate: number; format: string };
        webhookUrl?: string;
      };

      const body: CreateVideoBody = {
        artStyleId: artStyle,
        size: (container.querySelector<HTMLSelectElement>('#size')!).value as 'landscape' | 'portrait',
        speed: (container.querySelector<HTMLSelectElement>('#speed')!).value as 'slow' | 'standard',
      };

      if (script) body.script = script;
      if (voiceoverUrl) body.voiceoverUrl = voiceoverUrl;
      const voiceId = voiceSelect.value;
      if (voiceId) body.voiceId = voiceId;

      if (characterImageKey) {
        body.characterReference = { imageKey: characterImageKey };
        if (characterDesc) body.characterReference.description = characterDesc;
      }

      if (captionsToggle.checked) {
        body.captions = true;
        const templateId = captionTemplateSelect.value;
        if (templateId) body.captionTemplateId = parseInt(templateId, 10);
        const emojiToggle = container.querySelector<HTMLInputElement>('#caption-emoji-toggle')!;
        if (emojiToggle.checked) {
          body.captionSpec = { emoji: true };
        }
      }

      if (musicKey) {
        body.music = {
          key: musicKey,
          gainDb: parseInt(musicGainInput.value, 10),
          ducking: (container.querySelector<HTMLInputElement>('#music-ducking')!).checked,
        };
      }

      const renderSelect = container.querySelector<HTMLSelectElement>('#render')!;
      if (renderSelect.value) {
        const parts = renderSelect.value.split('/');
        const resolutionStr = parts[0];
        const fpsStr = parts[1];
        if (resolutionStr && fpsStr) {
          const resolution = parseInt(resolutionStr, 10);
          const fps = parseInt(fpsStr, 10);
          if (!Number.isNaN(resolution) && !Number.isNaN(fps)) {
            body.render = {
              resolution,
              frameRate: fps,
              format: 'mp4',
            };
          }
        }
      }

      const webhookUrl = (container.querySelector<HTMLInputElement>('#webhook-url')!).value.trim();
      if (webhookUrl) body.webhookUrl = webhookUrl;

      const result = await createVideoV3(body);

      createResult.innerHTML = `
        <div class="card card-elevated animate-slide-up" style="border-color: var(--color-success);">
          <div style="display:flex; align-items:center; gap:1rem; margin-bottom:1rem;">
            <div style="width:48px; height:48px; background:rgba(34,197,94,0.15); border-radius:var(--radius-md); display:flex; align-items:center; justify-content:center; color:var(--color-success);">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 0-5.94-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>
            </div>
            <div>
              <h4 style="font-size:1.125rem; font-weight:600;">Video created successfully</h4>
              <p class="text-muted" style="font-size:0.875rem;">Your video is being processed</p>
            </div>
          </div>
          <div style="display:flex; gap:0.75rem; flex-wrap:wrap;">
            <button type="button" class="btn btn-primary" id="view-video-btn">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h2a2 2 0 0 1 2 2z"></path><circle cx="12" cy="13" r="4"></circle></svg>
              View Video
            </button>
            <button type="button" class="btn btn-secondary" id="create-another-btn">
              Create Another
            </button>
          </div>
        </div>
      `;

      createResult.querySelector<HTMLButtonElement>('#view-video-btn')!.addEventListener('click', () => {
        navigate(`/videos/${result.id}`);
      });

      createResult.querySelector<HTMLButtonElement>('#create-another-btn')!.addEventListener('click', () => {
        form.reset();
        createResult.innerHTML = '';
        scriptInput.value = '';
        characterFileInput.value = '';
        characterPreview.classList.add('hidden');
        characterClearBtn.classList.add('hidden');
        characterUploadStatus.textContent = '';
        musicFileInput.value = '';
        musicClearBtn.classList.add('hidden');
        musicUploadStatus.textContent = '';
        loadDropdowns();
        showToast({ type: 'info', title: 'Form reset', message: 'Ready to create another video' });
      });

      showToast({ type: 'success', title: 'Video created', message: `Video ${result.id} is now processing` });
    } catch (err) {
      showToast({ type: 'error', title: 'Creation failed', message: err instanceof Error ? err.message : 'Unknown error' });
    } finally {
      submitBtn.disabled = false;
      cancelBtn.classList.add('hidden');
      abortController = null;
      submitBtn.innerHTML = `
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 2L2 7l10 5 10-5-10-5z"></path>
          <path d="M2 17l10 5 10-5"></path>
          <path d="M2 12l10 5 10-5"></path>
        </svg>
        Create Video
      `;
    }
  });

  // Initial load
  await loadDropdowns();

  return container;
}