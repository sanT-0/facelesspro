/**
 * Timeline API client for the Remotion editor.
 */

import { Timeline } from "../types";

const API_BASE = "/v1";

async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...init.headers as Record<string, string>,
  };

  // Get auth token from localStorage
  const token = localStorage.getItem("facelesspro_token");
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`API ${res.status}: ${errText || res.statusText}`);
  }

  const text = await res.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

export const timelineApi = {
  /**
   * Fetch the OTIO timeline for a video.
   */
  async getTimeline(videoId: string): Promise<Timeline> {
    return apiRequest<Timeline>(`/videos/${encodeURIComponent(videoId)}/timeline`);
  },

  /**
   * Save the edited OTIO timeline.
   */
  async updateTimeline(videoId: string, timeline: Timeline): Promise<void> {
    await apiRequest<{ ok: true }>(`/videos/${encodeURIComponent(videoId)}/timeline`, {
      method: "POST",
      body: JSON.stringify({ timeline }),
    });
  },

  /**
   * Regenerate a specific clip (scene) by calling the redraw endpoint.
   * This triggers a re-generation of the video clip with an optional prompt.
   */
  async regenerateClip(videoId: string, sceneIdx: number, prompt?: string): Promise<void> {
    await apiRequest<void>(`/videos/${encodeURIComponent(videoId)}/scenes/${sceneIdx}/redraw`, {
      method: "POST",
      body: JSON.stringify(prompt ? { prompt } : {}),
    });
  },
};