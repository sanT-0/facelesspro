/**
 * Root component for Remotion Studio.
 * Defines all compositions available in the editor.
 */

import React from "react";
import { EditorPage } from "./pages/EditorPage";

export const RemotionRoot: React.FC = () => {
  // Get video ID from URL query parameter
  const urlParams = new URLSearchParams(window.location.search);
  const videoId = urlParams.get("id");

  if (!videoId) {
    return (
      <div style={{ padding: "40px", textAlign: "center", color: "#888", fontFamily: "system-ui, sans-serif" }}>
        <h1>Remotion Editor</h1>
        <p>No video ID provided. Add <code>?id=VIDEO_ID</code> to the URL.</p>
      </div>
    );
  }

  return <EditorPage videoId={videoId} />;
};

export default RemotionRoot;