/**
 * Shared chrome for every view: the header, navigation wiring, and the one
 * HTML escaper.
 *
 * Keeping the header here means the signed-in state, the nav and the sign-out
 * action cannot drift between pages.
 */

import { clearAuthToken } from './api';

export interface HeaderOptions {
  /** Path of the page currently rendered, so the nav can mark it. */
  readonly active?: string;
  /** Display name of the signed-in workspace, when known. */
  readonly workspaceName?: string | null;
}

const LINKS: ReadonlyArray<{ path: string; label: string }> = [
  { path: '/', label: 'Home' },
  { path: '/studio', label: 'Create Video' },
  { path: '/keys', label: 'API Keys' },
];

/** Markup for the app header. `active` is a path such as `/studio`. */
export function headerHtml(options: HeaderOptions = {}): string {
  const { active, workspaceName } = options;
  const links = LINKS.map((link) => {
    const current = link.path === active ? ' aria-current="page" class="is-active"' : '';
    return `<a href="#" data-nav="${link.path}"${current}>${link.label}</a>`;
  }).join('');

  const account = workspaceName === undefined || workspaceName === null
    ? '<a href="#" class="nav-key" data-nav="/sign-in">Sign in</a>'
    : `<span class="nav-workspace" title="Signed in">${escapeHtml(workspaceName)}</span>
       <button type="button" class="nav-key nav-signout" data-action="sign-out">Sign out</button>`;

  return `
    <header class="header" role="banner">
      <a href="#" class="brand" data-nav="/" aria-label="FacelessPro Home">
        <span class="brand-mark" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 2L2 7l10 5 10-5-10-5z"></path>
            <path d="M2 17l10 5 10-5"></path>
            <path d="M2 12l10 5 10-5"></path>
          </svg>
        </span>
        <span>FacelessPro</span>
      </a>
      <nav class="nav" aria-label="Main navigation">
        ${links}
        ${account}
      </nav>
    </header>
  `;
}

/** Breadcrumb navigation component. */
export interface BreadcrumbItem {
  label: string;
  path?: string;
}

export function breadcrumbHtml(items: BreadcrumbItem[]): string {
  if (items.length === 0) return '';
  return `
    <nav class="breadcrumb" aria-label="Breadcrumb" style="margin-bottom: 1.5rem;">
      <ol style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; list-style: none; font-size: 0.875rem;">
        ${items.map((item, i) => `
          <li style="display: flex; align-items: center; gap: 0.5rem; color: ${i === items.length - 1 ? 'var(--color-text)' : 'var(--color-text-muted)'};">
            ${item.path ? `<a href="#" data-nav="${item.path}" style="color: inherit; text-decoration: none;">${escapeHtml(item.label)}</a>` : `<span>${escapeHtml(item.label)}</span>`}
            ${i < items.length - 1 ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color: var(--color-text-muted);"><polyline points="9 18 15 12 9 6"></polyline></svg>' : ''}
          </li>
        `).join('')}
      </ol>
    </nav>
  `;
}

/**
 * Wire every `[data-nav]` link in `root`, and the sign-out button when the
 * header rendered one.
 */
export function bindChrome(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>('[data-nav]').forEach((el) => {
    el.addEventListener('click', (event) => {
      event.preventDefault();
      const target = el.getAttribute('data-nav');
      if (target) navigate(target);
    });
  });

  root.querySelectorAll<HTMLElement>('[data-action="sign-out"]').forEach((el) => {
    el.addEventListener('click', () => {
      clearAuthToken();
      navigate('/');
    });
  });
}

/** Simple toast notification system. */
let toastContainer: HTMLElement | null = null;

function ensureToastContainer(): HTMLElement {
  if (!toastContainer) {
    toastContainer = document.createElement('div');
    toastContainer.className = 'toast-container';
    toastContainer.setAttribute('role', 'region');
    toastContainer.setAttribute('aria-label', 'Notifications');
    toastContainer.setAttribute('aria-live', 'polite');
    document.body.appendChild(toastContainer);
  }
  return toastContainer;
}

interface ToastOptions {
  type?: 'success' | 'error' | 'warning' | 'info';
  title: string;
  message?: string;
  duration?: number;
}

/** Show a toast notification. */
export function showToast(options: ToastOptions): void {
  const container = ensureToastContainer();
  const { type = 'info', title, message, duration = 5000 } = options;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.setAttribute('role', 'alert');
  toast.setAttribute('aria-live', 'assertive');

  const icons = {
    success: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 0-5.94-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>`,
    error: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>`,
    warning: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.73 3.86a2 2 0 0 0-3.46 0z"></path><line x1="12" y1="9" x2="12" y2="21"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>`,
    info: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12" y2="8"></line></svg>`,
  };

  const icon = icons[type] || icons.info;

  toast.innerHTML = `
    <div class="toast-content">
      <span class="toast-icon" aria-hidden="true">${icon}</span>
      <div class="toast-message">
        <strong>${escapeHtml(title)}</strong>
        ${message ? `<span>${escapeHtml(message)}</span>` : ''}
      </div>
      <button type="button" class="toast-close" aria-label="Dismiss">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
      </button>
    </div>
  `;

  container.appendChild(toast);

  // Animate in
  requestAnimationFrame(() => {
    toast.style.animation = 'slideInRight 0.3s ease-out';
  });

  // Auto-dismiss
  if (duration && duration > 0) {
    setTimeout(() => {
      toast.style.animation = 'slideInRight 0.2s ease-in reverse';
      setTimeout(() => toast.remove(), 200);
    }, duration);
  }

  // Close button
  toast.querySelector('.toast-close')?.addEventListener('click', () => {
    toast.style.animation = 'slideInRight 0.2s ease-in reverse';
    setTimeout(() => toast.remove(), 200);
  });
}

/** Navigate through the app's router event, so views do not import it. */
export function navigate(path: string): void {
  window.dispatchEvent(new CustomEvent('facelesspro:navigate', { detail: path }));
}

/** Escape untrusted text before putting it in an HTML string. */
export function escapeHtml(text: string): string {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}