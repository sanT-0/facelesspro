/**
 * FacelessPro Remotion Editor types.
 * Mirrors the OTIO timeline contract in `@facelesspro/contracts`.
 */

import { z } from "zod";

/** Rational time: value / rate (OTIO's time model). */
export const rationalTimeSchema = z.strictObject({
  value: z.number(),
  rate: z.number().positive(),
});
export type RationalTime = z.infer<typeof rationalTimeSchema>;

/** Time range: start_time + duration. */
export const timeRangeSchema = z.strictObject({
  start_time: rationalTimeSchema,
  duration: rationalTimeSchema,
});
export type TimeRange = z.infer<typeof timeRangeSchema>;

/** Media reference: storage key or URL for the clip's media. */
export const mediaReferenceSchema = z.strictObject({
  external_url: z.string().min(1),
  available_range: timeRangeSchema.optional(),
});
export type MediaReference = z.infer<typeof mediaReferenceSchema>;

/** Clip on a track. */
export const clipSchema = z.strictObject({
  name: z.string().min(1),
  source_range: timeRangeSchema,
  media_reference: mediaReferenceSchema,
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type Clip = z.infer<typeof clipSchema>;

/** Track: ordered list of clips. */
export const trackSchema = z.strictObject({
  name: z.string().min(1),
  kind: z.enum(["Video", "Audio", "Subtitle"]),
  children: z.array(clipSchema).min(1),
});
export type Track = z.infer<typeof trackSchema>;

/** OTIO Timeline (Timeline.1). */
export const timelineSchema = z.strictObject({
  OTIO_SCHEMA: z.literal("Timeline.1"),
  name: z.string().min(1),
  global_start_time: rationalTimeSchema,
  duration: rationalTimeSchema,
  tracks: z.array(trackSchema).min(1),
});
export type Timeline = z.infer<typeof timelineSchema>;

/** Clip metadata for the editor UI. */
export interface EditorClip {
  id: string;
  trackName: string;
  trackKind: "Video" | "Audio" | "Subtitle";
  clip: Clip;
  startTime: number; // seconds, position on timeline
  endTime: number; // seconds
}
