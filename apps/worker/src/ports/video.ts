/** Video generation port — one scene prompt in, one validated video clip out. */

import type {
  GeneratedVideo,
  VideoAdapter,
  VideoCapabilities,
  VideoGenerationRequest,
} from '@facelesspro/contracts';

export type { VideoGenerationRequest, GeneratedVideo } from '@facelesspro/contracts';

export interface VideoFn {
  draw(request: VideoGenerationRequest): Promise<GeneratedVideo>;
}

export interface VideoPort extends VideoFn {
  readonly name: VideoAdapter;
  readonly capabilities: VideoCapabilities;
}