/**
 * Remotion Editor entry point.
 */

import React from "react";
import { createRoot } from "react-dom/client";
import { RemotionRoot } from "./Root";
import "../styles.css";

// Get video ID from URL query parameter
const urlParams = new URLSearchParams(window.location.search);
const videoId = urlParams.get("id");

if (!videoId) {
  document.body.innerHTML = `
    <div style="padding: 40px; text-align: center; color: #888; font-family: system-ui, sans-serif;">
      <h1>Remotion Editor</h1>
      <p>No video ID provided. Add <code>?id=VIDEO_ID</code> to the URL.</p>
    </div>
  `;
} else {
  const container = document.getElementById("root");
  if (container) {
    const root = createRoot(container);
    root.render(<RemotionRoot />);
  }
}