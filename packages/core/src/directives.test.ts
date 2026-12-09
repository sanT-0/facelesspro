import { describe, expect, it } from 'vitest';
import {
  directiveKey,
  directiveKind,
  hasDirectives,
  parseDirectives,
  speakableText,
  stripDirectives,
} from './directives';
import { buildNarrationPlan, planToSegments } from './plan';
import type { NarrationPlanOptions } from './plan';

// One speaker for both languages, so a spurious language split shows up as a
// second run rather than as a legitimate voice change.
const ONE_SPEAKER: NarrationPlanOptions = {
  ta: 'ta-IN-ValluvarNeural',
  en: 'ta-IN-ValluvarNeural',
  pair: 'valluvar',
};

describe('parseDirectives', () => {
  it('finds emotion, sound and pause cues in order', () => {
    const directives = parseDirectives(
      '[excited] We won! [laughing] Ha ha. [break] And now the news.',
    );

    expect(directives.map((directive) => directive.value)).toEqual([
      'excited',
      'laughing',
      'break',
    ]);
    expect(directives.map((directive) => directive.kind)).toEqual(['cue', 'cue', 'pause']);
  });

  it('records the span of each tag including its brackets', () => {
    const text = 'a [whispering] b';
    const [directive] = parseDirectives(text);

    expect(directive).toBeDefined();
    expect(text.slice(directive!.start, directive!.end)).toBe('[whispering]');
  });

  it('accepts Fish`s free-form descriptions as cues', () => {
    // S2 treats `[bracket]` as natural language, not a fixed tag set, so an
    // unknown description is a cue and never an error.
    expect(parseDirectives('[tired, end of a long shift]')[0]?.kind).toBe('cue');
    expect(parseDirectives('[whispers sweetly]')[0]?.kind).toBe('cue');
  });

  it('treats the documented pause spellings as pauses', () => {
    for (const tag of ['break', 'Break', 'long-break', 'short pause', 'long pause', 'pause']) {
      expect(parseDirectives(`[${tag}]`)[0]?.kind).toBe('pause');
    }
  });

  it('normalises the key used for matching', () => {
    expect(directiveKey('  Long   BREAK ')).toBe('long break');
    expect(directiveKind('  Long   BREAK ')).toBe('pause');
  });

  it('never mistakes a language override for a directive', () => {
    // `[[ta:…]]` removes itself before segmentation; the inner `[ta:…]` must
    // not be read as a cue either.
    expect(parseDirectives('[[ta:hello]]')).toEqual([]);
  });

  it('leaves an unclosed tag as literal text', () => {
    expect(parseDirectives('a [excited b')).toEqual([]);
    expect(parseDirectives('a [excited b]')).toHaveLength(1);
  });

  it('rejects an over-long tag and never swallows brackets', () => {
    expect(parseDirectives(`[${'x'.repeat(65)}]`)).toEqual([]);
    // `[a [b] c]` is not one tag; the well-formed inner `[b]` is the only match.
    expect(parseDirectives('[a [b] c]').map((directive) => directive.value)).toEqual(['b']);
  });
});

describe('hasDirectives', () => {
  it('is false for plain text and language overrides', () => {
    expect(hasDirectives('plain narration')).toBe(false);
    expect(hasDirectives('[[en:online]] business')).toBe(false);
  });

  it('is true when a cue is present', () => {
    expect(hasDirectives('say [excited] this')).toBe(true);
  });
});

describe('stripDirectives', () => {
  it('removes every cue and tidies the gap it leaves', () => {
    expect(stripDirectives('[excited] We won!')).toBe('We won!');
    expect(stripDirectives('I read it twice. [break] Then I closed the laptop.')).toBe(
      'I read it twice. Then I closed the laptop.',
    );
    expect(stripDirectives('a[break]b')).toBe('a b');
  });

  it('does not leave a space before punctuation', () => {
    expect(stripDirectives('We won [excited] !')).toBe('We won!');
  });

  it('is the identity on text with no directives', () => {
    expect(stripDirectives('வணக்கம் நண்பர்களே')).toBe('வணக்கம் நண்பர்களே');
  });
});

describe('speakableText', () => {
  const script = '[excited] We won! [break] And now the news.';

  it('hands an engine that reads cues the text untouched', () => {
    expect(speakableText(script, { keepCues: true })).toBe(script);
  });

  it('removes cues and turns a pause into a sentence break for other engines', () => {
    expect(speakableText(script, { keepCues: false })).toBe('We won! And now the news.');
  });

  it('does not double a sentence break that is already there', () => {
    expect(speakableText('We won. [break] And now.', { keepCues: false })).toBe(
      'We won. And now.',
    );
  });

  it('adds a sentence break when the pause falls mid-sentence', () => {
    expect(
      speakableText('I thought about it [break] then said nothing.', { keepCues: false }),
    ).toBe('I thought about it. then said nothing.');
  });

  it('drops a leading pause without leaving a stray period', () => {
    expect(speakableText('[break] Hello.', { keepCues: false })).toBe('Hello.');
  });

  it('keeps the Tamil text intact while removing a cue', () => {
    expect(speakableText('[excited] வணக்கம் நண்பர்களே!', { keepCues: false })).toBe(
      'வணக்கம் நண்பர்களே!',
    );
  });
});

describe('directives and segmentation', () => {
  it('does not split a Tamil sentence around an English cue', () => {
    // Before the tokenizer knew about directives, `excited` was an English word
    // and this sentence became ta → en → ta: two seams and two prosody resets
    // inside one sentence.
    const plan = buildNarrationPlan('நான் [excited] மகிழ்ச்சியா இருக்கேன்.', ONE_SPEAKER);

    expect(plan.runs).toHaveLength(1);
    expect(plan.runs[0]!.lang).toBe('ta');
    expect(plan.runs[0]!.text).toBe('நான் [excited] மகிழ்ச்சியா இருக்கேன்.');
  });

  it('keeps a cue in the text sent to the engine', () => {
    const plan = buildNarrationPlan('[whispering] This is a secret.', ONE_SPEAKER);
    expect(plan.spokenText).toContain('[whispering]');
    expect(planToSegments(plan)[0]?.text).toBe('[whispering] This is a secret.');
  });

  it('preserves every non-whitespace character across runs', () => {
    const plan = buildNarrationPlan('இது [break] Fish Audio சோதனை.', ONE_SPEAKER);
    const joined = plan.runs.map((run) => run.text).join(' ');

    for (const char of 'இது[break]FishAudioசோதனை.') {
      if (/\s/u.test(char)) continue;
      expect(joined).toContain(char);
    }
  });
});
