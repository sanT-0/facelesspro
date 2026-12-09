/**
 * Bracket voice directives: `[excited]`, `[laughing]`, `[whispering]`, `[break]`.
 *
 * Web port of `packages/core/src/directives.ts`. A directive is punctuation,
 * never a word. It must not appear in captions, editor display, or duration
 * estimates — only the TTS engine that understands it (Fish Audio) receives
 * the cues verbatim.
 */

const DIRECTIVE_PATTERN = /(?<!\[)\[([^\[\]\n]{1,64})\](?!\])/gu;

function tidy(text: string): string {
  return text
    .replace(/[ \t]{2,}/gu, ' ')
    .replace(/[ \t]+([,.!?;:…])/gu, '$1')
    .replace(/^[ \t]+|[ \t]+$/gu, '');
}

export function stripDirectives(text: string): string {
  return tidy(text.replace(DIRECTIVE_PATTERN, ' '));
}

export function hasDirectives(text: string): boolean {
  return text.replace(/\[\[/gu, '').includes('[');
}