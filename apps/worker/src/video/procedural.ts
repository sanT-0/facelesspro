/** Procedural video adapter — Ken Burns on still images (zero keys, always works). */

import type {
  GeneratedVideo,
  VideoAdapter,
  VideoCapabilities,
  VideoGenerationRequest,
} from '@facelesspro/contracts';
import type { VideoPort } from '../ports/video';
import { createHash } from 'node:crypto';
import { resolveStorageKey, dataDir, ensureParentPath } from '../art-style/storage';
import { writeFile, readFile } from 'node:fs/promises';
import { renderVideo } from '@facelesspro/art';
import { getSilentAudioPath } from './silent-audio';

const NAME: VideoAdapter = 'procedural-video';

export const PROCEDURAL_VIDEO_CAPABILITIES: VideoCapabilities = {
  maxSide: 1920,
  sizes: ['landscape', 'portrait'],
  style: 'profile',
  seed: true,
  maxDurationSec: 30,
};

export function createProceduralVideoAdapter(): VideoPort {
  return {
    name: NAME,
    capabilities: PROCEDURAL_VIDEO_CAPABILITIES,
    async draw(request: VideoGenerationRequest): Promise<GeneratedVideo> {
      // 1. Generate a still image using the procedural image adapter
      const { createProceduralImageAdapter } = await import('../image/procedural');
      const imgAdapter = createProceduralImageAdapter();
      const imgRequest = {
        prompt: request.prompt,
        negativePrompt: request.negativePrompt,
        seed: request.seed,
        size: request.size,
        style: request.style,
      };
      const still = await imgAdapter.draw(imgRequest);

      // 2. Store the still temporarily
      const tempKey = `uploads/${createHash('sha256').update(`${request.prompt}:${request.seed}`).digest('hex').slice(0, 16)}.png`;
      const tempPath = resolveStorageKey(dataDir(), tempKey);
      await ensureParentPath(tempPath);
      await writeFile(tempPath, still.bytes);

      // 3. Render Ken Burns video from the still using the art module
      const outputKey = `uploads/${createHash('sha256').update(`${request.prompt}:${request.seed}:vid`).digest('hex').slice(0, 16)}.mp4`;
      const outputPath = resolveStorageKey(dataDir(), outputKey);
      await ensureParentPath(outputPath);

      // Get a silent audio track for the duration
      const silentAudioPath = await getSilentAudioPath(request.durationSec);

      await renderVideo({
        scenes: [
          {
            imagePath: tempPath,
            durationMs: request.durationSec * 1000,
            motion: 'kenburns-in',
          },
        ],
        audioPath: silentAudioPath,
        outputPath,
        resolution: 1080,
        fps: 30,
        size: request.size,
        format: 'standard',
      });

      // 4. Read the video bytes
      const videoBytes = await readFile(outputPath);

      // 5. Clean up temp files
      await writeFile(tempPath, new Uint8Array(0)).catch(() => {});

      return {
        adapter: NAME,
        degradedFrom: [],
        mimeType: 'video/mp4',
        size: request.size,
        width: still.width,
        height: still.height,
        seed: request.seed,
        durationSec: request.durationSec,
        bytes: videoBytes,
      };
    },
  };
}