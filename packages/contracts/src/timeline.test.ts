import { describe, expect, it } from 'vitest';

import {
  msRangeToTimeRange,
  msToRationalTime,
  otioTimelineSchema,
  safeParseOtioTimeline,
} from './timeline';

const RATE = 30;
const KEY = 'ws/22222222-2222-4222-8222-222222222222/videos/11111111-1111-4111-8111-111111111111';

function clip(name: string, startMs: number, endMs: number) {
  return {
    name,
    source_range: msRangeToTimeRange(startMs, endMs, RATE),
    media_reference: { external_url: `${KEY}/frames/${name}.png` },
  };
}

function timeline(overrides: Record<string, unknown> = {}) {
  return {
    OTIO_SCHEMA: 'Timeline.1',
    name: 'Test timeline',
    global_start_time: msToRationalTime(0, RATE),
    duration: msToRationalTime(4000, RATE),
    tracks: [
      {
        name: 'Video',
        kind: 'Video',
        children: [clip('0001', 0, 2000), clip('0002', 2000, 4000)],
      },
      {
        name: 'Audio',
        kind: 'Audio',
        children: [
          {
            name: 'Narration',
            source_range: msRangeToTimeRange(0, 4000, RATE),
            media_reference: { external_url: `${KEY}/audio/master.mp3` },
          },
        ],
      },
    ],
    ...overrides,
  };
}

describe('otioTimelineSchema', () => {
  it('accepts a contiguous timeline with one Video and one Audio track', () => {
    const parsed = otioTimelineSchema.safeParse(timeline());
    expect(parsed.success).toBe(true);
  });

  it('accepts an optional Subtitle track', () => {
    const withSubtitle = timeline();
    const parsed = safeParseOtioTimeline({
      ...withSubtitle,
      tracks: [
        ...withSubtitle.tracks,
        {
          name: 'Subtitles',
          kind: 'Subtitle',
          children: [clip('captions', 0, 4000)],
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects unknown keys at the root and on clips', () => {
    expect(otioTimelineSchema.safeParse(timeline({ extra: true })).success).toBe(false);
    const base = timeline();
    const badClip = {
      ...base,
      tracks: base.tracks.map((track, trackIndex) =>
        trackIndex === 0
          ? {
              ...track,
              children: track.children.map((child, childIndex) =>
                childIndex === 0 ? { ...child, unknown: 1 } : child,
              ),
            }
          : track,
      ),
    };
    expect(otioTimelineSchema.safeParse(badClip).success).toBe(false);
  });

  it('requires exactly one Video track and one Audio track', () => {
    const base = timeline();
    expect(
      otioTimelineSchema.safeParse({
        ...base,
        tracks: [base.tracks[0]],
      }).success,
    ).toBe(false);
    expect(
      otioTimelineSchema.safeParse({
        ...base,
        tracks: [base.tracks[0], base.tracks[0], base.tracks[1]],
      }).success,
    ).toBe(false);
    expect(
      otioTimelineSchema.safeParse({
        ...base,
        tracks: [base.tracks[0], base.tracks[1], base.tracks[1]],
      }).success,
    ).toBe(false);
  });

  it('rejects non-contiguous video source ranges', () => {
    const base = timeline();
    base.tracks[0]!.children[1] = clip('0002', 2500, 4500);
    base.tracks[0]!.children[0] = {
      ...base.tracks[0]!.children[0]!,
      source_range: msRangeToTimeRange(0, 2500, RATE),
    };
    const parsed = otioTimelineSchema.safeParse({
      ...base,
      duration: msToRationalTime(4500, RATE),
    });
    // 0-2500 then 2500-4500 is contiguous; shifting only the second start breaks it.
    expect(parsed.success).toBe(true);

    const gap = timeline();
    gap.tracks[0]!.children[1] = clip('0002', 2500, 4000);
    expect(otioTimelineSchema.safeParse(gap).success).toBe(false);
  });

  it('rejects video ranges that do not sum to the timeline duration', () => {
    const base = timeline({ duration: msToRationalTime(5000, RATE) });
    expect(otioTimelineSchema.safeParse(base).success).toBe(false);
  });

  it('rejects non-positive timeline duration', () => {
    const base = timeline({ duration: msToRationalTime(0, RATE) });
    expect(otioTimelineSchema.safeParse(base).success).toBe(false);
  });
});
