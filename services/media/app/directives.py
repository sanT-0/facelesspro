"""Bracket voice directives: `[excited]`, `[laughing]`, `[whispering]`, `[break]`.

The Python twin of `packages/core/src/directives.ts`. The grammar and the two
rules that matter are defined there and must stay identical here:

1. **A directive is punctuation, not a word.** It never decides a voice and
   never counts as speech.
2. **A directive is engine-specific.** Fish Audio reads `[bracket]` cues
   natively (emotion, delivery, sound and pause). Every other engine would read
   the tag aloud as the word "excited", so `speakable_text()` removes the cue —
   and turns a pause into a sentence break the engine can perform itself.

| Engine | Emotion / sound cues | `[break]` |
|---|---|---|
| `fish` | passed through, read natively | fish pauses natively (~1 s) |
| `edge`, `azure`, `piper` | removed, never spoken | turned into `.` so the engine pauses |

A tag is `[`, 1-64 characters that are not a bracket or a newline, `]`. Fish S2
accepts free-form descriptions (`[whispers sweetly]`, `[tired, end of a long
shift]`), so an unknown tag is a cue, never an error.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

# `(?<!\[)`/`(?!\])` keep the `[[ta:…]]` language-override marker out.
DIRECTIVE_RE = re.compile(r"(?<!\[)\[([^\[\]\n]{1,64})\](?!\])")

# The documented pause spellings. A pause is the only cue that outlives the
# engine that understands it, because every engine can pause at a sentence end.
PAUSE_KEYS = frozenset(
    {"break", "long-break", "long break", "pause", "short pause", "long pause"}
)

_SENTENCE_END = re.compile(r"[.!?…]$")


@dataclass(frozen=True, slots=True)
class Directive:
    """One `[tag]` and where it sits in the text."""

    value: str
    key: str
    kind: str  # "pause" | "cue"
    start: int
    end: int


def directive_key(value: str) -> str:
    """Lower-case and collapse whitespace, so `[ Long  BREAK ]` matches."""
    return re.sub(r"\s+", " ", value.strip()).lower()


def directive_kind(value: str) -> str:
    return "pause" if directive_key(value) in PAUSE_KEYS else "cue"


def has_directives(text: str) -> bool:
    """Cheap pre-check; `[[` is the language-override marker, not a cue."""
    return "[" in text.replace("[[", "")


def parse_directives(text: str) -> list[Directive]:
    """Every well-formed directive, in order. Unclosed tags stay as text."""
    return [
        Directive(
            value=match.group(1),
            key=directive_key(match.group(1)),
            kind=directive_kind(match.group(1)),
            start=match.start(),
            end=match.end(),
        )
        for match in DIRECTIVE_RE.finditer(text)
    ]


def _tidy(text: str) -> str:
    """Collapse the gap a removed tag leaves, without adding punctuation."""
    text = re.sub(r"[ \t]{2,}", " ", text)
    text = re.sub(r"[ \t]+([,.!?;:…])", r"\1", text)
    return text.strip(" \t")


def strip_directives(text: str) -> str:
    """Text with every directive removed. Never spoken, never captioned."""
    return _tidy(DIRECTIVE_RE.sub(" ", text))


def speakable_text(text: str, *, keep_cues: bool) -> str:
    """The text to hand an engine, given whether the engine reads cues itself.

    `keep_cues=True` (Fish Audio) returns the text untouched so the cues reach
    the model exactly as written. `keep_cues=False` removes the cues and turns
    a pause into `.` unless the author already ended a sentence there.
    """
    if keep_cues:
        return text

    def replace(match: re.Match[str]) -> str:
        if directive_kind(match.group(1)) != "pause":
            return " "
        before = text[: match.start()].rstrip(" \t")
        if not before:
            return ""
        return " " if _SENTENCE_END.search(before) else ". "

    return _tidy(DIRECTIVE_RE.sub(replace, text))
