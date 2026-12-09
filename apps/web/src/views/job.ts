/**
 * Job view — shows video status with live step progress, error panel, and retry.
 *
 * Polls GET /v1/videos/:id for status updates. Supports retrying failed videos
 * via POST /v1/videos/:id/retry.
 */

import { getVideo, retryVideo, cancelVideo, type Video } from '../api';
import { loadSession } from '../session';
import { bindChrome, escapeHtml, headerHtml } from '../ui';

export async function renderJob(params: Record<string, string>): Promise<HTMLElement> {
  const videoId = params.id!;
  const container = document.createElement('div');
  container.className = 'app';

  const session = await loadSession();

  container.innerHTML = `
    ${headerHtml({ active: '/videos', workspaceName: session?.name })}

    <section class="card mt-3">
      <h1 class="card-title">Video <span id="video-id">${escapeHtml(videoId)}</span></h1>
      <div id="video-status" class="mt-2">
        <div class="spinner" style="display:inline-block; margin-right:0.5rem;"></div>
        <span>Loading…</span>
      </div>
      <div id="video-actions" class="mt-3 flex gap-2 hidden">
        <button id="cancel-btn" class="btn btn-danger" type="button" aria-label="Cancel video creation">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>
          Cancel
        </button>
        <button id="notify-btn" class="btn btn-secondary" type="button" aria-label="Notify me when done">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>
          Notify Me
        </button>
      </div>
    </section>

    <section id="video-details" class="card mt-3 hidden">
      <h2 class="card-title">Details</h2>
      <div class="mt-2">
        <div class="flex gap-3">
          <div>
            <div class="form-label">Status</div>
            <div id="status-badge" class="badge badge-processing">processing</div>
          </div>
          <div>
            <div class="form-label">Step</div>
            <div id="step-badge" class="badge" style="background:var(--color-surface); color:var(--color-text-muted); border:1px solid var(--color-border);">—</div>
          </div>
          <div>
            <div class="form-label">Render</div>
            <div id="render-badge" class="badge" style="background:var(--color-surface); color:var(--color-text-muted); border:1px solid var(--color-border);">—</div>
          </div>
        </div>
        <div class="mt-2">
          <div class="form-label">Editor URL</div>
          <a id="editor-url" class="btn btn-secondary" target="_blank" rel="noopener">Open in editor</a>
        </div>
      </div>
    </section>

    <section id="error-panel" class="card mt-3" style="border-color: var(--color-danger);" hidden>
      <h2 class="card-title" style="color: var(--color-danger);">Error</h2>
      <div id="error-message" class="mt-2" style="font-family: var(--font-mono); font-size: 0.875rem;"></div>
      <button class="btn btn-danger mt-2" id="retry-btn">Retry</button>
    </section>

    <section id="timeline" class="card mt-3 hidden">
      <h2 class="card-title">Pipeline Progress</h2>
      <div id="pipeline-flow" class="mt-2"></div>
      <div id="steps-list" class="mt-2"></div>
    </section>

    <section id="downloads" class="card mt-3 hidden">
      <h2 class="card-title">Result</h2>
      <div class="mt-2 flex gap-2 wrap">
        <a id="download-link" class="btn btn-primary" download>Download MP4</a>
        <button id="copy-share" class="btn btn-secondary" type="button">Copy share link</button>
        <span id="share-status" class="text-muted" role="status"></span>
      </div>
      <div class="video-container mt-3">
        <video id="video-preview" controls playsinline hidden></video>
      </div>
    </section>
  `;

  const statusDiv = container.querySelector('#video-status')!;
  const detailsSection = container.querySelector('#video-details') as HTMLElement;
  const errorPanel = container.querySelector('#error-panel') as HTMLElement;
  const timelineSection = container.querySelector('#timeline') as HTMLElement;
  const statusBadge = container.querySelector('#status-badge') as HTMLElement;
  const stepBadge = container.querySelector('#step-badge') as HTMLElement;
  const renderBadge = container.querySelector('#render-badge') as HTMLElement;
  const editorUrlLink = container.querySelector('#editor-url') as HTMLAnchorElement;
  const errorMessage = container.querySelector('#error-message') as HTMLElement;
  const retryBtn = container.querySelector('#retry-btn') as HTMLButtonElement;
  const stepsList = container.querySelector('#steps-list') as HTMLElement;
  const downloadsSection = container.querySelector('#downloads') as HTMLElement;
  const downloadLink = container.querySelector('#download-link') as HTMLAnchorElement;
  const copyShareBtn = container.querySelector('#copy-share') as HTMLButtonElement;
  const shareStatus = container.querySelector('#share-status') as HTMLElement;
  const videoPreview = container.querySelector('#video-preview') as HTMLVideoElement;
  const cancelBtn = container.querySelector('#cancel-btn') as HTMLButtonElement;
  const notifyBtn = container.querySelector('#notify-btn') as HTMLButtonElement;
  const videoActions = container.querySelector('#video-actions') as HTMLElement;

  const STEPS_ORDER: string[] = ['create-scenes', 'create-vocal', 'create-images', 'create-captions', 'render'];

  const STEP_DETAILS: Record<string, { icon: string; title: string; description: string; artifacts: string[] }> = {
    'create-scenes': {
      icon: `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="7" height="7" rx="1"></rect>
          <rect x="14" y="3" width="7" height="7" rx="1"></rect>
          <rect x="3" y="14" width="7" height="7" rx="1"></rect>
          <rect x="14" y="14" width="7" height="7" rx="1"></rect>
        </svg>
      `,
      title: 'Plan Scenes',
      description: 'Analyzes the script, splits into timed scenes with visual cues and narration per scene. If a voiceover is uploaded, transcribes and aligns it.',
      artifacts: ['Scene plan (timings + cues)', 'Narration row (per-scene text + speaker)'],
    },
    'create-vocal': {
      icon: `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 1a3 3 0 0 0-3 3v3a3 3 0 0 0 6 0V4a3 3 0 0 1 6 0V1z"></path>
          <path d="M19 10v2a7 7 0 0 1-14 0V5"></path>
          <line x1="12" y1="19" x2="12" y2="22"></line>
        </svg>
      `,
      title: 'Generate Narration',
      description: 'Synthesizes TTS audio for each narration segment using the selected voice. Produces word-level timings for caption sync. Engines: Fish Audio → Edge → Azure → IndicF5 → Piper.',
      artifacts: ['Master MP3 (concatenated)', 'Word timings array (start/end ms + text)'],
    },
    'create-images': {
      icon: `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="2" y="3" width="20" height="14" rx="2"></rect>
          <path d="M8 21h8"></path>
          <path d="M12 17v4"></path>
        </svg>
      `,
      title: 'Generate Images',
      description: 'Creates images from each scene\'s visual cue using the selected art style. Image chain: Cloudflare → Pollinations → ComfyUI → Procedural fallback. Outputs one PNG per scene.',
      artifacts: ['Scene PNG images (one per scene)', 'Frames manifest (order + keys)'],
    },
    'create-captions': {
      icon: `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M4 7V4h16v3"></path>
          <path d="M9 20h6"></path>
          <path d="M12 4v16"></path>
          <rect x="2" y="8" width="20" height="12" rx="2"></path>
        </svg>
      `,
      title: 'Build Captions',
      description: 'Converts word timings into a cue track with karaoke-style word highlighting. Tamil grapheme-safe line breaks. Exports SRT, VTT, ASS, and JSON sidecars.',
      artifacts: ['Caption track (cues + words)', '4 subtitle files (SRT, VTT, ASS, JSON)'],
    },
    'render': {
      icon: `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h2a2 2 0 0 1 2 2z"></path>
          <circle cx="12" cy="13" r="4"></circle>
        </svg>
      `,
      title: 'Render Video',
      description: 'Composites images + audio + burned-in captions into an MP4 using ffmpeg (libass). Runs on dedicated render consumer. Produces final video + thumbnail.',
      artifacts: ['Final MP4 (H.264 + AAC)', 'Thumbnail (JPG)'],
    },
  } as const;

  function getDetail(step: string): typeof STEP_DETAILS[string] {
    return STEP_DETAILS[step as keyof typeof STEP_DETAILS] ?? {
      icon: '',
      title: step,
      description: '',
      artifacts: [],
    };
  }

  let pollInterval: ReturnType<typeof setInterval> | null = null;

  async function loadVideo(): Promise<void> {
    try {
      const video = await getVideo(videoId);
      renderVideo(video);

      // If video is still processing/rendering, keep polling.
      if (video.status === 'processing' || video.status === 'rendering') {
        if (!pollInterval) {
          pollInterval = setInterval(() => {
            // The router replaces the view element on navigation; stop
            // polling once this view is no longer in the document.
            if (!container.isConnected) {
              if (pollInterval) clearInterval(pollInterval);
              pollInterval = null;
              return;
            }
            void loadVideo();
          }, 5000);
        }
      } else {
        if (pollInterval) {
          clearInterval(pollInterval);
          pollInterval = null;
        }
      }
    } catch (err) {
      statusDiv.innerHTML = `<span style="color:var(--color-danger);">Failed to load video: ${(err as Error).message}</span>`;
    }
  }

  function renderVideo(video: Video): void {
    // Update status badge.
    statusBadge.textContent = video.status;
    statusBadge.className = `badge badge-${video.status}`;

    // Update step badge.
    stepBadge.textContent = video.step ?? '—';

    // Update render badge.
    renderBadge.textContent = video.render ? 'yes' : 'no';

    // Update editor URL. The video's editorUrl points at the API's public
    // base; this app owns the editor route, so link locally instead.
    editorUrlLink.href = `/editor?id=${encodeURIComponent(video.id)}`;

    // `.hidden` is a CSS class, so toggle the class (not just the attribute).
    detailsSection.classList.remove('hidden');

    if (video.status === 'failed' && video.error) {
      errorPanel.hidden = false;
      errorMessage.textContent = `${video.error.code}: ${video.error.message}`;
    } else {
      errorPanel.hidden = true;
    }

    // Completed videos get a download + share affordance.
    if (video.status === 'completed' && video.videoUrl) {
      downloadsSection.classList.remove('hidden');
      downloadLink.href = video.videoUrl;
      downloadLink.setAttribute(
        'download',
        `facelesspro-${video.id.slice(0, 8)}.mp4`,
      );
      videoPreview.src = video.videoUrl;
      videoPreview.hidden = false;
    } else {
      downloadsSection.classList.add('hidden');
      videoPreview.pause();
      videoPreview.removeAttribute('src');
      videoPreview.hidden = true;
    }

    // Show timeline.
    timelineSection.classList.remove('hidden');
    renderSteps(video);

    // Show/hide action buttons based on status.
    const inProgress = video.status === 'processing' || video.status === 'rendering';
    videoActions.hidden = !inProgress;
    cancelBtn.disabled = false;
    cancelBtn.innerHTML = `
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>
      Cancel
    `;

    // Update notify button state.
    if ('Notification' in window) {
      notifyBtn.hidden = false;
      const permission = Notification.permission;
      if (permission === 'granted') {
        notifyBtn.classList.add('btn-primary');
        notifyBtn.classList.remove('btn-secondary');
        notifyBtn.innerHTML = `
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>
          Notifications On
        `;
      } else if (permission === 'denied') {
        notifyBtn.hidden = true;
      } else {
        notifyBtn.classList.remove('btn-primary');
        notifyBtn.classList.add('btn-secondary');
        notifyBtn.innerHTML = `
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>
          Notify Me
        `;
      }
    } else {
      notifyBtn.hidden = true;
    }

    // Update status text.
    statusDiv.innerHTML = `<span class="badge badge-${video.status}">${video.status}</span> <span class="text-muted ml-2">Updated ${new Date(video.updatedAt).toLocaleTimeString()}</span>`;

    // Fire completion notification if permission granted.
    checkForCompletion(video);
  }

  function renderSteps(video: Video): void {
    const currentStepIndex = video.step ? STEPS_ORDER.indexOf(video.step) : -1;

    // Render pipeline flow diagram (horizontal with connectors)
    const pipelineEl = container.querySelector('#pipeline-flow') as HTMLElement;
    const flowHtml = STEPS_ORDER.map((step, idx) => {
      const detail = getDetail(step);
      const completed = idx < currentStepIndex;
      const current = idx === currentStepIndex;
      const isLast = idx === STEPS_ORDER.length - 1;

      let statusClass: string;
      let statusIcon: string;
      let statusLabel: string;
      if (completed) {
        statusClass = 'pipeline-step-completed';
        statusIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
        statusLabel = 'Completed';
      } else if (current) {
        statusClass = 'pipeline-step-current';
        statusIcon = `<svg class="spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10" stroke-opacity="0.25"></circle><path d="M12 2a10 10 0 0 1 10 10"></path></svg>`;
        statusLabel = 'In Progress';
      } else {
        statusClass = 'pipeline-step-pending';
        statusIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"></circle></svg>`;
        statusLabel = 'Pending';
      }

      return `
        <div class="pipeline-step ${statusClass}" data-step="${step}">
          <div class="pipeline-step-circle">${statusIcon}</div>
          <div class="pipeline-step-content">
            <div class="pipeline-step-header">
              <span class="pipeline-step-title">${detail.title}</span>
              <span class="pipeline-step-status">${statusLabel}</span>
            </div>
            <div class="pipeline-step-desc">${detail.description}</div>
            <div class="pipeline-step-artifacts">
              ${detail.artifacts.map(a => `<span class="pipeline-artifact">${escapeHtml(a)}</span>`).join('')}
            </div>
          </div>
          ${!isLast ? `<div class="pipeline-connector ${completed ? 'pipeline-connector-completed' : ''}"></div>` : ''}
        </div>
      `;
    }).join('');

    pipelineEl.innerHTML = `
      <div class="pipeline-flow-container">
        ${flowHtml}
      </div>
      <style>
        .pipeline-flow-container { display: flex; flex-direction: column; gap: 0; }
        .pipeline-step { display: flex; align-items: flex-start; gap: 1rem; padding: 1rem 0; position: relative; }
        .pipeline-step:not(:last-child) { padding-bottom: 2.5rem; }
        .pipeline-step-circle { width: 40px; height: 40px; border-radius: 50%; display: flex; align-items: center; justify-content: center; flex-shrink: 0; background: var(--color-surface); border: 2px solid var(--color-border); color: var(--color-text-muted); transition: all 0.3s ease; z-index: 1; }
        .pipeline-step-completed .pipeline-step-circle { background: var(--color-success); border-color: var(--color-success); color: white; }
        .pipeline-step-current .pipeline-step-circle { background: var(--color-primary); border-color: var(--color-primary); color: white; }
        .pipeline-step-pending .pipeline-step-circle { background: var(--color-surface); border-color: var(--color-border); color: var(--color-text-muted); }
        .pipeline-step-circle svg { width: 20px; height: 20px; }
        .pipeline-step-circle .spinner { animation: spin 1s linear infinite; }
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        .pipeline-step-content { flex: 1; min-width: 0; }
        .pipeline-step-header { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; margin-bottom: 0.25rem; }
        .pipeline-step-title { font-weight: 600; font-size: 0.9375rem; color: var(--color-text); }
        .pipeline-step-status { font-size: 0.75rem; font-weight: 500; padding: 0.125rem 0.5rem; border-radius: 999px; background: var(--color-surface); color: var(--color-text-muted); border: 1px solid var(--color-border); }
        .pipeline-step-completed .pipeline-step-status { background: rgba(34,197,94,0.15); color: var(--color-success); border-color: rgba(34,197,94,0.3); }
        .pipeline-step-current .pipeline-step-status { background: rgba(59,130,246,0.15); color: var(--color-primary); border-color: rgba(59,130,246,0.3); animation: pulse 2s ease-in-out infinite; }
        @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.6; } }
        .pipeline-step-desc { font-size: 0.8125rem; color: var(--color-text-muted); line-height: 1.5; margin-bottom: 0.5rem; }
        .pipeline-step-artifacts { display: flex; flex-wrap: wrap; gap: 0.375rem; }
        .pipeline-artifact { font-size: 0.7rem; font-family: var(--font-mono); background: var(--color-surface); color: var(--color-text-muted); padding: 0.125rem 0.5rem; border-radius: 4px; border: 1px solid var(--color-border); }
        .pipeline-connector { position: absolute; left: 19px; top: 40px; bottom: -12px; width: 2px; background: var(--color-border); z-index: 0; }
        .pipeline-connector-completed { background: var(--color-success); }
      </style>
    `;

    // Render detailed step list (collapsible)
    const stepsHtml = STEPS_ORDER.map((step, idx) => {
      const detail = getDetail(step);
      const completed = idx < currentStepIndex;
      const current = idx === currentStepIndex;

      let badgeClass: string;
      let badgeText: string;
      if (completed) {
        badgeClass = 'badge badge-completed';
        badgeText = 'Done';
      } else if (current) {
        badgeClass = 'badge badge-processing';
        badgeText = 'Current';
      } else {
        badgeClass = 'badge';
        badgeText = 'Pending';
      }

      return `
        <details class="pipeline-step-detail" ${completed || current ? 'open' : ''}>
          <summary style="display:flex; align-items:center; justify-content:space-between; gap:1rem; padding:0.75rem; background:var(--color-surface); border:1px solid var(--color-border); border-radius:var(--radius-md); cursor:pointer; list-style:none;">
            <div style="display:flex; align-items:center; gap:0.75rem;">
              <div style="width:32px; height:32px; border-radius:50%; display:flex; align-items:center; justify-content:center; background:${completed ? 'var(--color-success)' : current ? 'var(--color-primary)' : 'var(--color-surface)'}; border:2px solid ${completed ? 'var(--color-success)' : current ? 'var(--color-primary)' : 'var(--color-border)'}; color:${completed || current ? 'white' : 'var(--color-text-muted)'};">
                ${detail.icon}
              </div>
              <div>
                <div style="font-weight:500; font-size:0.875rem;">${detail.title}</div>
                <div style="font-size:0.75rem; color:var(--color-text-muted);">${detail.description}</div>
              </div>
            </div>
            <div class="${badgeClass}" style="${completed ? '' : current ? '' : 'background:var(--color-surface); color:var(--color-text-muted); border:1px solid var(--color-border);'}">
              ${badgeText}
            </div>
          </summary>
          <div style="padding:0.75rem; border:1px solid var(--color-border); border-top:none; border-radius:0 0 var(--radius-md) var(--radius-md); font-size:0.8125rem;">
            <div style="margin-bottom:0.5rem;"><strong>Artifacts produced:</strong></div>
            <ul style="margin:0; padding-left:1.25rem; color:var(--color-text-muted);">
              ${detail.artifacts.map(a => `<li>${escapeHtml(a)}</li>`).join('')}
            </ul>
          </div>
        </details>
      `;
    }).join('');

    stepsList.innerHTML = stepsHtml;
  }

  retryBtn.addEventListener('click', async () => {
    retryBtn.disabled = true;
    retryBtn.textContent = 'Retrying…';
    try {
      await retryVideo(videoId);
      await loadVideo();
    } catch (err) {
      alert(`Failed to retry: ${(err as Error).message}`);
      retryBtn.disabled = false;
      retryBtn.textContent = 'Retry';
    }
  });

  copyShareBtn.addEventListener('click', async () => {
    const shareUrl = `${window.location.origin}/videos/${encodeURIComponent(videoId)}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      shareStatus.textContent = 'Copied to clipboard';
    } catch {
      shareStatus.textContent = shareUrl;
    }
    setTimeout(() => {
      shareStatus.textContent = '';
    }, 2500);
  });

  cancelBtn.addEventListener('click', async () => {
    if (!confirm('Cancel this video? Any completed steps will not be rolled back.')) return;
    cancelBtn.disabled = true;
    cancelBtn.innerHTML = `
      <svg class="spinner" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10" stroke-opacity="0.25"></circle><path d="M12 2a10 10 0 0 1 10 10"></path></svg>
      Cancelling…
    `;
    try {
      await cancelVideo(videoId);
      await loadVideo();
    } catch (err) {
      alert(`Failed to cancel: ${(err as Error).message}`);
      cancelBtn.disabled = false;
      cancelBtn.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>
        Cancel
      `;
    }
  });

  notifyBtn.addEventListener('click', async () => {
    if (!('Notification' in window)) return;
    const permission = Notification.permission;
    if (permission === 'granted') {
      // Already granted, just show a test notification
      new Notification('FacelessPro', {
        body: `You'll be notified when video ${videoId.slice(0, 8)} completes.`,
        icon: '/icon-192.png',
      });
      return;
    }
    if (permission === 'denied') {
      notifyBtn.hidden = true;
      return;
    }
    // Request permission
    const result = await Notification.requestPermission();
    if (result === 'granted') {
      notifyBtn.classList.add('btn-primary');
      notifyBtn.classList.remove('btn-secondary');
      notifyBtn.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>
        Notifications On
      `;
      new Notification('FacelessPro', {
        body: `You'll be notified when video ${videoId.slice(0, 8)} completes.`,
        icon: '/icon-192.png',
      });
    }
  });

  // Listen for completion to send notification if permission granted
  const checkForCompletion = (video: Video): void => {
    if (video.status === 'completed' || video.status === 'failed') {
      if (Notification.permission === 'granted') {
        new Notification(
          video.status === 'completed' ? 'Video Ready' : 'Video Failed',
          {
            body: video.status === 'completed'
              ? `Your video ${video.id.slice(0, 8)} is ready!`
              : `Video ${video.id.slice(0, 8)} failed: ${video.error?.message ?? 'unknown error'}`,
            icon: '/icon-192.png',
            tag: `facelesspro-${video.id}`,
          },
        );
      }
    }
  };

  // Wire up nav.
  bindChrome(container);

  await loadVideo();

  return container;
}
