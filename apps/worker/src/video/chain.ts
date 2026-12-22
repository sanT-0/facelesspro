/** Video chain — tries each adapter in order until one succeeds. */

import type { VideoFn, VideoPort } from '../ports/video';

export function createVideoChain(adapters: VideoPort[]): VideoFn {
  if (adapters.length === 0) {
    throw new Error('createVideoChain requires at least one adapter');
  }

  return {
    draw: async (request: import('@facelesspro/contracts').VideoGenerationRequest): Promise<import('@facelesspro/contracts').GeneratedVideo> => {
      let lastError: Error | null = null;
      for (const adapter of adapters) {
        try {
          return await adapter.draw(request);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const chainError = new Error(`${adapter.name} failed: ${message}`) as Error & { adapter: import('@facelesspro/contracts').VideoAdapter };
          chainError.adapter = adapter.name;
          lastError = chainError;
        }
      }
      throw lastError ?? new Error('all video adapters failed');
    },
  };
}