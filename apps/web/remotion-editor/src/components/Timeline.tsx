/**
 * Timeline component for the Remotion editor.
 * Renders the video/audio/subtitle tracks with draggable clips.
 */

import React, { useRef, useEffect, useState } from "react";
import { EditorClip } from "../types";

interface TimelineProps {
  clips: EditorClip[];
  selectedClipId: string | null;
  playheadTime: number;
  duration: number;
  zoomLevel: number;
  onSelectClip: (clipId: string | null) => void;
  onMoveClip: (clipId: string, newStartTime: number) => void;
  onTrimClip: (clipId: string, newStartTime: number, newEndTime: number) => void;
  onPlayheadChange: (time: number) => void;
  onRegenerateClip: (clipId: string, prompt?: string) => Promise<void>;
}

const TRACK_HEIGHT = 80;
const TIME_RULER_HEIGHT = 30;
const MIN_CLIP_WIDTH = 20;

function formatTime(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

interface ClipComponentProps {
  clip: EditorClip;
  pixelsPerSecond: number;
  trackHeight: number;
  trackColor: string;
  isSelected: boolean;
  onSelect: (clipId: string | null) => void;
  onMoveStart: (e: React.MouseEvent, clip: EditorClip) => void;
  onTrimStart: (e: React.MouseEvent, clip: EditorClip, edge: "left" | "right") => void;
  onContextMenu: (e: React.MouseEvent, clipId: string) => void;
}

function ClipComponent({
  clip,
  pixelsPerSecond,
  trackHeight,
  trackColor,
  isSelected,
  onSelect,
  onMoveStart,
  onTrimStart,
  onContextMenu,
}: ClipComponentProps) {
  const clipRef = useRef<HTMLDivElement>(null);

  const x = clip.startTime * pixelsPerSecond;
  const width = Math.max(MIN_CLIP_WIDTH, (clip.endTime - clip.startTime) * pixelsPerSecond);

  const style = {
    position: "absolute" as const,
    left: `${x}px`,
    top: "4px",
    width: `${width}px`,
    height: `${trackHeight - 12}px`,
    background: trackColor,
    border: isSelected ? "2px solid #fff" : "1px solid transparent",
    borderRadius: "4px",
    cursor: "grab",
    opacity: 0.9,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "0 8px",
    color: "#000",
    fontSize: "11px",
    fontWeight: 500,
    overflow: "hidden",
    whiteSpace: "nowrap" as const,
    textOverflow: "ellipsis",
    userSelect: "none" as const,
    zIndex: isSelected ? 10 : 1,
    boxShadow: "0 2px 4px rgba(0,0,0,0.3)",
    transition: "box-shadow 0.1s",
  };

  const leftHandleStyle = {
    position: "absolute" as const,
    left: "-4px",
    top: "50%",
    transform: "translateY(-50%)",
    width: "8px",
    height: "8px",
    background: "#fff",
    borderRadius: "50%",
    cursor: "ew-resize",
    border: "1px solid #333",
    zIndex: 20,
    opacity: isSelected ? 1 : 0,
    transition: "opacity 0.1s",
  };

  const rightHandleStyle = {
    position: "absolute" as const,
    right: "-4px",
    top: "50%",
    transform: "translateY(-50%)",
    width: "8px",
    height: "8px",
    background: "#fff",
    borderRadius: "50%",
    cursor: "ew-resize",
    border: "1px solid #333",
    zIndex: 20,
    opacity: isSelected ? 1 : 0,
    transition: "opacity 0.1s",
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    onSelect(clip.id);
    onMoveStart(e, clip);
  };

  const handleTrimMouseDown = (e: React.MouseEvent, edge: "left" | "right") => {
    e.preventDefault();
    e.stopPropagation();
    onTrimStart(e, clip, edge);
  };

  return (
    <div
      ref={clipRef}
      style={style}
      onMouseDown={handleMouseDown}
      onContextMenu={(e) => onContextMenu(e, clip.id)}
    >
      <span>{clip.clip.name}</span>
      <div style={leftHandleStyle} onMouseDown={(e) => handleTrimMouseDown(e, "left")} />
      <div style={rightHandleStyle} onMouseDown={(e) => handleTrimMouseDown(e, "right")} />
    </div>
  );
}

export function TimelineComponent({
  clips,
  selectedClipId,
  playheadTime,
  duration,
  zoomLevel,
  onSelectClip,
  onMoveClip,
  onTrimClip,
  onPlayheadChange,
  onRegenerateClip,
}: TimelineProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const [isDraggingPlayhead, setIsDraggingPlayhead] = useState(false);
  const [draggingClip, setDraggingClip] = useState<{ clipId: string; startX: number; clipStartTime: number } | null>(null);
  const [trimmingClip, setTrimmingClip] = useState<{ clipId: string; edge: "left" | "right"; startX: number } | null>(null);
  const [contextMenu, setContextMenu] = useState<{ clipId: string; x: number; y: number } | null>(null);

  const pixelsPerSecond = 100 * zoomLevel;
  const totalWidth = duration * pixelsPerSecond + 200;

  const handleRulerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = rulerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = e.clientX - rect.left;
    const time = Math.max(0, x / pixelsPerSecond);
    onPlayheadChange(time);
  };

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const x = e.clientX - rect.left;

      if (isDraggingPlayhead) {
        const time = Math.max(0, Math.min(x / pixelsPerSecond, duration));
        onPlayheadChange(time);
        return;
      }

      if (draggingClip) {
        const deltaX = e.clientX - draggingClip.startX;
        const deltaTime = deltaX / pixelsPerSecond;
        const newStartTime = Math.max(0, draggingClip.clipStartTime + deltaTime);
        onMoveClip(draggingClip.clipId, newStartTime);
        return;
      }

      if (trimmingClip) {
        const deltaX = e.clientX - trimmingClip.startX;
        const deltaTime = deltaX / pixelsPerSecond;
        const clip = clips.find((c) => c.id === trimmingClip.clipId);
        if (clip) {
          if (trimmingClip.edge === "left") {
            const newStartTime = Math.max(0, clip.startTime + deltaTime);
            const newEndTime = clip.endTime;
            if (newEndTime - newStartTime > 0.1) {
              onTrimClip(trimmingClip.clipId, newStartTime, newEndTime);
            }
          } else {
            const newEndTime = Math.min(duration, clip.endTime + deltaTime);
            const newStartTime = clip.startTime;
            if (newEndTime - newStartTime > 0.1) {
              onTrimClip(trimmingClip.clipId, newStartTime, newEndTime);
            }
          }
        }
      }
    };

    const handleMouseUp = () => {
      setIsDraggingPlayhead(false);
      setDraggingClip(null);
      setTrimmingClip(null);
      setContextMenu(null);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [clips, onMoveClip, onTrimClip, onPlayheadChange, pixelsPerSecond, duration]);

  const renderRuler = () => {
    const marks: React.ReactNode[] = [];
    const step = Math.max(1, Math.ceil(100 / pixelsPerSecond));
    for (let t = 0; t <= duration; t += step) {
      marks.push(
        <div
          key={t}
          className="time-mark"
          style={{
            position: "absolute",
            left: `${t * pixelsPerSecond}px`,
            top: 0,
            bottom: 0,
            width: "1px",
            background: "#666",
          }}
        />
      );
      marks.push(
        <div
          key={`label-${t}`}
          className="time-label"
          style={{
            position: "absolute",
            left: `${t * pixelsPerSecond + 4}px`,
            top: "2px",
            fontSize: "10px",
            color: "#999",
            whiteSpace: "nowrap",
          }}
        >
          {formatTime(t)}
        </div>
      );
    }
    return marks;
  };

  const handlePlayheadMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    setIsDraggingPlayhead(true);
  };

  const handleClipMouseDown = (e: React.MouseEvent, clip: EditorClip) => {
    e.preventDefault();
    e.stopPropagation();
    setDraggingClip({ clipId: clip.id, startX: e.clientX, clipStartTime: clip.startTime });
  };

  const handleTrimMouseDown = (e: React.MouseEvent, clip: EditorClip, edge: "left" | "right") => {
    e.preventDefault();
    e.stopPropagation();
    setTrimmingClip({ clipId: clip.id, edge, startX: e.clientX });
  };

  const handleContextMenu = (e: React.MouseEvent, clipId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setContextMenu({
      clipId,
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    });
  };

  const handleRegenerate = async () => {
    if (!contextMenu) return;
    const clip = clips.find(c => c.id === contextMenu.clipId);
    if (!clip) return;

    let sceneIdx = -1;
    if (clip.trackKind === "Video") {
      const videoClips = clips.filter(c => c.trackKind === "Video");
      const clipIdx = videoClips.findIndex(c => c.id === contextMenu.clipId);
      sceneIdx = clipIdx;
    }

    if (sceneIdx < 0) return;

    const prompt = window.prompt("Enter regeneration prompt (optional):");
    if (prompt === null) return;

    setContextMenu(null);
    try {
      await onRegenerateClip(contextMenu.clipId, prompt || undefined);
    } catch (err) {
      alert(`Regeneration failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleContextMenuClose = () => {
    setContextMenu(null);
  };

  const contextMenuOverlay = contextMenu ? (
    <div
      style={{
        position: "fixed",
        left: contextMenu.x,
        top: contextMenu.y,
        zIndex: 1000,
        background: "#222",
        border: "1px solid #444",
        borderRadius: "4px",
        boxShadow: "0 4px 12px rgba(0,0,0,0.3)",
        padding: "8px",
        minWidth: "160px",
      }}
      onClick={handleContextMenuClose}
    >
      <div
        style={{
          padding: "8px 12px",
          cursor: "pointer",
          color: "#fff",
          fontSize: "13px",
        }}
        onClick={handleRegenerate}
      >
        Regenerate
      </div>
      <div
        style={{
          padding: "8px 12px",
          cursor: "pointer",
          color: "#aaa",
          fontSize: "13px",
          borderTop: "1px solid #333",
        }}
        onClick={handleContextMenuClose}
      >
        Close
      </div>
    </div>
  ) : null;

  return (
    <>
      <div
        ref={containerRef}
        className="timeline-container"
        style={{
          position: "relative",
          width: `${totalWidth}px`,
          minWidth: "100%",
          height: `${TIME_RULER_HEIGHT + 3 * TRACK_HEIGHT}px`,
          background: "#1a1a1a",
          border: "1px solid #333",
          borderRadius: "8px",
          overflow: "hidden",
          fontFamily: "system-ui, sans-serif",
        }}
      >
        <div
          ref={rulerRef}
          className="time-ruler"
          onClick={handleRulerClick}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: `${TIME_RULER_HEIGHT}px`,
            background: "#111",
            borderBottom: "1px solid #333",
            cursor: "pointer",
            userSelect: "none",
          }}
        >
          <div
            className="time-ruler-content"
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
            }}
          >
            {renderRuler()}
            <div
              className="playhead"
              onMouseDown={handlePlayheadMouseDown}
              style={{
                position: "absolute",
                left: `${playheadTime * pixelsPerSecond}px`,
                top: 0,
                bottom: 0,
                width: "2px",
                background: "#00d4ff",
                boxShadow: "0 0 8px #00d4ff",
                zIndex: 100,
                cursor: "ew-resize",
              }}
            >
              <div
                className="playhead-handle"
                style={{
                  position: "absolute",
                  top: "-4px",
                  left: "-4px",
                  width: "10px",
                  height: "10px",
                  background: "#00d4ff",
                  borderRadius: "50%",
                  border: "2px solid #111",
                }}
              />
              <div
                className="playhead-time"
                style={{
                  position: "absolute",
                  top: "-20px",
                  left: "50%",
                  transform: "translateX(-50%)",
                  fontSize: "10px",
                  color: "#00d4ff",
                  background: "#111",
                  padding: "2px 6px",
                  borderRadius: "4px",
                  whiteSpace: "nowrap",
                  border: "1px solid #333",
                }}
              >
                {formatTime(playheadTime)}
              </div>
            </div>
          </div>
        </div>

        <div className="tracks" style={{ position: "absolute", top: TIME_RULER_HEIGHT, left: 0, right: 0, bottom: 0 }}>
          <div
            className="track video-track"
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              height: `${TRACK_HEIGHT}px`,
              borderBottom: "1px solid #333",
              background: "rgba(0,0,0,0.2)",
            }}
          >
            <div
              className="track-label"
              style={{
                position: "absolute",
                left: "4px",
                top: "4px",
                fontSize: "11px",
                fontWeight: 600,
                color: "#aaa",
                textTransform: "uppercase",
                zIndex: 10,
              }}
            >
              Video
            </div>
            {clips
              .filter((c) => c.trackKind === "Video")
              .map((clip) => (
                <ClipComponent
                  key={clip.id}
                  clip={clip}
                  pixelsPerSecond={pixelsPerSecond}
                  trackHeight={TRACK_HEIGHT}
                  trackColor="#4ade80"
                  isSelected={selectedClipId === clip.id}
                  onSelect={onSelectClip}
                  onMoveStart={handleClipMouseDown}
                  onTrimStart={handleTrimMouseDown}
                  onContextMenu={handleContextMenu}
                />
              ))}
          </div>

          <div
            className="track audio-track"
            style={{
              position: "absolute",
              top: TRACK_HEIGHT,
              left: 0,
              right: 0,
              height: `${TRACK_HEIGHT}px`,
              borderBottom: "1px solid #333",
              background: "rgba(0,0,0,0.2)",
            }}
          >
            <div
              className="track-label"
              style={{
                position: "absolute",
                left: "4px",
                top: "4px",
                fontSize: "11px",
                fontWeight: 600,
                color: "#aaa",
                textTransform: "uppercase",
                zIndex: 10,
              }}
            >
              Audio
            </div>
            {clips
              .filter((c) => c.trackKind === "Audio")
              .map((clip) => (
                <ClipComponent
                  key={clip.id}
                  clip={clip}
                  pixelsPerSecond={pixelsPerSecond}
                  trackHeight={TRACK_HEIGHT}
                  trackColor="#f472b6"
                  isSelected={selectedClipId === clip.id}
                  onSelect={onSelectClip}
                  onMoveStart={handleClipMouseDown}
                  onTrimStart={handleTrimMouseDown}
                  onContextMenu={handleContextMenu}
                />
              ))}
          </div>

          <div
            className="track subtitle-track"
            style={{
              position: "absolute",
              top: 2 * TRACK_HEIGHT,
              left: 0,
              right: 0,
              height: `${TRACK_HEIGHT}px`,
              background: "rgba(0,0,0,0.2)",
            }}
          >
            <div
              className="track-label"
              style={{
                position: "absolute",
                left: "4px",
                top: "4px",
                fontSize: "11px",
                fontWeight: 600,
                color: "#aaa",
                textTransform: "uppercase",
                zIndex: 10,
              }}
            >
              Subtitles
            </div>
            {clips
              .filter((c) => c.trackKind === "Subtitle")
              .map((clip) => (
                <ClipComponent
                  key={clip.id}
                  clip={clip}
                  pixelsPerSecond={pixelsPerSecond}
                  trackHeight={TRACK_HEIGHT}
                  trackColor="#fbbf24"
                  isSelected={selectedClipId === clip.id}
                  onSelect={onSelectClip}
                  onMoveStart={handleClipMouseDown}
                  onTrimStart={handleTrimMouseDown}
                  onContextMenu={handleContextMenu}
                />
              ))}
          </div>
        </div>
      </div>
      {contextMenuOverlay}
    </>
  );
}