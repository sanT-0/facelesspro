export type { Lang, Lexicon, OverrideSpan, ScriptKind, SegmentOptions, TextRun } from './types';
export { segmentText, DEFAULT_TANGLISH, isEnglishOnly } from './segmenter';
export {
  DEFAULT_LEXICON,
  TANGLISH_DATA,
  createLexicon,
  extendLexicon,
  hasTanglishInflection,
  isTanglishWord,
  normalizeWord,
} from './lexicon';
export type { LexiconOverrides, TanglishData } from './lexicon';
export { hasOverrides, parseOverrides, segmentWithOverrides } from './overrides';
export type { OverrideSegmentation, ParsedOverrides } from './overrides';
export {
  DIRECTIVE_PATTERN,
  directiveKey,
  directiveKind,
  hasDirectives,
  parseDirectives,
  speakableText,
  stripDirectives,
} from './directives';
export type { Directive, DirectiveKind, SpeakableOptions } from './directives';
export {
  DEFAULT_TRANSLITERATION,
  TRANSLITERATION_DATA,
  createTransliterationDict,
  transliterateRuns,
  transliterateTanglish,
  transliterateText,
  transliterateWord,
  transliterationSource,
} from './transliterate';
export type {
  TanglishNarration,
  TransliterationData,
  TransliterationDict,
  TransliterationSource,
} from './transliterate';
export {
  expandNumbers,
  expandNumbersContextual,
  expandNumbersSpanned,
  numberToWords,
} from './numbers';
export type {
  ExpandContextualOptions,
  ExpandedWithSpans,
  NumberLang,
  NumberWordsOptions,
} from './numbers';
export { buildNarrationPlan, planToSegments } from './plan';
export type {
  NarrationPlan,
  NarrationPlanOptions,
  NarrationRun,
  NarrationSegment,
  NarrationVoiceIds,
} from './plan';
export { SAMPLE_ROOT, sampleSetDir } from './samples';
export { normalizeScript, splitSentences } from './sentences';
export type { Sentence } from './sentences';
export { parseProductionScript } from './production-script';
export type { ProductionScript, ProductionSection } from './production-script';
export { buildCaptionCues, clusterCount, readableCueText } from './captions';
export type {
  CaptionCue,
  CaptionCueOptions,
  CaptionWord,
} from './captions';
export {
  CAPTION_MAX_CHARS_PER_LINE,
  DEFAULT_CAPTION_MAX_LINES,
  DEFAULT_CAPTION_TEMPLATE_ID,
  DEFAULT_CAPTION_WORD_LIMIT,
  buildCaptionTrack,
} from './caption-track';
export type { CaptionTrackOptions } from './caption-track';
export { assColour, buildAss, toAssTimecode } from './ass';
export type { AssDimensions, AssStyleSpec } from './ass';
export {
  CAPTION_EXPORT_FORMATS,
  buildCaptionJson,
  buildCaptionJsonDocument,
  buildSrt,
  buildVtt,
  exportCaptions,
  toSrtTimecode,
  toVttTimecode,
} from './caption-export';
export type {
  CaptionExport,
  CaptionExportFormat,
  CaptionExportOptions,
  CaptionJsonCue,
  CaptionJsonDocument,
  CaptionJsonWord,
} from './caption-export';
export { EMOJI_ALLOW_LIST, emojiForWord, isEmphasisWord, sprinkleEmoji } from './emoji';
export type { EmojiRule, SprinkleEmojiOptions } from './emoji';
export {
  DEFAULT_AUDIO_BITRATE,
  DEFAULT_AUDIO_CHANNELS,
  DEFAULT_AUDIO_RATE,
  MAX_RENDER_SCENES,
  RENDER_FRAME_RATES,
  RENDER_FORMATS,
  RENDER_MOTIONS,
  RENDER_PRESETS,
  RENDER_RESOLUTIONS,
  RENDER_SIZES,
  buildRenderPlan,
  escapeFilterPath,
  renderDimensions,
} from './render';
export type {
  RenderCaptions,
  RenderFps,
  RenderFormat,
  RenderMotion,
  RenderPlan,
  RenderPlanInput,
  RenderPreset,
  RenderResolution,
  RenderScene,
  RenderSize,
} from './render';
export {
  THUMBNAIL_MAX_EDGE,
  THUMBNAIL_POSITION,
  buildThumbnailPlan,
  thumbnailDimensions,
  thumbnailTimestampMs,
} from './thumbnail';
export type { ThumbnailPlan, ThumbnailSourceMeta } from './thumbnail';
export {
  DEFAULT_DURATION_RATES,
  DEFAULT_SENTENCE_PAUSE_SECONDS,
  estimateDuration,
  spokenWordTokens,
} from './duration';
export type { DurationEstimate, DurationOptions, DurationRates } from './duration';
export {
  VOICE_PITCH_DEFAULT,
  VOICE_PITCH_MAX,
  VOICE_PITCH_MIN,
  voicePitchPercent,
} from './pitch';
export {
  DEFAULT_MAX_SCENES,
  DEFAULT_SCENE_MAX_SECONDS,
  DEFAULT_SCENE_MIN_SECONDS,
  packScenes,
} from './scenes';
export type { PackScenesOptions, SceneDraft } from './scenes';
export { EmptyScriptError, estimateScenePlan, scriptLanguagePlan } from './estimate';
export type {
  PlanLanguageRun,
  PlanSceneEstimate,
  ScenePlanEstimate,
  ScriptLanguagePlan,
} from './estimate';
export {
  DEFAULT_PALETTE_COLORS,
  MAX_PALETTE_COLORS,
  hexToRgb,
  kmeansPalette,
  rgbToHex,
} from './style/palette';
export type { PaletteOptions, StylePalette } from './style/palette';
export {
  DEFAULT_HISTOGRAM_BINS,
  DEFAULT_MAX_PALETTE_DELTA_E,
  MAX_HISTOGRAM_BINS,
  correctTowardPalette,
  deltaE76,
  histogramDistance,
  labToRgb,
  meanLab,
  paletteLab,
  rgbHistogram,
  rgbToLab,
} from './style/color';
export type { Lab, PaletteCorrection, RgbColor } from './style/color';
export {
  DARK_LUMA_MAX,
  DEFAULT_SAFE_AREA_MARGIN,
  SAFE_AREA_CONTENT_DISTANCE,
  STROKE_EDGE_MIN,
  brightnessStats,
  contrastStats,
  edgeEnergy,
  lineStats,
  luma,
  percentile,
  safeAreaStats,
  saturationStats,
  strokeDensity,
} from './style/stats';
export type { LineStats, SafeAreaStats, StatSummary } from './style/stats';
export { lineColorFor, sceneSeedFor, seedBaseFor } from './style/profile';
export type { PaletteHexes, StyleSeedInput } from './style/profile';
export {
  LANDSCAPE_PREVIEW,
  PORTRAIT_PREVIEW,
  PREVIEW_CELLS,
  PREVIEW_CLIP_FRAMES,
  PREVIEW_CLIP_SECONDS,
  PREVIEW_COLUMNS,
  PREVIEW_FPS,
  PREVIEW_FRAME_COUNT,
  PREVIEW_GUTTER,
  PREVIEW_MARGIN,
  PREVIEW_ROWS,
  centreCrop,
  paletteBands,
  previewClipTimeline,
  previewGrid,
} from './style/preview';
export type {
  PreviewClipTimeline,
  PreviewGrid,
  PreviewGridOptions,
  PreviewRect,
  PreviewSize,
} from './style/preview';
