/**
 * Main Editor page for the Remotion editor.
 */

import React, { useEffect, useState } from "react";
import { useTimeline } from "../hooks/useTimeline";
import { TimelineComponent } from "../components/Timeline";
import { timelineApi } from "../api/timeline";

interface EditorPageProps {
  videoId: string;
}

export function EditorPage({ videoId }: EditorPageProps) {
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const {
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
  } = useTimeline(videoId);

  useEffect(() => {
    async function loadTimeline() {
      try {
        setIsLoading(true);
        const timeline = await timelineApi.getTimeline(videoId);
        setTimeline(timeline);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load timeline");
      } finally {
        setIsLoading(false);
      }
    }
    loadTimeline();
  }, [videoId]);

  const handleSave = async () => {
    try {
      await saveTimeline();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save timeline");
    }
  };

  if (isLoading) {
    return (
      <div style={{ padding: "40px", textAlign: "center", color: "#888" }}>
        Loading timeline...
      </div>
    );
  }

  if (error) {
    return (
      <div style={{ padding: "40px", textAlign: "center", color: "#f87171" }}>
        Error: {error}
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh", background: "#0d0d0d", color: "#fff" }}>
      {/* Header */}
      <header style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "12px 24px",
        background: "#111",
        borderBottom: "1px solid #333",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
          <h1 style={{ margin: 0, fontSize: "18px", fontWeight: 600 }}>FacelessPro Editor</h1>
          <span style={{ fontSize: "12px", color: "#888" }}>Video: {videoId.slice(0, 8)}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <button
            onClick={() => setZoomLevel(zoomLevel - 0.2)}
            style={btnStyle}
            title="Zoom Out"
          >
            −
          </button>
          <span style={{ minWidth: "50px", textAlign: "center", fontSize: "13px", color: "#aaa" }}>
            {Math.round(zoomLevel * 100)}%
          </span>
          <button
            onClick={() => setZoomLevel(zoomLevel + 0.2)}
            style={btnStyle}
            title="Zoom In"
          >
            +
          </button>
          <button
            onClick={togglePlay}
            style={{ ...btnStyle, background: isPlaying ? "#ef4444" : "#22c55e" }}
          >
            {isPlaying ? "⏸ Pause" : "▶ Play"}
          </button>
          <button onClick={handleSave} style={{ ...btnStyle, background: "#3b82f6" }}>
            Save Timeline
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main style={{ flex: 1, display: "flex", overflow: "hidden" }}>
        {/* Sidebar */}
        <aside style={{
          width: "320px",
          background: "#111",
          borderRight: "1px solid #333",
          padding: "16px",
          overflow: "auto",
        }}>
          <h3 style={{ margin: "0 0 16px", fontSize: "14px", fontWeight: 600, color: "#aaa" }}>
            Clips ({clips.length})
          </h3>
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {clips.map((clip) => (
              <div
                key={clip.id}
                onClick={() => selectClip(clip.id)}
                style={{
                  padding: "10px 12px",
                  background: "#1a1a1a",
                  border: "1px solid #333",
                  borderRadius: "6px",
                  cursor: "pointer",
                  transition: "border-color 0.1s",
                  borderLeft: `4px solid ${getTrackColor(clip.trackKind)}`,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "4px" }}>
                  <span style={{ fontWeight: 500, fontSize: "13px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {clip.clip.name || clip.id}
                  </span>
                  <span style={{ fontSize: "11px", color: "#888" }}>
                    {clip.trackKind}
                  </span>
                </div>
                <div style={{ fontSize: "11px", color: "#888", display: "flex", gap: "12px" }}>
                  <span>{formatTime(clip.startTime)}</span>
                  <span>→</span>
                  <span>{formatTime(clip.endTime)}</span>
                  <span style={{ color: "#aaa" }}>
                    ({formatTime(clip.endTime - clip.startTime)})
                  </span>
                </div>
              </div>
            ))}
          </div>
        </aside>

        {/* Timeline */}
        <div style={{ flex: 1, padding: "16px", overflow: "auto", background: "#0d0d0d" }}>
          <div style={{ maxWidth: "100%", margin: "0 auto" }}>
            <TimelineComponent
              clips={clips}
              selectedClipId={selectedClipId}
              playheadTime={playheadTime}
              duration={duration}
              zoomLevel={zoomLevel}
              onSelectClip={selectClip}
              onMoveClip={moveClip}
              onTrimClip={trimClip}
              onPlayheadChange={setPlayheadTime}
              onRegenerateClip={regenerateClip}
            />
          </div>
        </div>
      </main>
    </div>
  );
}

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function getTrackColor(kind: string): string {
  switch (kind) {
    case "Video": return "#4ade80";
    case "Audio": return "#f472b6";
    case "Subtitle": return "#fbbf24";
    default: return "#64748b";
  }
}

const btnStyle: React.CSSProperties = {
  padding: "6px 12px",
  fontSize: "12px",
  fontWeight: 500,
  border: "none",
  borderRadius: "4px",
  cursor: "pointer",
  color: "#fff",
  transition: "background 0.1s",
};