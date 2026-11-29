/**
 * Home / landing page view.
 *
 * Signed-in visitors see the template gallery (`GET /v1/art-styles`) and their
 * plan and credit balance (`GET /v1/workspace`). Signed-out visitors get the
 * product pitch and a sign-in call to action — the gallery needs a key.
 */

import { getArtStyles, type ArtStyle } from '../api';
import { loadSession } from '../session';
import { bindChrome, escapeHtml, headerHtml } from '../ui';

export async function renderHome(_params: Record<string, string>): Promise<HTMLElement> {
  const container = document.createElement('div');
  container.className = 'app';

  const session = await loadSession();
  let styles: ArtStyle[] = [];

  if (session !== null) {
    try {
      styles = await getArtStyles();
    } catch {
      styles = [];
    }
  }

  container.innerHTML = `
    ${headerHtml({ active: '/', workspaceName: session?.name })}

    <!-- Hero Section -->
    <section class="hero" aria-labelledby="hero-title">
      <div class="hero-content">
        <h1 id="hero-title" class="hero-title">FacelessPro</h1>
        <p class="hero-subtitle">
          Create faceless videos from scripts or voiceovers. Tamil, English and Tanglish
          narration with artwork-first styles, per-scene voice plans, and cinematic rendering.
        </p>
        <div class="hero-actions">
          ${
            session === null
              ? '<button class="btn btn-primary btn-lg" type="button" data-nav="/sign-in">Start Creating</button>'
              : '<button class="btn btn-primary btn-lg" type="button" data-nav="/studio">Create a Video</button>'
          }
          <button class="btn btn-secondary btn-lg" type="button" data-nav="/keys">Manage API Keys</button>
        </div>
      </div>
    </section>

    <!-- Features -->
    <section class="feature-grid" aria-label="Features">
      <article class="feature-card">
        <div class="feature-icon" aria-hidden="true">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M11 4a2 2 0 1 1 0 4 2 2 0 0 1 0-4z"></path>
            <path d="M21 12c0 1.5-1 4-3 4-2 0-3-2.5-3-4"></path>
            <path d="M3 12c0 1.5 1 4 3 4 2 0 3-2.5 3-4"></path>
            <path d="M12 16v6"></path>
            <path d="M12 2v6"></path>
          </svg>
        </div>
        <h3 class="feature-title">Multilingual Scripts</h3>
        <p class="feature-desc">Write in Tamil, English or Tanglish. Our AI handles code-switching naturally.</      </p>
    </article>

    <article class="feature-card">
      <div class="feature-icon" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h2a2 2 0 0 1 2 2z"></path>
          <circle cx="12" cy="13" r="4"></circle>
        </svg>
        </div>
        <h3 class="feature-title">Artwork-First Styles</h3>
        <p class="feature-desc">Choose from cinematic, anime, or clean minimal styles. Reference videos train the look.
      </p>
    </article>

    <article class="feature-card">
      <div class="feature-icon" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z"></path>
          <polygon points="10 15 15 20 20 10"></polygon>
        </svg>
      </div>
      <h3 class="feature-title">Per-Scene Voice Plans</h3>
      <p class="feature-desc">Route each scene to a specific voice. Tamil, English, or multilingual speakers per scene.
      </p>
    </article>

    <article class="feature-card">
      <div class="feature-icon" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="2" y="3" width="20" height="14" rx="2"></rect>
          <path d="M8 21h8"></path>
          <path d="M12 17v4"></path>
        </svg>
      </div>
      <h3 class="feature-title">Cinematic Rendering</h3>
      <p class="feature-desc">Ken Burns motion, captions, music beds, and 4K export. Broadcast-ready output.
      </p>
    </article>

    <article class="feature-card">
      <div class="feature-icon" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
          <polyline points="17 8 12 3 7 8"></polyline>
          <line x1="12" y1="3" x2="12" y2="15"></line>
        </svg>
      </div>
      <h3 class="feature-title">Reference Characters</h3>
      <p class="feature-desc">Upload a character image. Every scene maintains consistent appearance across the video.
      </p>
    </article>

    <article class="feature-card">
      <div class="feature-icon" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h2a2 2 0 0 1 2 2z"></path>
          <circle cx="12" cy="13" r="4"></circle>
        </svg>
      </div>
      <h3 class="feature-title">Background Music</h3>
      <p class="feature-desc">Add music beds with auto-ducking under narration. Sidechain compression built-in.
      </p>
    </article>
  `;

  if (session !== null) {
    container.innerHTML += `
      <section class="card mt-3" aria-labelledby="plan-title">
        <h2 id="plan-title" class="card-title">Your Plan</h2>
        <div class="plan-grid mt-2">
          <div class="plan-card">
            <div class="form-label">Plan</div>
            <div class="plan-value">${escapeHtml(session.plan.id)}</div>
          </div>
          <div class="plan-card">
            <div class="form-label">Video minutes / month</div>
            <div class="plan-value">${formatLimit(session.plan.minutesPerMonth)}</div>
          </div>
          <div class="plan-card">
            <div class="form-label">Max resolution</div>
            <div class="plan-value">${session.plan.maxResolution}p</div>
          </div>
          <div class="plan-card">
            <div class="form-label">Credits</div>
            <div class="plan-value">${session.credits === null ? 'Unlimited' : session.credits}</div>
          </div>
        </div>
      </section>
    `;
  }

  container.innerHTML += `
    <section class="card mt-3" aria-labelledby="templates-title">
      <h2 id="templates-title" class="card-title">Art Style Templates</h2>
      <div id="template-grid" class="template-grid mt-2" role="list">
        ${
          session === null
            ? '<p class="text-muted" style="grid-column: 1 / -1; text-align: center; padding: 2rem;">Sign in to browse the art styles available to your workspace.</p>'
            : styles.length === 0
              ? '<p class="text-muted" style="grid-column: 1 / -1; text-align: center; padding: 2rem;">No templates available yet. Upload an art style to get started.</p>'
              : styles.map(renderStyleCard).join('')
        }
      </div>
    </section>

    <section class="card mt-3" aria-labelledby="how-title">
      <h2 id="how-title" class="card-title">How It Works</h2>
      <ol class="progress-steps mt-3" role="list" aria-label="Video creation steps">
        <li class="progress-step is-completed" role="listitem">
          <span class="step-circle">1</span>
          <span class="step-label">Write Script</span>
        </li>
        <li class="progress-step" role="listitem">
          <span class="step-circle">2</span>
          <span class="step-label">Choose Style</span>
        </li>
        <li class="progress-step" role="listitem">
          <span class="step-circle">3</span>
          <span class="step-label">Generate</span>
        </li>
        <li class="progress-step" role="listitem">
          <span class="step-circle">4</span>
          <span class="step-label">Export Video</span>
        </li>
      </ol>
    </section>

    ${session === null ? `
      <section class="card mt-3" style="text-align: center;">
        <p class="text-muted mb-3">Ready to create your first faceless video?</p>
        <button class="btn btn-primary btn-lg" type="button" data-nav="/sign-in">Get Started Free</button>
      </section>
    ` : ''}
  `;

  bindChrome(container);
  return container;
}

function renderStyleCard(style: ArtStyle): string {
  const preview = style.previewUrl
    ? `style="background-image:url('${escapeHtml(style.previewUrl)}')"`
    : '';
  return `
    <article class="style-card" role="listitem">
      <div class="style-preview" ${preview} aria-hidden="true"></div>
      <div class="style-info">
        <div class="style-name">${escapeHtml(style.name)}</div>
        <div class="style-meta">
          ${escapeHtml(style.formats.join(', '))} · ${escapeHtml(style.status)}
        </div>
      </div>
    </article>
  `;
}

function formatLimit(value: number | null): string {
  return value === null ? 'Unlimited' : String(value);
}