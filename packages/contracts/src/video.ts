/**
 * Video generation boundary — shared by worker adapters and the scene
 * manifest. Vendors never define this shape: they translate it.
 */

import { z } from 'zod';

import { idSchema, sizeSchema } from './common';
import { MAX_VIDEO_PROMPT_CHARS } from './planner';
import { MAX_STYLE_SEED, styleProfileSchema } from './style-profile';

export const VIDEO_ADAPTERS = [
  'luma',
  'pollinations',
  'procedural-video',
] as const;
export const videoAdapterSchema = z.enum(VIDEO_ADAPTERS);
export type VideoAdapter = z.infer<typeof videoAdapterSchema>;

/** 4K's long edge fits; anything larger is outside the current product. */
export const MAX_VIDEO_OUTPUT_SIDE = 4096;
/** Style negative text plus fixed safety clauses added by create-videos. */
export const MAX_VIDEO_NEGATIVE_PROMPT_CHARS = 1200;

export const videoCapabilitiesSchema = z
  .strictObject({
    maxSide: z.int().min(1).max(MAX_VIDEO_OUTPUT_SIDE),
    sizes: z.array(sizeSchema).min(1),
    style: z.literal('profile'),
    /** Every shipped adapter must accept a deterministic caller-owned seed. */
    seed: z.literal(true),
    /** Maximum clip duration in seconds. */
    maxDurationSec: z.int().min(1).max(30),
  })
  .superRefine((capabilities, ctx) => {
    if (new Set(capabilities.sizes).size !== capabilities.sizes.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['sizes'],
        message: 'video capability sizes must be unique',
      });
    }
  });
export type VideoCapabilities = z.infer<typeof videoCapabilitiesSchema>;

export const videoGenerationRequestSchema = z.strictObject({
  /** Final style-composed scene prompt; adapters must not add vendor prose. */
  prompt: z.string().trim().min(1).max(MAX_VIDEO_PROMPT_CHARS),
  negativePrompt: z.string().trim().min(1).max(MAX_VIDEO_NEGATIVE_PROMPT_CHARS),
  seed: z.int().min(1).max(MAX_STYLE_SEED),
  size: sizeSchema,
  style: styleProfileSchema,
  /** Target duration in seconds for this clip. */
  durationSec: z.number().min(1).max(30),
});
export type VideoGenerationRequest = z.infer<typeof videoGenerationRequestSchema>;

const videoBytesSchema = z
  .instanceof(Uint8Array)
  .refine((bytes) => bytes.byteLength > 0, 'video bytes must not be empty');

export const generatedVideoSchema = z
  .strictObject({
    adapter: videoAdapterSchema,
    /** Adapters the chain tried first, in order. Empty on a direct adapter. */
    degradedFrom: z.array(videoAdapterSchema),
    mimeType: z.literal('video/mp4'),
    size: sizeSchema,
    width: z.int().min(1).max(MAX_VIDEO_OUTPUT_SIDE),
    height: z.int().min(1).max(MAX_VIDEO_OUTPUT_SIDE),
    seed: z.int().min(1).max(MAX_STYLE_SEED),
    /** Actual clip duration in seconds. */
    durationSec: z.number().min(1).max(30),
    bytes: videoBytesSchema,
  })
  .superRefine((video, ctx) => {
    const correctOrientation =
      video.size === 'landscape' ? video.width > video.height : video.height > video.width;
    if (!correctOrientation) {
      ctx.addIssue({
        code: 'custom',
        path: ['width'],
        message: `${video.size} video has incompatible ${video.width}x${video.height} geometry`,
      });
    }
  });
export type GeneratedVideo = z.infer<typeof generatedVideoSchema>;

/**
 * One entry in `clips/manifest.json` (docs/04 §5).
 */
const sceneClipCorrectionSchema = z
  .strictObject({
    deltaE: z.number().min(0),
    maxDeltaE: z.number().min(0),
  })
  .superRefine((correction, ctx) => {
    if (correction.deltaE > correction.maxDeltaE) {
      ctx.addIssue({
        code: 'custom',
        path: ['deltaE'],
        message: 'applied deltaE cannot exceed maxDeltaE',
      });
    }
  });

export const sceneClipManifestSchema = z.strictObject({
  idx: z.int().min(0),
  /** Storage key, not an absolute path. */
  key: z.string().min(1),
  prompt: z.string().trim().min(1).max(MAX_VIDEO_PROMPT_CHARS),
  seed: z.int().min(1).max(MAX_STYLE_SEED),
  adapter: videoAdapterSchema,
  degradedFrom: z.array(videoAdapterSchema),
  width: z.int().min(1).max(MAX_VIDEO_OUTPUT_SIDE),
  height: z.int().min(1).max(MAX_VIDEO_OUTPUT_SIDE),
  bytes: z.int().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** Actual clip duration in seconds. */
  durationSec: z.number().min(1).max(30),
  correction: sceneClipCorrectionSchema,
  consistency: z.strictObject({
    distance: z.number().min(0).max(1).nullable(),
    outlier: z.boolean(),
    regenerated: z.boolean(),
    finalDistance: z.number().min(0).max(1).nullable(),
  }),
});
export type SceneClipManifest = z.infer<typeof sceneClipManifestSchema>;

export const clipManifestSchema = z
  .strictObject({
    version: z.literal(1),
    videoId: idSchema,
    styleId: idSchema,
    size: sizeSchema,
    clips: z.array(sceneClipManifestSchema).min(1),
  })
  .superRefine((manifest, ctx) => {
    const keys = new Set<string>();
    manifest.clips.forEach((clip, index) => {
      if (clip.idx !== index) {
        ctx.addIssue({
          code: 'custom',
          path: ['clips', index, 'idx'],
          message: `clip index must be ${index}`,
        });
      }
      if (keys.has(clip.key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['clips', index, 'key'],
          message: 'clip storage keys must be unique',
        });
      }
      keys.add(clip.key);
    });
  });
export type ClipManifest = z.infer<typeof clipManifestSchema>;