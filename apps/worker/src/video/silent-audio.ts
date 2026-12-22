/** Generate a silent audio file for video-only clips. */

import { resolveStorageKey, dataDir, ensureParentPath } from '../art-style/storage';
import { spawn } from 'node:child_process';

let cachedSilentAudioPath: string | null = null;

export async function getSilentAudioPath(durationSec: number, sampleRate = 48000): Promise<string> {
  if (cachedSilentAudioPath) {
    return cachedSilentAudioPath;
  }

  const key = `uploads/silent-${sampleRate}hz.aac`;
  const path = resolveStorageKey(dataDir(), key);
  await ensureParentPath(path);

  // Use ffmpeg to generate a silent AAC file
  await new Promise<void>((resolve, reject) => {
    const child = spawn('ffmpeg', [
      '-y',
      '-f', 'lavfi',
      '-i', `anullsrc=r=${sampleRate}:cl=stereo`,
      '-t', String(durationSec),
      '-c:a', 'aac',
      '-b:a', '128k',
      path,
    ]);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg silent audio generation failed with code ${code}`));
    });
    child.on('error', reject);
  });

  cachedSilentAudioPath = path;
  return path;
}