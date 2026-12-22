/**
 * OTIO (OpenTimelineIO) timeline contract.
 *
 * We store a subset of OTIO `Timeline.1` in `video.timeline` JSONB.
 * The schema validates the structure we produce and consume.
 * Full OTIO spec: https://opentimelineio.readthedocs.io/
 */

import { z } from 'zod';

/** OTIO rational time (numerator/denominator). */
export const otioRationalTimeSchema = z.strictObject({
  value: z.number(),
  rate: z.number().positive(),
});

/** OTIO time range. */
export const otioTimeRangeSchema = z.strictObject({
  start_time: otioRationalTimeSchema,
  duration: otioRationalTimeSchema,
});

/** OTIO media reference (storage key or URL to our stored asset). */
export const otioMediaReferenceSchema = z.strictObject({
  external_url: z.string().min(1),
  /** Optional: expected duration for validation. */
  available_range: otioTimeRangeSchema.optional(),
});

/** OTIO clip (a segment on a track). */
export const otioClipSchema = z.strictObject({
  name: z.string().min(1),
  source_range: otioTimeRangeSchema,
  media_reference: otioMediaReferenceSchema,
  metadata: z.record(z.string(), z.unknown()).optional(),
});

/** OTIO track kinds we use. */
export const otioTrackKindSchema = z.enum(['Video', 'Audio', 'Subtitle']);

/** OTIO track. */
export const otioTrackSchema = z.strictObject({
  name: z.string().min(1),
  kind: otioTrackKindSchema,
  children: z.array(otioClipSchema).min(1),
});

function seconds(time: z.infer<typeof otioRationalTimeSchema>): number {
  return time.value / time.rate;
}

const RATIONAL_EPSILON = 1e-6;

/** OTIO timeline (our stored shape). */
export const otioTimelineSchema = z
  .strictObject({
    OTIO_SCHEMA: z.literal('Timeline.1'),
    name: z.string().min(1),
    global_start_time: otioRationalTimeSchema,
    duration: otioRationalTimeSchema,
    tracks: z.array(otioTrackSchema).min(1),
  })
  .superRefine((timeline, ctx) => {
    const total = seconds(timeline.duration);
    if (total <= 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['duration'],
        message: 'timeline duration must be positive',
      });
    }
    if (seconds(timeline.global_start_time) < 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['global_start_time'],
        message: 'global_start_time must not be negative',
      });
    }

    const videoTracks = timeline.tracks.flatMap((track, index) =>
      track.kind === 'Video' ? [index] : [],
    );
    const audioTracks = timeline.tracks.flatMap((track, index) =>
      track.kind === 'Audio' ? [index] : [],
    );
    const subtitleTracks = timeline.tracks.flatMap((track, index) =>
      track.kind === 'Subtitle' ? [index] : [],
    );
    if (videoTracks.length !== 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['tracks'],
        message: 'timeline must have exactly one Video track',
      });
    }
    if (audioTracks.length !== 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['tracks'],
        message: 'timeline must have exactly one Audio track',
      });
    }
    if (subtitleTracks.length > 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['tracks'],
        message: 'timeline may have at most one Subtitle track',
      });
    }

    // Video children must tile the timeline contiguously from zero.
    for (const trackIndex of videoTracks) {
      const track = timeline.tracks[trackIndex];
      if (track === undefined) continue;
      let cursor = 0;
      track.children.forEach((child, childIndex) => {
        const start = seconds(child.source_range.start_time);
        const duration = seconds(child.source_range.duration);
        if (start < 0 || duration <= 0) {
          ctx.addIssue({
            code: 'custom',
            path: ['tracks', trackIndex, 'children', childIndex, 'source_range'],
            message: 'source_range must start at or after zero with positive duration',
          });
        }
        if (Math.abs(start - cursor) > RATIONAL_EPSILON) {
          ctx.addIssue({
            code: 'custom',
            path: ['tracks', trackIndex, 'children', childIndex, 'source_range', 'start_time'],
            message: 'video source ranges must be contiguous',
          });
        }
        cursor = start + duration;
      });
      if (Math.abs(cursor - total) > RATIONAL_EPSILON) {
        ctx.addIssue({
          code: 'custom',
          path: ['duration'],
          message: 'video source ranges must sum to timeline duration',
        });
      }
    }
  });

/** POST `/v1/videos/:id/timeline` body. */
export const saveTimelineRequestSchema = z.strictObject({
  timeline: otioTimelineSchema,
});
export type SaveTimelineRequest = z.infer<typeof saveTimelineRequestSchema>;

/** Type exports. */
export type OtioRationalTime = z.infer<typeof otioRationalTimeSchema>;
export type OtioTimeRange = z.infer<typeof otioTimeRangeSchema>;
export type OtioMediaReference = z.infer<typeof otioMediaReferenceSchema>;
export type OtioClip = z.infer<typeof otioClipSchema>;
export type OtioTrackKind = z.infer<typeof otioTrackKindSchema>;
export type OtioTrack = z.infer<typeof otioTrackSchema>;
export type OtioTimeline = z.infer<typeof otioTimelineSchema>;
export type Timeline = OtioTimeline;

/**
 * Helper: create a rational time from milliseconds at a given rate.
 */
export function msToRationalTime(ms: number, rate: number = 30000): OtioRationalTime {
  return { value: Math.round((ms * rate) / 1000), rate };
}

/**
 * Helper: create a time range from start/end ms at a given rate.
 */
export function msRangeToTimeRange(
  startMs: number,
  endMs: number,
  rate: number = 30000,
): OtioTimeRange {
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
  return otioTimelineSchema.parse(input) as OtioTimeline;
}

/**
 * Validate an OTIO timeline without throwing.
 */
export function safeParseOtioTimeline(input: unknown):
  | { success: true; data: OtioTimeline }
  | { success: false; error: z.ZodError } {
  return otioTimelineSchema.safeParse(input);
}
