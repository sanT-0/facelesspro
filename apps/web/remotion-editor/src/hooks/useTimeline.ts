/**
 * Timeline hook for the Remotion editor.
 * Manages timeline state, playhead, playback, and editing operations.
 */

import { useState, useCallback, useEffect, useRef } from "react";
import { Timeline, EditorClip } from "../types";
import { timelineApi } from "../api/timeline";

export interface UseTimelineReturn {
  timeline: Timeline | null;
  clips: EditorClip[];
  selectedClipId: string | null;
  playheadTime: number;
  isPlaying: boolean;
  zoomLevel: number;
  duration: number;
  setTimeline: (timeline: Timeline) => void;
  selectClip: (clipId: string | null) => void;
  setPlayheadTime: (time: number) => void;
  togglePlay: () => void;
  setZoomLevel: (zoom: number) => void;
  moveClip: (clipId: string, newStartTime: number) => void;
  trimClip: (clipId: string, newStartTime: number, newEndTime: number) => void;
  saveTimeline: () => Promise<void>;
  regenerateClip: (clipId: string, prompt?: string) => Promise<void>;
}

/** Convert RationalTime to seconds. */
function rtToSec(rt: { value: number; rate: number }): number {
  return rt.value / rt.rate;
}

function secToRt(seconds: number, rate: number): { value: number; rate: number } {
  return { value: seconds * rate, rate };
}

/** Generate a unique clip ID. */
function generateClipId(): string {
  return `clip_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

/** Flatten timeline tracks into editor clips with computed positions. */
function flattenTimeline(timeline: Timeline): EditorClip[] {
  const clips: EditorClip[] = [];

  for (const track of timeline.tracks) {
    for (const clip of track.children) {
      const startTime = rtToSec(clip.source_range.start_time);
      const clipDuration = rtToSec(clip.source_range.duration);

      clips.push({
        id: generateClipId(),
        trackName: track.name,
        trackKind: track.kind,
        clip,
        startTime,
        endTime: startTime + clipDuration,
      });
    }
  }

  return clips;
}

export function useTimeline(videoId: string): UseTimelineReturn {
  const [timeline, setTimelineState] = useState<Timeline | null>(null);
  const [clips, setClips] = useState<EditorClip[]>([]);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [playheadTime, setPlayheadTimeState] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [zoomLevel, setZoomLevelState] = useState(1);
  const animationRef = useRef<number | null>(null);
  const lastTimeRef = useRef<number>(performance.now());

  // Update clips when timeline changes
  useEffect(() => {
    if (timeline) {
      setClips(flattenTimeline(timeline));
    }
  }, [timeline]);

  // Playback loop
  useEffect(() => {
    if (!isPlaying) return;

    const animate = (now: number) => {
      const dt = (now - lastTimeRef.current) / 1000;
      lastTimeRef.current = now;

      setPlayheadTimeState((prev) => {
        const total = clips.length > 0 ? Math.max(...clips.map((c) => c.endTime)) : 0;
        const next = prev + dt;
        return next >= total ? 0 : next;
      });

      animationRef.current = requestAnimationFrame(animate);
    };

    animationRef.current = requestAnimationFrame(animate);
    lastTimeRef.current = performance.now();

    return () => {
      if (animationRef.current) cancelAnimationFrame(animationRef.current);
    };
  }, [isPlaying, clips]);

  const setTimeline = useCallback((newTimeline: Timeline) => {
    setTimelineState(newTimeline);
  }, []);

  const selectClip = useCallback((clipId: string | null) => {
    setSelectedClipId(clipId);
  }, []);

  const setPlayheadTime = useCallback((time: number) => {
    setPlayheadTimeState(time);
    lastTimeRef.current = performance.now();
  }, []);

  const togglePlay = useCallback(() => {
    setIsPlaying((prev) => {
      if (!prev) lastTimeRef.current = performance.now();
      return !prev;
    });
  }, []);

  const setZoomLevel = useCallback((zoom: number) => {
    setZoomLevelState(Math.max(0.1, Math.min(10, zoom)));
  }, []);

  const moveClip = useCallback((clipId: string, newStartTime: number) => {
    setClips((prev) =>
      prev.map((clip) =>
        clip.id === clipId
          ? {
              ...clip,
              startTime: newStartTime,
              endTime: newStartTime + (clip.endTime - clip.startTime),
            }
          : clip,
      ),
    );
  }, []);

  const trimClip = useCallback((clipId: string, newStartTime: number, newEndTime: number) => {
    setClips((prev) =>
      prev.map((clip) =>
        clip.id === clipId ? { ...clip, startTime: newStartTime, endTime: newEndTime } : clip,
      ),
    );
  }, []);

  const saveTimeline = useCallback(async () => {
    if (!timeline) return;
    const rate = timeline.duration.rate;
    const tracks = timeline.tracks.map((track) => {
      const edited = clips
        .filter((clip) => clip.trackName === track.name && clip.trackKind === track.kind)
        .sort((a, b) => a.startTime - b.startTime);
      if (edited.length === 0) return track;
      let cursor = 0;
      const children = edited.map((clip) => {
        const duration = Math.max(0.1, clip.endTime - clip.startTime);
        // Video children tile the timeline contiguously; other tracks keep their start.
        const start = track.kind === "Video" ? cursor : Math.max(0, clip.startTime);
        cursor += duration;
        return {
          ...clip.clip,
          source_range: {
            start_time: secToRt(start, rate),
            duration: secToRt(duration, rate),
          },
        };
      });
      return { ...track, children };
    });
    const videoClips = clips.filter((clip) => clip.trackKind === "Video");
    const totalSeconds =
      videoClips.length > 0
        ? videoClips.reduce((sum, clip) => sum + Math.max(0.1, clip.endTime - clip.startTime), 0)
        : rtToSec(timeline.duration);
    const nextTimeline: Timeline = {
      ...timeline,
      duration: secToRt(totalSeconds, rate),
      tracks,
    };
    await timelineApi.updateTimeline(videoId, nextTimeline);
    setTimelineState(nextTimeline);
  }, [clips, timeline, videoId]);

  const regenerateClip = useCallback(
    async (clipId: string, prompt?: string) => {
      const clip = clips.find((c) => c.id === clipId);
      if (!clip) return;

      const sceneIdx =
        clip.trackKind === "Video"
          ? clips.filter((c) => c.trackKind === "Video").findIndex((c) => c.id === clipId)
          : -1;
      if (sceneIdx < 0) {
        throw new Error("Clip not found in video track");
      }

      await timelineApi.regenerateClip(videoId, sceneIdx, prompt);
      const updatedTimeline = await timelineApi.getTimeline(videoId);
      setTimelineState(updatedTimeline);
    },
    [clips, videoId],
  );

  const duration = clips.length > 0 ? Math.max(...clips.map((c) => c.endTime)) : 0;

  return {
    timeline,
    clips,
    selectedClipId,
    playheadTime,
    isPlaying,
    zoomLevel,
    duration,
    setTimeline,
    selectClip,
    setPlayheadTime,
    togglePlay,
    setZoomLevel,
    moveClip,
    trimClip,
    saveTimeline,
    regenerateClip,
  };
}
