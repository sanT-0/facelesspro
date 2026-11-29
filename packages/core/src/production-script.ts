/**
 * Production script → narration + per-section visual direction.
 *
 * A user pasting a "video prompt" (headings, `Visual:` directions, `Voiceover:`
 * blocks, an end-screen CTA) is not handing us a narration script: reading the
 * stage directions aloud is the bug this module fixes.
 *
 * Two shapes are recognised, and both are parsed by scanning markers rather than
 * by splitting lines, because a prompt pasted from a chat window often arrives
 * as one long line with no newlines at all:
 *
 * 1. Markdown sections — `### [0:00–0:30] THE HOOK` … `Visual:` … `Voiceover:`.
 * 2. Scene blocks — `SCENE 2 (0:15–0:40) – DAILY DUTY Visual: … Voiceover: …`
 *    on one line, or with line breaks.
 *
 * The split is deliberately conservative. It only recognises the shape when the
 * text actually contains a `Visual:` marker **and** a `Voiceover:`/`Narration:`
 * marker, so an ordinary script — even one containing the word "visual" — is
 * returned untouched (`null`). Everything after `Voiceover:` up to the next
 * section boundary is narration, with markdown, emoji, end-screen lines and CTA
 * strips removed. The sections keep their labelled `start–end` ranges for
 * callers that want them; scene timings still come from the real speech, never
 * from these labels.
 *
 * Pure: no I/O, no clock, no network.
 */

export interface ProductionSection {
  /** Heading text without the time range, e.g. "THE HOOK"; may be empty. */
  readonly heading: string;
  /** Visual direction for this section, whitespace-collapsed. */
  readonly visual: string;
  /** Only the spoken text; markdown, quotes, emoji and CTA removed. */
  readonly narration: string;
  /** `[m:ss–m:ss]` start in ms, or `null` when the heading had no range. */
  readonly startMs: number | null;
  readonly endMs: number | null;
}

export interface ProductionScript {
  /** The leading `#` heading, when there is one. */
  readonly title: string;
  readonly sections: readonly ProductionSection[];
  /** Sections' narration joined with blank lines — the script to narrate. */
  readonly narration: string;
}

/** `[0:00–0:30]`, `0:00-0:30`, with or without brackets. */
const TIME_RANGE = /^\s*\[?\s*(\d{1,2}):(\d{2})\s*[–—-]\s*(\d{1,2}):(\d{2})\s*\]?\s*(.*)$/u;
/** `(0:15–0:40)` inside a `SCENE n` heading. */
const PAREN_RANGE = /\(\s*(\d{1,2}):(\d{2})\s*[–—-]\s*(\d{1,2}):(\d{2})\s*\)/u;
const MD_HEADING_LINE = /^[ \t]{0,3}#{1,6}[ \t]*(.*)$/u;
const SCENE_LINE = /^(SCENE\s+\d+.*)$/iu;

const VISUAL_MARKER = /\bVisual\s*:/giu;
const VOICE_MARKER = /\b(?:Voiceover|Narration)\s*:/giu;
/** Stage directions that end the spoken part even when they sit mid-line. */
const STOP_MARKER =
  /\[?\s*\b(?:FINAL|END)\s+SCREEN\b\s*\]?|\b(?:IMPORTANT\s+)?INSTRUCTIONS\s*:|\bBACKGROUND\s+MUSIC\s*:|\bSFX\s*:/giu;
/** A new `SCENE n` block starts the next section, with or without a newline. */
const SCENE_MARKER = /\bSCENE\s+\d+\b/giu;
/** A markdown heading at the start of a line starts the next section. */
const LINE_HEADING = /^[ \t]{0,3}#{1,6}[ \t]*/gmu;

interface Marker {
  readonly index: number;
  /** Index just past the marker text (`Visual:` → start of the direction). */
  readonly end: number;
}

interface Heading {
  readonly heading: string;
  readonly startMs: number | null;
  readonly endMs: number | null;
}

const NO_HEADING: Heading = { heading: '', startMs: null, endMs: null };

/** Every match of a global regex, with `lastIndex` reset so calls never leak. */
function markers(pattern: RegExp, text: string): Marker[] {
  const found: Marker[] = [];
  pattern.lastIndex = 0;
  let match = pattern.exec(text);
  while (match !== null) {
    found.push({ index: match.index, end: match.index + match[0].length });
    if (match[0].length === 0) pattern.lastIndex += 1;
    match = pattern.exec(text);
  }
  return found;
}

/**
 * Parse a production script, or return `null` when the text is an ordinary
 * narration script (no `Visual:` + `Voiceover:` pair, or no spoken text).
 */
export function parseProductionScript(text: string): ProductionScript | null {
  if (typeof text !== 'string') throw new TypeError('parseProductionScript expects a string');

  const normalized = text.replace(/\r\n?/gu, '\n');
  const plain = normalized.replace(/\*\*/gu, '');

  const visuals = markers(VISUAL_MARKER, plain);
  const voices = markers(VOICE_MARKER, plain);
  if (visuals.length === 0 || voices.length === 0) return null;

  // Anything that can start the next section, or end the spoken part.
  const boundaries = [
    ...visuals.map((marker) => marker.index),
    ...voices.map((marker) => marker.index),
    ...markers(STOP_MARKER, plain).map((marker) => marker.index),
    ...markers(SCENE_MARKER, plain).map((marker) => marker.index),
    ...markers(LINE_HEADING, plain).map((marker) => marker.index),
  ].sort((a, b) => a - b);

  const nextBoundaryAfter = (from: number): number => {
    for (const boundary of boundaries) if (boundary > from) return boundary;
    return plain.length;
  };

  const sections: ProductionSection[] = [];
  let searchFrom = 0;

  // An opening beat is often written as a bare quoted line before the first
  // labelled block (`"…hook…" SCENE 2 … Visual: … Voiceover: …`). Keep it.
  const firstBoundary = boundaries[0] ?? plain.length;
  const opening = plain.slice(0, firstBoundary);
  if (isQuotedSpeech(opening)) {
    const narration = cleanNarration(opening);
    if (narration.length > 0) {
      sections.push({ heading: '', visual: '', narration, startMs: null, endMs: null });
      searchFrom = firstBoundary;
    }
  }

  for (const voice of voices) {
    if (voice.index < searchFrom) continue;

    const narrationEnd = nextBoundaryAfter(voice.end);
    const narration = cleanNarration(plain.slice(voice.end, narrationEnd));
    if (narration.length > 0) {
      const visual = visuals.findLast(
        (marker) => marker.index < voice.index && marker.index >= searchFrom,
      );
      const headingEnd = visual === undefined ? voice.index : visual.index;
      const parsedHeading = extractHeading(plain.slice(searchFrom, headingEnd));
      const direction =
        visual === undefined ? '' : cleanInline(plain.slice(visual.end, voice.index));
      sections.push({
        heading: parsedHeading.heading,
        visual: direction,
        narration,
        startMs: parsedHeading.startMs,
        endMs: parsedHeading.endMs,
      });
    }
    searchFrom = narrationEnd;
  }

  if (sections.length === 0) return null;

  const filled = withInheritedVisuals(sections);

  return {
    title: extractTitle(plain),
    sections: filled,
    narration: filled.map((section) => section.narration).join('\n\n'),
  };
}

/**
 * A section without its own direction borrows the nearest one, so a quoted
 * opening beat still gets a concrete image instead of a generic prompt.
 */
function withInheritedVisuals(sections: ProductionSection[]): ProductionSection[] {
  const resolved = sections.map((section) => ({ ...section }));
  resolved.forEach((section, index) => {
    if (section.visual.length > 0) return;
    const next = resolved.slice(index + 1).find((candidate) => candidate.visual.length > 0);
    const previous = resolved
      .slice(0, index)
      .reverse()
      .find((candidate) => candidate.visual.length > 0);
    section.visual = next?.visual ?? previous?.visual ?? section.heading;
  });
  return resolved.map((section) => ({
    ...section,
    visual: section.visual.length > 0 ? section.visual : 'a scene from the narration',
  }));
}

/** `"…"`, `“…”` or `'…'` — the shape a bare spoken line takes in a prompt. */
function isQuotedSpeech(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 2) return false;
  const pairs = [
    ['"', '"'],
    ['“', '”'],
    ['„', '“'],
    ["'", "'"],
  ] as const;
  return pairs.some(([open, close]) => trimmed.startsWith(open) && trimmed.endsWith(close));
}

/** A single leading `#` line is the video title. */
function extractTitle(plain: string): string {
  const match = /^[ \t]{0,3}#[ \t]+([^\n]+)/u.exec(plain.replace(/^\s+/u, ''));
  return match === null ? '' : cleanInline(match[1] ?? '');
}

/**
 * The heading that introduces a section: the last markdown heading line, or a
 * `SCENE n …` block that ends the preceding text (which may be one long line).
 */
function extractHeading(pre: string): Heading {
  const trimmed = pre.replace(/\s+$/u, '');
  if (trimmed.length === 0) return NO_HEADING;

  const lines = trimmed.split('\n');
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = (lines[index] ?? '').trim();
    if (line.length === 0) continue;

    const markdown = MD_HEADING_LINE.exec(line);
    if (markdown !== null) return withRange(cleanInline(markdown[1] ?? ''));

    const scene = SCENE_LINE.exec(line);
    if (scene !== null) return withRange(cleanInline(scene[1] ?? ''));

    return NO_HEADING;
  }
  return NO_HEADING;
}

/** Split a heading's `(0:15–0:40)` or `[0:15–0:40]` label off its text. */
function withRange(content: string): Heading {
  const parenthesised = PAREN_RANGE.exec(content);
  if (parenthesised !== null) {
    return {
      heading: stripScenePrefix(cleanInline(content.replace(parenthesised[0], ' '))),
      startMs: toMs(parenthesised[1], parenthesised[2]),
      endMs: toMs(parenthesised[3], parenthesised[4]),
    };
  }

  const bare = TIME_RANGE.exec(content);
  if (bare !== null) {
    return {
      heading: cleanInline(bare[5] ?? ''),
      startMs: toMs(bare[1], bare[2]),
      endMs: toMs(bare[3], bare[4]),
    };
  }

  return { heading: stripScenePrefix(content), startMs: null, endMs: null };
}

function stripScenePrefix(content: string): string {
  return content.replace(/^SCENE\s+\d+\s*[–—:-]?\s*/iu, '').trim();
}

function toMs(minutes: string | undefined, seconds: string | undefined): number | null {
  if (minutes === undefined || seconds === undefined) return null;
  return (Number(minutes) * 60 + Number(seconds)) * 1000;
}

/** Collapse to one line and drop emphasis/backticks. */
function cleanInline(text: string): string {
  return text
    .replace(/\*\*|__|`/gu, '')
    .replace(/[*#]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * Spoken text only: drop end-screen/CTA lines, markdown, emoji, and the outer
 * quotes a `Voiceover:` block is usually wrapped in.
 */
function cleanNarration(raw: string): string {
  const kept = raw
    .split('\n')
    .filter((line) => !isEndScreen(line) && !isCta(line))
    .join('\n');

  const text = kept
    .replace(/\*\*|__|`/gu, '')
    .replace(/[*#]/gu, '')
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();

  return stripOuterQuotes(text);
}

function isEndScreen(line: string): boolean {
  return /^\s*\**\s*\[?\s*END\s+SCREEN\s*\]?\s*\**\s*$/iu.test(line);
}

/**
 * `LIKE 👍 | SHARE | SUBSCRIBE` is a CTA, but `share this video` inside the
 * narration is a sentence. Only a line made entirely of CTA words (and the
 * separators/emoji around them) is dropped.
 */
function isCta(line: string): boolean {
  if (!line.includes('|') && !/\p{Extended_Pictographic}/u.test(line)) return false;
  const words = line
    .replace(/[^\p{L}\s]/gu, ' ')
    .trim()
    .split(/\s+/u)
    .filter((word) => word.length > 0);
  if (words.length === 0) return false;
  return words.every((word) =>
    ['like', 'share', 'subscribe', 'comment', 'follow', 'bell'].includes(word.toLowerCase()),
  );
}

function stripOuterQuotes(text: string): string {
  for (const [open, close] of [
    ['"', '"'],
    ['“', '”'],
    ['„', '“'],
    ["'", "'"],
  ] as const) {
    if (text.length >= 2 && text.startsWith(open) && text.endsWith(close)) {
      return text.slice(open.length, text.length - close.length).trim();
    }
  }
  return text;
}
