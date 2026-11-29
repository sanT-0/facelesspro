/**
 * OTIO (OpenTimelineIO) timeline contract.
 *
 * We store a subset of OTIO `Timeline.1` in `video.timeline` JSONB.
 * The schema validates the structure we produce and consume.
 * Full OTIO spec: https://opentimelineio.readthedocs.io/
 */

import { z } from 'zod';

/** OTIO rational time (numerator/denominator). */
export const otioRationalTimeSchema = z.object({
  value: z.number(),
  rate: z.number().positive(),
});

/** OTIO time range. */
export const otioTimeRangeSchema = z.object({
  start_time: otioRationalTimeSchema,
  duration: otioRationalTimeSchema,
});

/** OTIO media reference (external URL to our stored asset). */
export const otioMediaReferenceSchema = z.object({
  external_url: z.string().url(),
  /** Optional: expected duration for validation. */
  available_range: otioTimeRangeSchema.optional(),
});

/** OTIO clip (a segment on a track). */
export const otioClipSchema = z.object({
  name: z.string(),
  source_range: otioTimeRangeSchema,
  media_reference: otioMediaReferenceSchema,
  metadata: z.record(z.string(), z.unknown()).optional(),
});

/** OTIO track kinds we use. */
export const otioTrackKindSchema = z.enum(['Video', 'Audio', 'Subtitle']);

/** OTIO track. */
export const otioTrackSchema = z.object({
  name: z.string(),
  kind: otioTrackKindSchema,
  children: z.array(otioClipSchema),
});

/** OTIO timeline (our stored shape). */
export const otioTimelineSchema = z.object({
  OTIO_SCHEMA: z.literal('Timeline.1'),
  name: z.string(),
  global_start_time: otioRationalTimeSchema,
  duration: otioRationalTimeSchema,
  tracks: z.array(otioTrackSchema).min(1),
});

/** Type exports. */
export type OtioRationalTime = z.infer<typeof otioRationalTimeSchema>;
export type OtioTimeRange = z.infer<typeof otioTimeRangeSchema>;
export type OtioMediaReference = z.infer<typeof otioMediaReferenceSchema>;
export type OtioClip = z.infer<typeof otioClipSchema>;
export type OtioTrackKind = z.infer<typeof otioTrackKindSchema>;
export type OtioTrack = z.infer<typeof otioTrackSchema>;
export type OtioTimeline = z.infer<typeof otioTimelineSchema>;

/**
 * Helper: create a rational time from milliseconds at a given rate.
 */
export function msToRationalTime(ms: number, rate: number = 30000): OtioRationalTime {
  return { value: Math.round(ms * rate / 1000), rate };
}

/**
 * Helper: create a time range from start/end ms at a given rate.
 */
export function msRangeToTimeRange(startMs: number, endMs: number, rate: number = 30000): z.infer<typeof otioTimeRangeSchema> {
  return {
    start_time: msToRationalTime(startMs, rate),
    duration: msToRationalTime(endMs - startMs, rate),
  };
}

/**
 * Validate and parse an OTIO timeline from unknown input.
 * Throws on invalid input with a ZodError.
 */
export function parseOtioTimeline(input: unknown): OtioTimeline {
  return otioTimelineSchema.parse(input);
}

/**
 * Validate an OTIO timeline without throwing.
 */
export function safeParseOtioTimeline(input: unknown):
  | { success: true; data: OtioTimeline }
  | { success: false; error: z.ZodError } {
  const result = otioTimelineSchema.safeParse(input);
  return result;
}