/**
 * `create-images`: one still per planned scene, post-processed and stored.
 *
 * The planner already composed each `imagePrompt` from the style profile (see
 * `planner/prompt.ts`), so this step sends that final prompt unchanged. What it
 * adds is the caller-owned seed (`hash(videoId, sceneIdx)`), the style negative
 * clause, palette correction, the histogram consistency guard and durable
 * storage.
 *
 * Generation and disk writes happen after `withStep` claims the job and before
 * the commit transaction opens. The transaction contains only the image asset
 * rows, the scene links, the ledger row and the cursor move.
 */

import {
  MAX_IMAGE_PROMPT_CHARS,
  createAiVideoRequestSchema,
  createAiVideoV3RequestSchema,
  createFakeTextVideoRequestSchema,
  createQuizVideoRequestSchema,
  createRobloxVideoRequestSchema,
  type CreateQuizVideoRequestParsed,
  imageGenerationRequestSchema,
  sceneManifestSchema,
  scenePlanSchema,
  sceneRowSchema,
  styleProfileSchema,
  videoRowSchema,
} from '@facelesspro/contracts';
import type {
  ArtStyleRow,
  GeneratedImage,
  ImageGenerationRequest,
  ImageStyle,
  QuizItem,
  RedrawState,
  SceneFrameManifest,
  SceneManifest,
  ScenePlan,
  SceneRow,
  Size,
  StyleProfile,
} from '@facelesspro/contracts';
import { rgbHistogram, sceneSeedFor } from '@facelesspro/core';
import { asset, findArtStyle, scene, video as videoTable } from '@facelesspro/db';
import type { Database } from '@facelesspro/db';
import { StepFailure, withStep } from '@facelesspro/queue';
import type {
  CommitTx,
  StepBody,
  StepContext,
  StepDeps,
  StepHandler,
} from '@facelesspro/queue';
import { and, asc, eq, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

import { decodeFrame } from '../art-style/frame-decode';
import { assertStyleUsable } from '../art-style/usable';
import {
  dataDir,
  ensureParentPath,
  resolveStorageKey,
  storageKey,
} from '../art-style/storage';
import { renderChatSkin, chatSkinSvgToPng, type ChatTemplate, type ChatRenderOptions } from '@facelesspro/art';
import type { ImageFn } from '../ports/image';
import { v2StyleId, v2StyleProfile } from '../v2/style';

/**
 * Deterministic seed for a quiz-specific image. Hashing `(videoId, suffix)`
 * keeps a retried step byte-identical without reading the clock or the DB.
 */
function quizImageSeed(videoId: string, suffix: string): number {
  const hash = createHash('sha256').update(`${videoId}:${suffix}`).digest('hex');
  return parseInt(hash.slice(0, 8), 16) & 0x7fffffff;
}

/** Map quiz image style to V2 preset (fallback to CINEMATIC). */
function mapQuizStyleToV2(quizStyle: string): ImageStyle {
  const v2Styles: readonly ImageStyle[] = [
    'CREEPY_COMIC', '90s_DISNEY', 'STUDIO_GHIBLI', 'ADULT_CARTOON', 'SIMPSONS',
    'CINEMATIC', 'CUTE_ANIME', 'ULTRA_REALISM', 'DARK_COMIC', 'B&W_COMIC',
    'COMIC', 'SATIRICAL_2D', 'PIXAR', '18TH_CENTURY_HISTORICAL', 'POLISHED_CARTOON', 'COMIC_REALISM',
  ];
  const directMatch = v2Styles.find((s) => s === quizStyle);
  if (directMatch) return directMatch;
  if (quizStyle === '3D') return 'ULTRA_REALISM';
  if (quizStyle === 'CINEMATIC_DARK') return 'CINEMATIC';
  if (quizStyle === 'ANIME_DARK') return 'CUTE_ANIME';
  if (quizStyle === 'PUNK') return 'SATIRICAL_2D';
  if (quizStyle === 'PSY') return 'COMIC_REALISM';
  return 'CINEMATIC';
}
import { ImageChainError } from '../image/chain';
import { withRequiredNegatives } from '../image/negative';
import { postprocessScene } from '../image/postprocess';
import type { SceneFrame } from '../image/postprocess';

/** Rows this step reads; injectable so unit tests need no Postgres. */
export type FindStyle = (db: Database, id: string) => Promise<ArtStyleRow | null>;
export type ListScenes = (db: Database, videoId: string) => Promise<SceneRow[]>;

export interface ProcessSceneOptions {
  /** Adapter used for the first draw and any one-shot regenerate. */
  readonly draw: ImageFn;
  /** Histograms of the scenes already accepted, nearest-neighbour compared. */
  readonly referenceHistograms: readonly (readonly number[])[];
}

export type ProcessScene = (
  request: ImageGenerationRequest,
  options: ProcessSceneOptions,
) => Promise<SceneFrame>;

export interface FrameBytes {
  readonly key: string;
  readonly bytes: Uint8Array;
}

export interface StoreFramesInput {
  readonly workspaceId: string;
  readonly videoId: string;
  readonly frames: readonly FrameBytes[];
  readonly manifest: SceneManifest;
}

export interface StoredFrames {
  readonly keys: readonly string[];
  readonly manifestKey: string;
}

export type StoreFrames = (input: StoreFramesInput) => Promise<StoredFrames>;

export interface RedrawReferenceInput {
  readonly workspaceId: string;
  readonly videoId: string;
  readonly manifest: SceneManifest;
  /** The scene being redrawn; it must not be its own reference. */
  readonly skipIdx: number;
}

/** Histograms of the other accepted scenes, so a redraw still matches the set. */
export type LoadReferenceHistograms = (
  input: RedrawReferenceInput,
) => Promise<number[][]>;

export type ReadSceneManifest = (
  workspaceId: string,
  videoId: string,
) => Promise<SceneManifest>;

export interface StoreRedrawFrameInput {
  readonly workspaceId: string;
  readonly videoId: string;
  readonly frame: FrameBytes;
  /** The existing manifest with the redrawn frame already replaced. */
  readonly manifest: SceneManifest;
}

export type StoreRedrawFrame = (
  input: StoreRedrawFrameInput,
) => Promise<{ readonly manifestKey: string }>;

export interface PersistImagesInput {
  readonly videoId: string;
  readonly workspaceId: string;
  readonly frames: readonly SceneFrameManifest[];
}

export type PersistImages = (tx: CommitTx, input: PersistImagesInput) => Promise<void>;

export interface CreateImagesWorkDeps {
  readonly image: ImageFn;
  readonly findStyle?: FindStyle;
  readonly listScenes?: ListScenes;
  /** Injected in unit tests; defaults to the real adapter draw + postprocess. */
  readonly processScene?: ProcessScene;
  readonly storeFrames?: StoreFrames;
  readonly persistImages?: PersistImages;
  /** Redraw path: the existing manifest, its reference histograms and the store. */
  readonly readManifest?: ReadSceneManifest;
  readonly loadReferenceHistograms?: LoadReferenceHistograms;
  readonly storeRedrawFrame?: StoreRedrawFrame;
  /** Self-host records units at zero cost; a paid plan supplies its price. */
  readonly imageUnitCost?: number;
}

export interface CreateImagesHandlerDeps extends StepDeps, CreateImagesWorkDeps {}

interface QuizImage {
  readonly kind: 'quiz-background' | 'quiz-question';
  readonly key: string;
  readonly bytes: Uint8Array;
  readonly prompt: string;
  readonly seed: number;
  readonly itemIndex?: number;
}

/** Business body exported separately so unit tests need no Postgres or pg-boss. */
export function createCreateImagesWork(deps: CreateImagesWorkDeps): StepBody {
  const lookupStyle = deps.findStyle ?? findArtStyle;
  const loadScenes = deps.listScenes ?? listScenes;
  const process = deps.processScene ?? processSceneFrame;
  const store = deps.storeFrames ?? storeFrames;
  const persist = deps.persistImages ?? persistImages;
  const unitCost = deps.imageUnitCost ?? 0;

  return async (ctx) => {
    const row = videoRowSchema.safeParse(ctx.video);
    if (!row.success) {
      throw new StepFailure('internal', 'stored video row does not match the video contract', {
        cause: row.error,
      });
    }
    if (row.data.request.kind !== row.data.kind) {
      throw new StepFailure('internal', 'stored request kind does not match the video kind');
    }

    // Check for render: false - skip image generation for staged pipeline
    const requestBody = row.data.request.body as Record<string, unknown> | undefined;
    const renderFlag = requestBody?.render;
    if (renderFlag === false) {
      // When render is false, skip images AND mark video as completed (no render)
      await ctx.transaction(async (tx) => {
        await tx.db
          .update(videoTable)
          .set({
            status: 'completed',
            step: null,
            error: null,
            updated_at: sql`now()`,
          })
          .where(eq(videoTable.id, ctx.videoId));
        await tx.fireWebhook('completed');
      });
      return;
    }

    let profile: StyleProfile;
    let size: Size;
    let styleId: string;
    // Quiz extras (background + one image per question) are generated once the
    // scene frames are ready, then committed in the same transaction.
    let quizRequest: CreateQuizVideoRequestParsed | null = null;
    if (row.data.kind === 'ai-video-v3') {
      const request = createAiVideoV3RequestSchema.safeParse(row.data.request.body);
      if (!request.success) {
        throw new StepFailure('internal', 'stored V3 request does not match the request contract', {
          cause: request.error,
        });
      }

      const selectedStyle = await lookupStyle(ctx.db, request.data.artStyleId);
      assertStyleUsable(selectedStyle, row.data.workspace_id, request.data.size);
      const parsed = styleProfileSchema.safeParse(selectedStyle.profile);
      if (!parsed.success) {
        throw new StepFailure('internal', `art style ${selectedStyle.id} has an invalid profile`, {
          cause: parsed.error,
        });
      }
      profile = parsed.data;
      size = request.data.size;
      styleId = selectedStyle.id;
    } else if (row.data.kind === 'ai-video') {
      const request = createAiVideoRequestSchema.safeParse(row.data.request.body);
      if (!request.success) {
        throw new StepFailure('internal', 'stored V2 request does not match the request contract', {
          cause: request.error,
        });
      }
      profile = v2StyleProfile(request.data.imageStyle, request.data.size);
      size = request.data.size;
      styleId = v2StyleId(request.data.imageStyle);
    } else if (row.data.kind === 'quiz') {
      const request = createQuizVideoRequestSchema.safeParse(row.data.request.body);
      if (!request.success) {
        throw new StepFailure('internal', 'stored quiz request does not match the request contract', {
          cause: request.error,
        });
      }
      const v2Style = mapQuizStyleToV2(request.data.imageStyle ?? 'CINEMATIC');
      profile = v2StyleProfile(v2Style, request.data.size);
      size = request.data.size;
      // Generate a deterministic UUID v4 for the quiz style to satisfy the manifest schema.
      const styleHash = createHash('sha256').update(`quiz:${v2Style}`).digest('hex');
      // UUID v4 format: xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx (y = 8/9/a/b)
      styleId = [
        styleHash.slice(0, 8),
        styleHash.slice(8, 12),
        `4${styleHash.slice(12, 15)}`,
        `8${styleHash.slice(15, 18)}`,
        styleHash.slice(18, 30),
      ].join('-');
      quizRequest = request.data;
    } else if (row.data.kind === 'fake-text') {
      // Extract `_fakeTextScenes` before schema validation.
      const originalBody = row.data.request.body as Record<string, unknown>;
      const { _fakeTextScenes: fakeTextScenesRaw, ...fakeTextBody } = originalBody;
      const request = createFakeTextVideoRequestSchema.safeParse(fakeTextBody);
      if (!request.success) {
        throw new StepFailure('internal', 'stored fake-text request does not match the request contract', {
          cause: request.error,
        });
      }
      profile = v2StyleProfile('CINEMATIC', 'portrait');
      size = 'portrait';
      // Generate a deterministic UUID for fake-text style
      const styleHash = createHash('sha256').update('fake-text:CINEMATIC').digest('hex');
      styleId = [
        styleHash.slice(0, 8),
        styleHash.slice(8, 12),
        `4${styleHash.slice(12, 15)}`,
        `8${styleHash.slice(15, 18)}`,
        styleHash.slice(18, 30),
      ].join('-');

      const fakeTextScenes = fakeTextScenesRaw as
        | readonly {
            template: string;
            characters: readonly { id: string; name: string; side: 'left' | 'right'; voiceId?: string }[];
            messages: readonly { text: string; characterId?: string; side: 'left' | 'right' }[];
            groupName?: string;
            groupPhoto?: string;
            tinderMatch?: boolean;
          }[]
        | undefined;

      if (!fakeTextScenes || fakeTextScenes.length === 0) {
        throw new StepFailure('internal', 'fake-text scenes not found in stored request', {
          cause: 'create-scenes did not store _fakeTextScenes',
        });
      }

      const frameBytes: Array<{ key: string; bytes: Uint8Array }> = [];
      const frames: SceneFrameManifest[] = [];

      // Deterministic UUID for chat-skin style (same for all frames in this video)
      const chatSkinStyleHash = createHash('sha256').update('chat-skin:whatsapp').digest('hex');
      const chatSkinStyleId = [
        chatSkinStyleHash.slice(0, 8),
        chatSkinStyleHash.slice(8, 12),
        `4${chatSkinStyleHash.slice(12, 15)}`,
        `8${chatSkinStyleHash.slice(15, 18)}`,
        chatSkinStyleHash.slice(18, 30),
      ].join('-');

      for (let idx = 0; idx < fakeTextScenes.length; idx++) {
        const sceneData = fakeTextScenes[idx]!;
        const template = sceneData.template as ChatTemplate;

        // Build chat messages in the format expected by the renderer
        // The renderer resolves `side` and `name` from `characterId`; keeping
        // one source means a bubble cannot be left-aligned for a right-side
        // speaker (the bug this replaced) or carry a wall-clock timestamp that
        // makes renders non-deterministic.
        const chatMessages = sceneData.messages.map((msg) => ({
          text: msg.text,
          ...(msg.characterId === undefined ? {} : { characterId: msg.characterId }),
        }));

        const chatOptions: ChatRenderOptions = {
          template,
          characters: sceneData.characters,
          messages: chatMessages,
          groupName: sceneData.groupName,
          groupPhoto: sceneData.groupPhoto,
          tinderMatch: sceneData.tinderMatch,
          width: 1080, // Portrait width
          height: 1920, // Portrait height
        };

        const svg = renderChatSkin(chatOptions);
        const png = await chatSkinSvgToPng(svg, 1080, 1920);

        const key = frameKey(row.data.workspace_id, ctx.videoId, idx);
        await ensureParentPath(resolveStorageKey(dataDir(), key));
        await writeFile(resolveStorageKey(dataDir(), key), png);

        // Deterministic seed for chat skin frame
        const chatSkinSeed = createHash('sha256').update(`${ctx.videoId}:chat-skin:${idx}`).digest('hex');
        const seed = parseInt(chatSkinSeed.slice(0, 8), 16) & 0x7fffffff;
        const finalSeed = seed === 0 ? 1 : seed;

        frameBytes.push({ key, bytes: png });
        frames.push({
          idx,
          key,
          prompt: `fake-text chat skin: ${template}`,
          seed: finalSeed,
          adapter: 'procedural',
          degradedFrom: [],
          width: 1080,
          height: 1920,
          bytes: png.length,
          sha256: createHash('sha256').update(png).digest('hex'),
          correction: { deltaE: 0, maxDeltaE: 6 },
          consistency: { distance: null, outlier: false, regenerated: false, finalDistance: null },
        });
      }

      const manifest = sceneManifestSchema.parse({
        version: 1,
        videoId: ctx.videoId,
        styleId: chatSkinStyleId,
        size,
        frames,
      });

      await storeFramesSafely(store, {
        workspaceId: row.data.workspace_id,
        videoId: ctx.videoId,
        frames: frameBytes,
        manifest,
      });

      ctx.observe({
        adapter: 'chat-skin',
        items: fakeTextScenes.length,
        ok: fakeTextScenes.length,
        bytes: frameBytes.reduce((total, frame) => total + frame.bytes.length, 0),
        costUnits: 0, // Chat skin rendering doesn't cost image credits
        degradedFrom: '',
      });

      await ctx.transaction(async (tx) => {
        await persist(tx, {
          videoId: ctx.videoId,
          workspaceId: row.data.workspace_id,
          frames,
        });
        await tx.charge({
          action: 'image',
          units: 0,
          unitCost,
        });
        await tx.advance();
      });
      return;
    } else if (row.data.kind === 'roblox' && row.data.request.kind === 'roblox') {
      // Roblox Rant: no generated images; the visual is the gameplay background video.
      // Store the background video asset ID for the render step.
      const request = createRobloxVideoRequestSchema.safeParse(row.data.request.body);
      if (!request.success) {
        throw new StepFailure('internal', 'stored roblox request does not match the request contract', {
          cause: request.error,
        });
      }

      // Record the background video asset ID in the request body for render
      if (request.data.backgroundVideoId) {
        const updatedBody = { ...row.data.request.body, _robloxAssets: { backgroundAssetId: request.data.backgroundVideoId } };
        await ctx.db.update(videoTable).set({ request: { kind: 'roblox', body: updatedBody } }).where(eq(videoTable.id, ctx.videoId));
      }

      ctx.observe({ adapter: 'background-video', items: 0, ok: 0, bytes: 0, costUnits: 0, degradedFrom: '' });

      await ctx.transaction(async (tx) => {
        // No frames to persist for roblox (background video handled at render)
        await tx.charge({ action: 'image', units: 0, unitCost });
        await tx.advance();
      });
      return;
    } else {
      throw new StepFailure('internal', `create-images received an unsupported video kind ${row.data.kind}`);
    }

    if (row.data.plan === null || row.data.plan === undefined) {
      throw new StepFailure('internal', 'create-images found no stored scene plan');
    }
    const plan = scenePlanSchema.safeParse(row.data.plan);
    if (!plan.success) {
      throw new StepFailure('internal', 'stored scene plan does not match the plan contract', {
        cause: plan.error,
      });
    }
    if (plan.data.scenes.length === 0) {
      throw new StepFailure('internal', 'stored scene plan has no scenes');
    }

    const rows = await loadScenes(ctx.db, ctx.videoId);
    const scenes = assertScenesMatchPlan(rows, plan.data);

    const redraw = row.data.redraw ?? null;
    if (redraw !== null) {
      await redrawOneScene(ctx, {
        redraw,
        plan: plan.data,
        scenes,
        profile,
        workspaceId: row.data.workspace_id,
        size,
        draw: deps.image,
        process,
        readManifest: deps.readManifest ?? readSceneManifest,
        loadReferences: deps.loadReferenceHistograms ?? loadReferenceHistograms,
        store: deps.storeRedrawFrame ?? storeRedrawFrame,
        persist,
        unitCost,
      });
      return;
    }

    const requests = buildRequests(
      ctx.videoId,
      plan.data,
      profile,
      size,
    );

    const references: number[][] = [];
    const frames: SceneFrameManifest[] = [];
    const frameBytes: FrameBytes[] = [];
    for (const [idx, imageRequest] of requests.entries()) {
      let frame: SceneFrame;
      try {
        frame = await process(imageRequest, {
          draw: deps.image,
          referenceHistograms: [...references],
        });
      } catch (error) {
        throw mapImageFailure(error, idx);
      }
      references.push([...frame.histogram]);

      const key = frameKey(row.data.workspace_id, ctx.videoId, idx);
      frames.push(manifestEntryFor(frame, key, idx));
      frameBytes.push({ key, bytes: frame.image.bytes });
      // `scenes` is ordered and has the same length; this asserts the pairing.
      if (scenes[idx]?.idx !== idx) {
        throw new StepFailure('internal', `scene row ${idx} is missing or out of order`);
      }
    }

    const manifest = sceneManifestSchema.parse({
      version: 1,
      videoId: ctx.videoId,
      styleId,
      size,
      frames,
    });

    await storeFramesSafely(store, {
      workspaceId: row.data.workspace_id,
      videoId: ctx.videoId,
      frames: frameBytes,
      manifest,
    });

    const degraded = [...new Set(frames.flatMap((frame) => frame.degradedFrom))];
    ctx.observe({
      adapter: frames.at(-1)?.adapter,
      items: frames.length,
      ok: frames.length,
      bytes: frames.reduce((total, frame) => total + frame.bytes, 0),
      costUnits: Math.ceil(frames.length / 20),
      degradedFrom: degraded.length === 0 ? undefined : degraded.join(','),
    });

    // Quiz extras are generated before the commit so the whole step (scene
    // frames + quiz assets + one charge + one advance) is a single transaction.
    const quiz = quizRequest;
    const quizImages: QuizImage[] = [];
    if (quiz !== null) {
      // Background image
      if (quiz.generateBackgroundImage && quiz.backgroundImagePrompt) {
        const bgKey = storageKey(
          'ws',
          row.data.workspace_id,
          'videos',
          ctx.videoId,
          'quiz-background.png',
        );
        const bgSeed = quizImageSeed(ctx.videoId, 'background');
        const bgRequest = imageGenerationRequestSchema.parse({
          prompt: quiz.backgroundImagePrompt,
          negativePrompt: withRequiredNegatives(profile.negative),
          seed: bgSeed,
          size,
          style: profile,
        });
        const bgFrame = await process(bgRequest, { draw: deps.image, referenceHistograms: [] });
        quizImages.push({
          kind: 'quiz-background',
          key: bgKey,
          bytes: bgFrame.image.bytes,
          prompt: quiz.backgroundImagePrompt,
          seed: bgSeed,
        });
      }

      // Question images (one per question item)
      if (quiz.generateQuestionImage) {
        const questionItems = quiz.items.filter(
          (item): item is QuizItem => item.type === 'question',
        );
        for (let qIdx = 0; qIdx < questionItems.length; qIdx++) {
          const item = questionItems[qIdx]!;
          const prompt = item.imagePrompt ?? `quiz question illustration, ${item.text}`;
          const qKey = storageKey(
            'ws',
            row.data.workspace_id,
            'videos',
            ctx.videoId,
            `quiz-question-${qIdx}.png`,
          );
          const qSeed = quizImageSeed(ctx.videoId, `question-${qIdx}`);
          const qRequest = imageGenerationRequestSchema.parse({
            prompt,
            negativePrompt: withRequiredNegatives(profile.negative),
            seed: qSeed,
            size,
            style: profile,
          });
          const qFrame = await process(qRequest, { draw: deps.image, referenceHistograms: [] });
          quizImages.push({
            kind: 'quiz-question',
            key: qKey,
            bytes: qFrame.image.bytes,
            prompt,
            seed: qSeed,
            itemIndex: qIdx,
          });
        }
      }
    }

    if (quizImages.length > 0) {
      const root = dataDir();
      for (const img of quizImages) {
        const path = resolveStorageKey(root, img.key);
        await ensureParentPath(path);
        await writeFile(path, img.bytes);
      }
      ctx.observe({
        quizImages: quizImages.length,
        quizBackground: quizImages.some((img) => img.kind === 'quiz-background'),
        quizQuestions: quizImages.filter((img) => img.kind === 'quiz-question').length,
      });
    }

    await ctx.transaction(async (tx) => {
      await persist(tx, {
        videoId: ctx.videoId,
        workspaceId: row.data.workspace_id,
        frames,
      });

      if (quiz !== null && quizImages.length > 0) {
        // Quiz assets and the request-body pointer are committed in the same
        // transaction as the scene frames, the charge and the advance.
        const inserted = await tx.db
          .insert(asset)
          .values(
            quizImages.map((img) => ({
              workspace_id: row.data.workspace_id,
              kind: img.kind,
              key: img.key,
              bytes: img.bytes.length,
              mime: 'image/png',
              meta: {
                prompt: img.prompt,
                seed: img.seed,
                adapter: 'comfyui',
                degradedFrom: [],
                itemIndex: img.itemIndex,
              },
            })),
          )
          .returning({ id: asset.id, key: asset.key });

        const byKey = new Map(inserted.map((v) => [v.key, v.id]));
        const background = quizImages.find((i) => i.kind === 'quiz-background');
        const backgroundAssetId =
          background === undefined ? undefined : byKey.get(background.key);
        const questionAssetIds = quizImages
          .filter((i) => i.kind === 'quiz-question')
          .map((i) => byKey.get(i.key))
          .filter((id): id is string => id !== undefined);

        const updatedBody = {
          ...quiz,
          _quizAssets: {
            backgroundAssetId,
            questionAssetIds,
          },
        };
        await tx.db
          .update(videoTable)
          .set({ request: { kind: 'quiz', body: updatedBody } })
          .where(eq(videoTable.id, ctx.videoId));
      }

      await tx.charge({
        action: 'image',
        units: Math.ceil(frames.length / 20),
        unitCost,
      });
      await tx.advance();
    });
  };
}

/** Queue handler: `withStep` owns locking, failures, idempotency and commit fencing. */
export function createCreateImagesHandler(deps: CreateImagesHandlerDeps): StepHandler {
  const work = createCreateImagesWork(deps);
  return async (job) => {
    await withStep(deps, job.videoId, 'create-images', work);
  };
}

export async function listScenes(db: Database, videoId: string): Promise<SceneRow[]> {
  return await db
    .select()
    .from(scene)
    .where(eq(scene.video_id, videoId))
    .orderBy(asc(scene.idx));
}

/** docs/03 §5: `ws/<workspace>/videos/<video>/frames/0001.png`. */
export function frameKey(workspaceId: string, videoId: string, idx: number): string {
  return storageKey(
    'ws',
    workspaceId,
    'videos',
    videoId,
    'frames',
    `${String(idx + 1).padStart(4, '0')}.png`,
  );
}

export function framesManifestKey(workspaceId: string, videoId: string): string {
  return storageKey('ws', workspaceId, 'videos', videoId, 'frames', 'manifest.json');
}

export async function storeFrames(input: StoreFramesInput): Promise<StoredFrames> {
  const root = dataDir();
  for (const frame of input.frames) {
    const path = resolveStorageKey(root, frame.key);
    await ensureParentPath(path);
    await writeFile(path, frame.bytes);
  }

  const manifestKey = framesManifestKey(input.workspaceId, input.videoId);
  const manifestPath = resolveStorageKey(root, manifestKey);
  await ensureParentPath(manifestPath);
  await writeFile(manifestPath, `${JSON.stringify(input.manifest, null, 2)}\n`, 'utf8');

  return { keys: input.frames.map((frame) => frame.key), manifestKey };
}

/** Everything the step writes, inside one `withStep` transaction. */
export async function persistImages(tx: CommitTx, input: PersistImagesInput): Promise<void> {
  if (input.frames.length === 0) {
    throw new StepFailure('internal', 'persistImages received no frames');
  }

  const inserted = await tx.db
    .insert(asset)
    .values(
      input.frames.map((frame) => ({
        workspace_id: input.workspaceId,
        kind: 'image' as const,
        key: frame.key,
        bytes: frame.bytes,
        mime: 'image/png',
        meta: {
          seed: frame.seed,
          adapter: frame.adapter,
          degradedFrom: frame.degradedFrom,
          sha256: frame.sha256,
          regenerated: frame.consistency.regenerated,
        },
      })),
    )
    .returning({ id: asset.id, key: asset.key });

  if (inserted.length !== input.frames.length) {
    throw new StepFailure('internal', 'asset insert returned the wrong number of rows');
  }
  const byKey = new Map(inserted.map((value) => [value.key, value.id]));

  for (const frame of input.frames) {
    const assetId = byKey.get(frame.key);
    if (assetId === undefined) {
      throw new StepFailure('internal', `asset insert did not return ${frame.key}`);
    }
    const linked = await tx.db
      .update(scene)
      .set({ image_asset_id: assetId })
      .where(and(eq(scene.video_id, input.videoId), eq(scene.idx, frame.idx)))
      .returning({ id: scene.id });
    if (linked.length !== 1) {
      throw new StepFailure('internal', `could not link image asset for scene ${frame.idx}`);
    }
  }
}

interface RedrawWork {
  readonly redraw: RedrawState;
  readonly plan: ScenePlan;
  readonly scenes: readonly SceneRow[];
  readonly profile: StyleProfile;
  readonly workspaceId: string;
  readonly size: Size;
  readonly draw: ImageFn;
  readonly process: ProcessScene;
  readonly readManifest: ReadSceneManifest;
  readonly loadReferences: LoadReferenceHistograms;
  readonly store: StoreRedrawFrame;
  readonly persist: PersistImages;
  readonly unitCost: number;
}

/**
 * Regenerate exactly one scene, then hand the finished project back to `render`.
 *
 * Narration and captions are untouched: their timing does not depend on pixels.
 * The manifest entry is replaced rather than appended, so the audit file still
 * has one frame per scene, and `scene.image_asset_id` points at the new asset.
 */
async function redrawOneScene(ctx: StepContext, work: RedrawWork): Promise<void> {
  const idx = work.redraw.sceneIdx;
  if (work.plan.scenes[idx] === undefined || work.scenes[idx]?.idx !== idx) {
    throw new StepFailure('internal', `redraw scene ${idx} is outside the stored plan`);
  }

  const request = buildRedrawRequest(
    ctx.videoId,
    work.plan,
    work.profile,
    work.size,
    work.redraw,
  );
  const manifest = await work.readManifest(work.workspaceId, ctx.videoId);
  if (manifest.frames.length !== work.plan.scenes.length) {
    throw new StepFailure(
      'internal',
      `stored manifest (${manifest.frames.length}) does not match the plan (${work.plan.scenes.length})`,
    );
  }

  const references = await work.loadReferences({
    workspaceId: work.workspaceId,
    videoId: ctx.videoId,
    manifest,
    skipIdx: idx,
  });

  let frame: SceneFrame;
  try {
    frame = await work.process(request, {
      draw: work.draw,
      referenceHistograms: references,
    });
  } catch (error) {
    throw mapImageFailure(error, idx);
  }

  const key = frameKey(work.workspaceId, ctx.videoId, idx);
  const entry = manifestEntryFor(frame, key, idx);
  const nextManifest = sceneManifestSchema.parse({
    ...manifest,
    frames: manifest.frames.map((existing, frameIdx) =>
      frameIdx === idx ? entry : existing,
    ),
  });

  await storeRedrawFrameSafely(work.store, {
    workspaceId: work.workspaceId,
    videoId: ctx.videoId,
    frame: { key, bytes: frame.image.bytes },
    manifest: nextManifest,
  });

  ctx.observe({
    adapter: frame.image.adapter,
    items: 1,
    ok: 1,
    bytes: entry.bytes,
    costUnits: 1,
    degradedFrom:
      entry.degradedFrom.length === 0 ? undefined : entry.degradedFrom.join(','),
  });

  await ctx.transaction(async (tx) => {
    await work.persist(tx, {
      videoId: ctx.videoId,
      workspaceId: work.workspaceId,
      frames: [entry],
    });
    await tx.charge({ action: 'image', units: 1, unitCost: work.unitCost });
    await tx.db
      .update(videoTable)
      .set({
        redraw: null,
        status: 'rendering',
        step: 'render',
        error: null,
        updated_at: sql`now()`,
      })
      .where(eq(videoTable.id, ctx.videoId));
    await tx.enqueue('render');
  });
}

function manifestEntryFor(
  frame: SceneFrame,
  key: string,
  idx: number,
): SceneFrameManifest {
  return {
    idx,
    key,
    prompt: frame.prompt,
    seed: frame.image.seed,
    adapter: frame.image.adapter,
    degradedFrom: [...frame.image.degradedFrom],
    width: frame.image.width,
    height: frame.image.height,
    bytes: frame.image.bytes.byteLength,
    sha256: createHash('sha256').update(frame.image.bytes).digest('hex'),
    correction: frame.correction,
    consistency: frame.consistency,
  };
}

function buildRedrawRequest(
  videoId: string,
  plan: ScenePlan,
  profile: StyleProfile,
  size: Size,
  redraw: RedrawState,
): ImageGenerationRequest {
  const planned = plan.scenes[redraw.sceneIdx];
  if (planned === undefined) {
    throw new StepFailure('internal', `redraw scene ${redraw.sceneIdx} is outside the plan`);
  }
  const nudge = redraw.prompt === undefined ? '' : `, ${redraw.prompt}`;
  try {
    return imageGenerationRequestSchema.parse({
      prompt: `${planned.imagePrompt}${nudge}`.slice(0, MAX_IMAGE_PROMPT_CHARS),
      negativePrompt: withRequiredNegatives(profile.negative),
      seed: sceneSeedFor(videoId, redraw.sceneIdx),
      size,
      style: profile,
    });
  } catch (error) {
    throw new StepFailure('internal', 'redraw cannot form a valid image request', {
      cause: error,
    });
  }
}

async function readSceneManifest(
  workspaceId: string,
  videoId: string,
): Promise<SceneManifest> {
  const path = resolveStorageKey(dataDir(), framesManifestKey(workspaceId, videoId));
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    throw new StepFailure(
      'internal',
      `could not read the scene manifest: ${messageOf(error)}`,
      { retryable: true, cause: error },
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new StepFailure('internal', 'stored scene manifest is not JSON', {
      cause: error,
    });
  }

  const manifest = sceneManifestSchema.safeParse(parsed);
  if (!manifest.success) {
    throw new StepFailure('internal', 'stored scene manifest is invalid', {
      cause: manifest.error,
    });
  }
  return manifest.data;
}

/** The other scenes' accepted histograms, decoded from their stored stills. */
async function loadReferenceHistograms(
  input: RedrawReferenceInput,
): Promise<number[][]> {
  const root = dataDir();
  const histograms: number[][] = [];
  for (const frame of input.manifest.frames) {
    if (frame.idx === input.skipIdx) continue;
    let decoded: { data: Uint8Array };
    try {
      decoded = await decodeFrame(resolveStorageKey(root, frame.key));
    } catch (error) {
      throw new StepFailure(
        'internal',
        `could not decode scene ${frame.idx} for the redraw reference: ${messageOf(error)}`,
        { retryable: true, cause: error },
      );
    }
    histograms.push(rgbHistogram(decoded.data));
  }
  return histograms;
}

export async function storeRedrawFrame(
  input: StoreRedrawFrameInput,
): Promise<{ readonly manifestKey: string }> {
  const root = dataDir();
  const framePath = resolveStorageKey(root, input.frame.key);
  await ensureParentPath(framePath);
  await writeFile(framePath, input.frame.bytes);

  const manifestKey = framesManifestKey(input.workspaceId, input.videoId);
  const manifestPath = resolveStorageKey(root, manifestKey);
  await ensureParentPath(manifestPath);
  await writeFile(
    manifestPath,
    `${JSON.stringify(input.manifest, null, 2)}\n`,
    'utf8',
  );
  return { manifestKey };
}

async function storeRedrawFrameSafely(
  store: StoreRedrawFrame,
  input: StoreRedrawFrameInput,
): Promise<{ readonly manifestKey: string }> {
  try {
    return await store(input);
  } catch (error) {
    throw new StepFailure(
      'internal',
      `could not store the redrawn frame: ${messageOf(error)}`,
      { retryable: true, cause: error },
    );
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Default process: draw once, then correct/guard and re-draw at most once. */
async function processSceneFrame(
  request: ImageGenerationRequest,
  options: ProcessSceneOptions,
): Promise<SceneFrame> {
  const generated: GeneratedImage = await options.draw.draw(request);
  return await postprocessScene(request, generated, {
    draw: options.draw,
    referenceHistograms: options.referenceHistograms,
  });
}

function buildRequests(
  videoId: string,
  plan: ScenePlan,
  profile: StyleProfile,
  size: Size,
): ImageGenerationRequest[] {
  const negativePrompt = withRequiredNegatives(profile.negative);
  try {
    return plan.scenes.map((planned, idx) =>
      imageGenerationRequestSchema.parse({
        prompt: planned.imagePrompt,
        negativePrompt,
        seed: sceneSeedFor(videoId, idx),
        size,
        style: profile,
      }),
    );
  } catch (error) {
    throw new StepFailure('internal', 'stored plan cannot form a valid image request', {
      cause: error,
    });
  }
}

function assertScenesMatchPlan(rows: readonly SceneRow[], plan: ScenePlan): SceneRow[] {
  if (rows.length !== plan.scenes.length) {
    throw new StepFailure(
      'internal',
      `stored scenes (${rows.length}) do not match the plan (${plan.scenes.length})`,
    );
  }
  const scenes = rows.map((value) => sceneRowSchema.parse(value));
  scenes.forEach((value, index) => {
    if (value.idx !== index) {
      throw new StepFailure('internal', `scene row ${index} has index ${value.idx}`);
    }
    if (value.text !== plan.scenes[index]?.text) {
      throw new StepFailure('internal', `scene row ${index} text does not match the plan`);
    }
  });
  return scenes;
}

function mapImageFailure(error: unknown, idx: number): StepFailure {
  if (error instanceof StepFailure) return error;
  if (error instanceof ImageChainError) {
    return new StepFailure('upstream_failed', `scene ${idx + 1}: ${error.message}`, {
      retryable: error.retryable,
      cause: error,
    });
  }
  return new StepFailure(
    'upstream_failed',
    `scene ${idx + 1} image failed: ${
      error instanceof Error ? error.message : String(error)
    }`,
    { retryable: true, cause: error },
  );
}

/** A disk write is infrastructure: same bytes can succeed on the next attempt. */
async function storeFramesSafely(
  store: StoreFrames,
  input: StoreFramesInput,
): Promise<StoredFrames> {
  try {
    return await store(input);
  } catch (error) {
    throw new StepFailure(
      'internal',
      `could not store scene frames: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { retryable: true, cause: error },
    );
  }
}
