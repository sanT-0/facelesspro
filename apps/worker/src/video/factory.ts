/** `VIDEO=luma,pollinations,procedural-video` → an ordered video chain. */

import type { VideoAdapter } from '@facelesspro/contracts';

import type { VideoFn, VideoPort } from '../ports/video';
import { createVideoChain } from './chain';
import { createProceduralVideoAdapter } from './procedural';

export interface VideoFactoryOptions {
  /** Defaults to `process.env`; injected so tests never read the real environment. */
  readonly env?: Record<string, string | undefined>;
  /** Defaults to `console.warn`. */
  readonly logger?: (message: string) => void;
}

type Env = Record<string, string | undefined>;
type Creator = (env: Env, options: VideoFactoryOptions) => VideoPort;

const CREATORS: Record<string, Creator> = {
  'procedural-video': () => createProceduralVideoAdapter(),
};

const isAdapter = (name: string): name is VideoAdapter => Object.hasOwn(CREATORS, name);

/** Build the configured chain, retaining the procedural renderer as zero-config recovery. */
export function createVideoChainFromEnv(options: VideoFactoryOptions = {}): VideoFn {
  const env = options.env ?? process.env;
  const logger = options.logger ?? ((message: string) => console.warn(message));
  const requested = (env.VIDEO ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);

  if (requested.length === 0) {
    logger('VIDEO is not set; using the procedural video adapter only');
    return createVideoChain([createProceduralVideoAdapter()]);
  }

  const adapters: VideoPort[] = [];
  const seen = new Set<VideoAdapter>();
  for (const name of requested) {
    if (!isAdapter(name)) {
      logger(`VIDEO names an unknown adapter "${name}"; ignoring it`);
      continue;
    }
    if (seen.has(name)) {
      logger(`VIDEO names duplicate adapter "${name}"; ignoring the duplicate`);
      continue;
    }
    seen.add(name);
    try {
      const creator = CREATORS[name];
      if (!creator) {
        logger(`VIDEO adapter "${name}" has no creator; ignoring it`);
        continue;
      }
      adapters.push(creator(env, options));
    } catch (error) {
      logger(
        `VIDEO adapter "${name}" is not available: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (adapters.length === 0) {
    logger('no configured VIDEO adapter is available; using the procedural video adapter');
    return createVideoChain([createProceduralVideoAdapter()]);
  }
  return createVideoChain(adapters);
}