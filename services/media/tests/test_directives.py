from __future__ import annotations

import pytest

from app.directives import (
    Directive,
    directive_key,
    directive_kind,
    has_directives,
    parse_directives,
    speakable_text,
    strip_directives,
)

# The same example strings are pinned in `packages/core/src/directives.test.ts`.
# If the two grammars ever drift, these tests disagree with that suite.


def test_finds_emotion_sound_and_pause_cues_in_order() -> None:
    directives = parse_directives(
        "[excited] We won! [laughing] Ha ha. [break] And now the news."
    )

    assert [directive.value for directive in directives] == [
        "excited",
        "laughing",
        "break",
    ]
    assert [directive.kind for directive in directives] == ["cue", "cue", "pause"]


def test_records_the_span_including_brackets() -> None:
    text = "a [whispering] b"
    (directive,) = parse_directives(text)

    assert isinstance(directive, Directive)
    assert text[directive.start : directive.end] == "[whispering]"


def test_free_form_descriptions_are_cues() -> None:
    assert parse_directives("[tired, end of a long shift]")[0].kind == "cue"
    assert parse_directives("[whispers sweetly]")[0].kind == "cue"


def test_documented_pause_spellings() -> None:
    for tag in ("break", "Break", "long-break", "short pause", "long pause", "pause"):
        assert parse_directives(f"[{tag}]")[0].kind == "pause"


def test_key_normalisation() -> None:
    assert directive_key("  Long   BREAK ") == "long break"
    assert directive_kind("  Long   BREAK ") == "pause"


def test_language_override_is_not_a_directive() -> None:
    assert parse_directives("[[ta:hello]]") == []


def test_unclosed_and_over_long_tags_are_left_as_text() -> None:
    assert parse_directives("a [excited b") == []
    assert parse_directives(f"[{'x' * 65}]") == []
    assert len(parse_directives("a [excited b]")) == 1


def test_has_directives() -> None:
    assert has_directives("say [excited] this") is True
    assert has_directives("plain narration") is False
    assert has_directives("[[en:online]] business") is False


def test_strip_directives_removes_every_cue() -> None:
    assert strip_directives("[excited] We won!") == "We won!"
    assert (
        strip_directives("I read it twice. [break] Then I closed the laptop.")
        == "I read it twice. Then I closed the laptop."
    )
    assert strip_directives("a[break]b") == "a b"
    assert strip_directives("We won [excited] !") == "We won!"
    assert strip_directives("வணக்கம் நண்பர்களே") == "வணக்கம் நண்பர்களே"


def test_fish_gets_the_text_untouched() -> None:
    script = "[excited] We won! [break] And now the news."
    assert speakable_text(script, keep_cues=True) == script


def test_other_engines_lose_cues_and_gain_a_pause() -> None:
    assert (
        speakable_text(
            "[excited] We won! [break] And now the news.", keep_cues=False
        )
        == "We won! And now the news."
    )


def test_pause_becomes_a_period_mid_sentence() -> None:
    assert (
        speakable_text("I thought about it [break] then said nothing.", keep_cues=False)
        == "I thought about it. then said nothing."
    )


def test_pause_does_not_double_an_existing_period() -> None:
    assert speakable_text("We won. [break] And now.", keep_cues=False) == (
        "We won. And now."
    )


def test_leading_pause_leaves_no_stray_period() -> None:
    assert speakable_text("[break] Hello.", keep_cues=False) == "Hello."


def test_tamil_survives_stripping_a_cue() -> None:
    assert speakable_text("[excited] வணக்கம் நண்பர்களே!", keep_cues=False) == (
        "வணக்கம் நண்பர்களே!"
    )


def test_pause_only_text_becomes_empty() -> None:
    # The planner never emits a run made only of a cue, but a direct API caller
    # could; the engine then reports "no spoken text" instead of saying "break".
    assert speakable_text("[break]", keep_cues=False) == ""


@pytest.mark.parametrize("tag", ["[break]", "[long-break]"])
def test_pause_keys_are_recognised_case_insensitively(tag: str) -> None:
    assert parse_directives(tag)[0].kind == "pause"
