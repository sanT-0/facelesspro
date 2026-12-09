/**
 * Bracket voice directives: `[excited]`, `[laughing]`, `[whispering]`, `[break]`.
 *
 * A directive is an instruction to the narrator, not words to read. The author
 * writes it inline in the script:
 *
 *     [excited] We just hit a million views!
 *     I read it twice. [break] Then I closed the laptop.
 *
 * Two rules follow from "not words to read", and both are load-bearing:
 *
 * 1. **A directive never decides a voice.** Before this module existed, the
 *    tokenizer saw `[excited]` as a Latin word inside a Tamil sentence, so it
 *    split the sentence into a Tamil run, an English run and another Tamil run.
 *    The pair is one speaker, but three runs are three prosody resets and two
 *    seams — the same defect the 2026-10-27 listening gate rejected. A
 *    directive is punctuation, so it is tokenized as a separator and the run
 *    survives intact.
 *
 * 2. **A directive is engine-specific.** Fish Audio reads `[bracket]` cues
 *    natively (docs/05 §4). Every other engine would read the tag aloud as the
 *    word "excited", so `speakableText()` removes the cues and turns a pause
 *    cue into a sentence break the engine can perform itself.
 *
 * The grammar is deliberately tiny and shared with
 * `services/media/app/directives.py`: a tag is `[`, 1–64 characters that are
 * not a bracket or a newline, `]`. Free-form descriptions are valid cues in
 * Fish S2 (`[whispers sweetly]`, `[tired, end of a long shift]`), so an unknown
 * tag is a cue, never an error.
 */

/** One `[tag]`. Lookarounds keep `[[ta:x]]` overrides out of the match. */
export const DIRECTIVE_PATTERN = /(?<!\[)\[([^[\]\n]{1,64})\](?!\])/gu;

export type DirectiveKind = 'pause' | 'cue';

export interface Directive {
  /** The tag without its brackets, e.g. `excited`. */
  readonly value: string;
  /** `value` lower-cased with runs of whitespace collapsed, for matching. */
  readonly key: string;
  readonly kind: DirectiveKind;
  /** Offset of `[` in the input, in UTF-16 code units. */
  readonly start: number;
  /** Offset just after `]`. */
  readonly end: number;
}

/**
 * Pause cues. Fish Audio treats `[break]` and `[long-break]` as pauses; the
 * rest are the documented long-form spellings. A pause is the only cue that
 * outlives the engine that understands it, because every engine can already
 * pause at a sentence boundary.
 */
const PAUSE_KEYS: ReadonlySet<string> = new Set([
  'break',
  'long-break',
  'long break',
  'pause',
  'short pause',
  'long pause',
]);

export function directiveKey(value: string): string {
  return value.trim().replace(/\s+/gu, ' ').toLowerCase();
}

export function directiveKind(value: string): DirectiveKind {
  return PAUSE_KEYS.has(directiveKey(value)) ? 'pause' : 'cue';
}

/** Cheap pre-check so the common (directive-free) path stays single-pass. */
export function hasDirectives(text: string): boolean {
  // `[[` is the language-override marker, not a voice directive.
  return text.replace(/\[\[/gu, '').includes('[');
}

/** Every well-formed directive, in order. Unclosed tags are left as text. */
export function parseDirectives(text: string): Directive[] {
  const directives: Directive[] = [];
  DIRECTIVE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DIRECTIVE_PATTERN.exec(text)) !== null) {
    const value = match[1] ?? '';
    directives.push({
      value,
      key: directiveKey(value),
      kind: directiveKind(value),
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return directives;
}

/**
 * Text with every directive removed and the leftover spacing tidied.
 *
 * Used for anything that must never read a cue aloud: captions, the duration
 * estimate, the word count, and every engine except the one that asked for
 * cues.
 */
export function stripDirectives(text: string): string {
  return tidy(text.replace(DIRECTIVE_PATTERN, ' '));
}

/** Collapse the whitespace a removed tag leaves behind, without touching lines. */
function tidy(text: string): string {
  return text
    .replace(/[ \t]{2,}/gu, ' ')
    .replace(/[ \t]+([,.!?;:…])/gu, '$1')
    .replace(/^[ \t]+|[ \t]+$/gu, '');
}

export interface SpeakableOptions {
  /**
   * `true` for an engine that reads the cues itself (Fish Audio). The text is
   * returned untouched so the cues reach the model exactly as written.
   */
  readonly keepCues: boolean;
}

/**
 * The text to hand an engine, given whether that engine understands cues.
 *
 * - `keepCues: true` → unchanged (Fish Audio).
 * - `keepCues: false` → cues removed; a pause cue becomes `.` unless the text
 *   already ends a sentence there, so the engine's own prosody supplies the
 *   beat instead of the narrator saying "break" out loud.
 */
export function speakableText(text: string, options: SpeakableOptions): string {
  if (options.keepCues) return text;
  const withPauses = text.replace(
    DIRECTIVE_PATTERN,
    (_whole: string, tag: string, offset: number, source: string) => {
      if (directiveKind(tag) !== 'pause') return ' ';
      const before = source.slice(0, offset).replace(/[ \t]+$/u, '');
      if (before.length === 0) return '';
      // `.` unless the author already ended a sentence there.
      return /[.!?…]$/u.test(before) ? ' ' : '. ';
    },
  );
  return tidy(withPauses);
}
