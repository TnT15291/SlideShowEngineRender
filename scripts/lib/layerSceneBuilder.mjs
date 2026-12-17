import { principalSlotId } from "./templatePhotoRequests.mjs";

// ---- closing inset: keep the frame on the photograph -------------------------------
//
// The renderer protects faces (src/faceSafeFraming.ts): when a cover crop would cut more
// than FACE_SAFE_MAX_CROP_LOSS of a detected face it switches the layer to "contain", and
// a framed inset then shows a small photo floating inside an empty gold arch. A recipe
// cannot know the ending photo's shape when it is written, so the inset rect is the SPACE
// the photo may use: when cutting it to that rect would trip the renderer, the box moves
// toward the photo's own aspect — only as far as it must — and stays centred in the rect.
// The two helpers below are the renderer's own arithmetic (src/imageSize.ts), ported.
const DEFAULT_MAX_CROP_LOSS = 0.18;
const CROP_LOSS_HEADROOM = 0.9; // stay under the renderer's bar, not on it

function coverCropWindowFraction(size, frameWidth, frameHeight) {
  if (!size || size.width <= 0 || size.height <= 0 || frameWidth <= 0 || frameHeight <= 0) {
    return { widthFrac: 1, heightFrac: 1 };
  }
  const scale = Math.max(frameWidth / size.width, frameHeight / size.height);
  return {
    widthFrac: Math.min(1, frameWidth / (size.width * scale)),
    heightFrac: Math.min(1, frameHeight / (size.height * scale)),
  };
}

export function faceCropLoss(faceBox, size, frameWidth, frameHeight, focusX = 0.5, focusY = 0.5) {
  const faceArea = faceBox.width * faceBox.height;
  if (faceArea <= 0) return 0;
  const { widthFrac, heightFrac } = coverCropWindowFraction(size, frameWidth, frameHeight);
  const fx = Math.min(1, Math.max(0, focusX));
  const fy = Math.min(1, Math.max(0, focusY));
  const windowX0 = fx * (1 - widthFrac);
  const windowY0 = fy * (1 - heightFrac);
  const overlapWidth = Math.max(0, Math.min(faceBox.x + faceBox.width, windowX0 + widthFrac) - Math.max(faceBox.x, windowX0));
  const overlapHeight = Math.max(0, Math.min(faceBox.y + faceBox.height, windowY0 + heightFrac) - Math.max(faceBox.y, windowY0));
  return 1 - (overlapWidth * overlapHeight) / faceArea;
}

function maxCropLossFromEnv() {
  const raw = process.env.FACE_SAFE_MAX_CROP_LOSS;
  const n = raw ? Number(raw) : DEFAULT_MAX_CROP_LOSS;
  return Number.isFinite(n) ? n : DEFAULT_MAX_CROP_LOSS;
}

/**
 * The box an inset photo should occupy inside `rect`. Unchanged when the renderer will
 * cover-crop it as authored; otherwise the largest box inside `rect`, centred, whose
 * aspect lies as close to the rect's as the face allows (at the photo's own aspect
 * nothing is cropped, so a box always exists).
 * @param {{x:number,y:number,width:number,height:number}} rect
 * @param {{w:number,h:number,faceBoxEstimate?:object,focusX?:number,focusY?:number}} photo
 */
export function fitInsetToPhoto(rect, photo, maxLoss = maxCropLossFromEnv()) {
  const face = photo?.faceBoxEstimate;
  if (!face || !(photo.w > 0 && photo.h > 0) || maxLoss <= 0) return rect;
  const size = { width: photo.w, height: photo.h };
  const fx = photo.focusX ?? 0.5, fy = photo.focusY ?? 0.45;
  const bar = maxLoss * CROP_LOSS_HEADROOM;
  const lossOf = (w, h) => faceCropLoss(face, size, w, h, fx, fy);
  if (lossOf(rect.width, rect.height) <= bar) return rect;
  const rectAspect = rect.width / rect.height, photoAspect = photo.w / photo.h;
  const boxFor = (aspect) => (aspect >= rectAspect
    ? { width: rect.width, height: rect.width / aspect }
    : { width: rect.height * aspect, height: rect.height });
  const aspectAt = (t) => Math.exp(Math.log(rectAspect) + t * (Math.log(photoAspect) - Math.log(rectAspect)));
  let lo = 0, hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    const box = boxFor(aspectAt(mid));
    if (lossOf(box.width, box.height) <= bar) hi = mid; else lo = mid;
  }
  const box = boxFor(aspectAt(hi));
  const width = Math.floor(box.width), height = Math.floor(box.height);
  return {
    ...rect,
    x: Math.round(rect.x + (rect.width - width) / 2),
    y: Math.round(rect.y + (rect.height - height) / 2),
    width,
    height,
  };
}

/** A frame cut for the authored rect may not fit the box it ended up on: no corner may
 *  round past half the box's short side (the renderer's own radius limit). */
export function clampFrameToBox(frame, width, height) {
  if (!frame || frame.radius == null) return frame;
  const limit = Math.floor(Math.min(width, height) / 2);
  const radius = Array.isArray(frame.radius) ? frame.radius.map((r) => Math.min(r, limit)) : Math.min(frame.radius, limit);
  return { ...frame, radius };
}

export function createLayerSceneBuilder({
  library,
  libraryPath,
  endingPhoto,
  heroPhoto,
  getExpandedScenes,
  getGlobalAssignments,
  take,
  claimPhoto,
  pic,
  rect,
  libTheme,
  resolveColor,
  resolveFrame,
  photoStart,
  copyMap,
  pickVariant,
  fill,
  resolveFont,
  defaultTextColor,
  contrastingInk = () => "#FFFFFF",
  textStart,
  txt,
}) {
  function buildLayerSceneFromLayout(scene) {
    // The recipe's own geometry when the scene names a look, the library's when it does
    // not — lib/lookResolver.mjs settled that upstream, before the photo budget was solved.
    // The lookup stays as the fallback for callers that build a scene without resolving it.
    const layout = scene.resolvedLayout
      || (library.layouts || []).find((l) => l.id === scene.layout);
    if (!layout) throw new Error(`Scene ${scene.id}: unknown layout '${scene.layout}' (not in ${libraryPath})`);
    const canvas = library.meta?.canvas || { width: 1920, height: 1080 };
    const isClosing = scene.durationRole === "closing";
    // The closing card shows the reserved ending photo, never one from the pool. HOW it
    // shows it is the recipe's (lookResolver I5): full-bleed under a scrim (the default,
    // and all any closing could do before), inset in a frame on the recipe's paper, or
    // not at all. Before this, every recipe ended on the same desaturated photo with the
    // same white names — measured at SSIM ≥ 0.9 between 113 of 300 recipe pairs.
    const closing = isClosing ? (scene.resolvedClosing || {}) : null;
    const backdrop = closing?.backdrop || "photo";
    const bg = isClosing
      ? (backdrop === "photo"
        ? { type: "photo_full_bleed", slot: "__bookend" }
        : closing.fill ? { type: "solid", color: closing.fill } : (layout.background?.type === "photo_full_bleed" ? { type: "cream" } : (layout.background || { type: "cream" })))
      : (layout.background || { type: "cream" });
    const bgSlotId = bg.type === "photo_full_bleed" ? bg.slot : null;
    const defOf = (id) => (scene.photoSlots || []).find((s) => s.slot === id) || {};
    const layers = [];

    // Every text layer used to hard-code animation:"fade" — the engine has always
    // supported slide_up/down/left/right (src/types.ts LayerAnimation) but nothing
    // ever asked for them. Peak/montage beats now pop in (slide_up, matching the
    // motion planner's own "peak -> snap easing" convention); the closing card stays
    // fade (a settled ending, not another entrance); everything else slides in toward
    // its own reading alignment, which is a fade-adjacent, always-safe motion.
    function textAnimation(align) {
      if (isClosing) return "fade";
      if (scene.transitionRole === "peak" || scene.durationRole === "montage" || scene.arcBeat === "peak") return "slide_up";
      if (align === "left") return "slide_right";
      if (align === "right") return "slide_left";
      return "fade";
    }

    // 1) background: full-bleed photo or a solid theme fill.
    if (bg.type === "photo_full_bleed") {
      const slot = (layout.photoSlots || []).find((s) => s.id === bgSlotId)
        || { x: 0, y: 0, width: canvas.width, height: canvas.height };
      const def = defOf(bgSlotId);
      const file = isClosing ? endingPhoto.file : (scene === getExpandedScenes()?.[0] ? heroPhoto.file
        : getGlobalAssignments().get(`${scene.id}:${bgSlotId}`)?.[0] || take({ orient: def.orient }, 1));
      if (!isClosing && file === heroPhoto.file) { claimPhoto(file, heroPhoto); }
      layers.push(pic(file, slot.x, slot.y, slot.width, slot.height, {
        fit: def.fit || slot.fit || "cover",
        ...(def.motion ? { motion: def.motion } : {}),
        ...(scene.resolvedTreatment ? { treatment: scene.resolvedTreatment } : {}),
      }, scene, { isHero: true, isBackground: true }));
      if (isClosing) {
        const scrim = closing.scrim || {};
        const band = Number.isFinite(scrim.width) ? scrim : { x: 0, y: 0, width: canvas.width, height: canvas.height };
        layers.push(rect(band.x, band.y, band.width, band.height, resolveColor(scrim.color || "#000000"), scrim.opacity ?? 0.42));
      }
    } else {
      const bgColor = bg.type === "cream"
        ? (libTheme().background || "#FBF6ED")
        : resolveColor(bg.color || "#000000");
      layers.push(rect(0, 0, canvas.width, canvas.height, bgColor, 1));
      if (isClosing && backdrop === "inset") {
        const p = fitInsetToPhoto(closing.photo, endingPhoto);
        const frame = clampFrameToBox(resolveFrame(closing.frame), p.width, p.height);
        layers.push(pic(endingPhoto.file, p.x, p.y, p.width, p.height, {
          fit: "cover",
          ...(frame ? { frame } : {}),
          ...(p.rotation != null ? { rotation: p.rotation } : {}),
          ...(scene.resolvedTreatment ? { treatment: scene.resolvedTreatment } : {}),
        }, scene, { isHero: true }));
      }
    }
    // What the names sit on decides their colour. Over a photo: white, unless the scrim is
    // light AND dense enough to be the surface the eye reads them against.
    const closingInk = !isClosing ? null
      : closing.ink ? resolveColor(closing.ink)
        : backdrop === "photo"
          ? ((closing.scrim?.opacity ?? 0.42) >= 0.55 ? contrastingInk(resolveColor(closing.scrim?.color || "#000000")) : "#FFFFFF")
          : contrastingInk(bg.type === "cream" ? (libTheme().background || "#FBF6ED") : resolveColor(bg.color));

    // 2) panels (scrims / title pills), drawn above the background. Panels with
    //    z:"over_photos" wait until after the photo layers (e.g. a scrim that
    //    must darken foreground photos so text stays legible).
    const allPanels = layout.panels || [];
    for (const p of allPanels.filter((p) => p.z !== "over_photos")) {
      layers.push(rect(p.x, p.y, p.width, p.height, resolveColor(p.color), p.opacity ?? 1));
    }

    // 3) photo slots: the layout drives how many + where; the scene refines
    //    which photo lands in each (orientation, quality, motion, frame).
    let pIdx = 0;
    const isOpening = scene === getExpandedScenes()?.[0];
    for (const slot of layout.photoSlots || []) {
      if (slot.id === bgSlotId) continue;
      const def = defOf(slot.id);
      // The opening's principal photo is the hero — reserved out of the pool precisely so
      // it lands here. Claim it, or the reservation strands a photo the pool needs.
      const file = (isOpening && slot.id === principalSlotId(layout))
        ? heroPhoto.file
        : getGlobalAssignments().get(`${scene.id}:${slot.id}`)?.[0] || take({ orient: def.orient }, 1);
      if (isOpening && file === heroPhoto.file) { claimPhoto(file, heroPhoto); }
      // The look's frame sits between the scene's own and the layout's: a recipe dresses
      // every slot of a look the same way, and a scene may still overrule one slot.
      const frame = resolveFrame(def.frame || scene.resolvedFrame || slot.frame);
      const anim = def.animation || slot.suggestedAnimation;
      const animated = anim && anim !== "none";
      layers.push(pic(file, slot.x, slot.y, slot.width, slot.height, {
        fit: def.fit || slot.fit || "cover",
        ...(def.motion ? { motion: def.motion } : {}),
        ...(frame ? { frame } : {}),
        ...(scene.resolvedTreatment ? { treatment: scene.resolvedTreatment } : {}),
        ...(slot.rotation != null ? { rotation: slot.rotation } : {}),
        ...(animated ? { animation: anim, start: photoStart(pIdx, scene) } : {}),
      }, scene, { isHero: slot.id === "hero" || def.quality === "best" }));
      pIdx++;
    }

    // 4) panels layered over the photos (text-legibility scrims).
    for (const p of allPanels.filter((p) => p.z === "over_photos")) {
      layers.push(rect(p.x, p.y, p.width, p.height, resolveColor(p.color), p.opacity ?? 1));
    }

    // 5) optional full-frame decor PNG (1920x1080 wedding frame) under the text.
    if (scene.frameOverlay) {
      layers.push({
        type: "image", path: scene.frameOverlay,
        x: 0, y: 0, width: canvas.width, height: canvas.height,
        fit: "stretch",
      });
    }

    // 6) text slots: only render the ones this scene supplies copy for.
    for (const slot of layout.textSlots || []) {
      // An AI-written copy map (node B) may override the recipe's canned line, but
      // ONLY for a slot the layout already has. Keys it does not have are never
      // looked up, so an invented scene or slot cannot conjure a text layer.
      const override = copyMap[scene.id]?.[slot.id];
      const slotKey = `${scene.id}:${slot.id}`;
      const raw = typeof override === "string" && override
        ? override
        : pickVariant(scene.text ? scene.text[slot.id] : undefined, slotKey);
      const obj = raw && typeof raw === "object" ? raw : null;
      const value = fill(obj ? pickVariant(obj.value, `${slotKey}:value`) : raw);
      if (!value) continue;
      const role = obj?.fontRole || slot.fontRole || "body";
      const align = slot.align || "left";
      layers.push(txt(
        value,
        resolveFont(role),
        slot.x, slot.y, slot.width, slot.height,
        obj?.sizePx || slot.sizePx || 40,
        obj?.color || slot.color || (isClosing ? closingInk : defaultTextColor(slot, layout)),
        align,
        {
          ...(slot.lineSpacing ? { lineSpacing: slot.lineSpacing } : {}),
          animation: textAnimation(align),
          start: textStart(slot.role),
        }
      ));
    }

    return { effect: "layer_scene", captions: [], layers };
  }

  return buildLayerSceneFromLayout;
}