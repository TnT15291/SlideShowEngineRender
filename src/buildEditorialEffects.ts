import { buildColorFilter, buildLetterboxFilter } from "./buildColorFilters";
import { canvasBackground, cssColor, quoteFilterPath } from "./ffmpegFilterHelpers";
import { toFfmpegPath } from "./fileUtils";
import { videoEncodeArgs } from "./quality";
import type { CompiledCaption, RenderSlideStep } from "./types";

// --- Dark film-look timeline scenes (memory_wall / dark_feather) ---
// Modeled on the "Dark Classic Minimalist Film Look" wedding-slideshow style:
// near-black background, a thin timeline rule, an elegant year + small caption
// lockup, and photos presented as physical prints / film negatives. Chain
// scenes with `slide_left` transitions for the pan-along-a-wall feel.

const WALL_LINE_Y = 0.62; // timeline rule, as a fraction of frame height

/** Deterministic side pick: even slide-id hash puts text left, photos right;
 *  odd mirrors the scene. Rename the slide id to flip a scene's layout. */
function textOnLeft(slideId: string): boolean {
  let sum = 0;
  for (let i = 0; i < slideId.length; i++) sum += slideId.charCodeAt(i);
  return sum % 2 === 0;
}

/** The thin timeline rule. Full-width for memory_wall (drawn under the photo
 *  layer); side-margin segments for dark_feather (drawn over the photo, so the
 *  gap makes it read as passing behind). */
export function lockupLineFilter(w: number, h: number, full: boolean): string {
  const lineY = Math.round(h * WALL_LINE_Y);
  const color = "0x8a8a8a@0.5";
  if (full) return `drawbox=x=0:y=${lineY}:w=${w}:h=2:color=${color}:t=fill`;
  const inset = Math.round(w * 0.115);
  return (
    `drawbox=x=0:y=${lineY}:w=${inset}:h=2:color=${color}:t=fill,` +
    `drawbox=x=${w - inset}:y=${lineY}:w=${inset}:h=2:color=${color}:t=fill`
  );
}

/** dark_feather's rule: both side margins for a centred photo (unchanged), only the
 *  open side for a photo set to one side — a segment on the photo's side would run
 *  straight across it. The drift moves the photo by up to FEATHER_SLACK px, so the
 *  segment stops short of the photo's leftmost/rightmost position. */
export function featherLineFilter(step: RenderSlideStep): string {
  const { width: w, height: h } = step;
  const { align } = featherParams(step);
  if (align === "center") return lockupLineFilter(w, h, false);
  const lineY = Math.round(h * WALL_LINE_Y);
  const color = "0x8a8a8a@0.5";
  const { px0, px1 } = featherGeometry(step);
  const gap = Math.round(w * 0.02);
  if (align === "left") {
    const x = Math.min(w, px1 + gap);
    return `drawbox=x=${x}:y=${lineY}:w=${Math.max(0, w - x)}:h=2:color=${color}:t=fill`;
  }
  const end = Math.max(0, px0 - FEATHER_SLACK - gap);
  return `drawbox=x=0:y=${lineY}:w=${end}:h=2:color=${color}:t=fill`;
}

/**
 * Role-anchored lockup text (replaces generic centered captions for these
 * effects): title = large serif name above the rule, subtitle = year sitting
 * just above the rule, caption = small line(s) below the rule. All texts share
 * one side margin and fade in/out over their caption window.
 */
export function lockupTextFilters(step: RenderSlideStep): string[] {
  const { width: w, height: h } = step;
  const lineY = Math.round(h * WALL_LINE_Y);
  const mx = Math.round(w * 0.045);
  // A dark_feather photo set to one side leaves the other side for the words; a centred
  // one (and memory_wall) keeps the old slide-id coin toss.
  const align = step.effect === "dark_feather" ? featherParams(step).align : "center";
  const left = align === "right" ? true : align === "left" ? false : textOnLeft(step.slideId);
  const x = left ? String(mx) : `w-text_w-${mx}`;

  const titles = step.captions.filter((c) => c.role === "title");
  const subtitles = step.captions.filter((c) => c.role === "subtitle");
  const smalls = step.captions.filter((c) => c.role === "caption");

  const out: string[] = [];
  const nearLine = Math.round(h * 0.022);
  const titleLift = subtitles.length > 0 ? Math.round(h * 0.12) : nearLine;
  for (const c of titles) {
    out.push(lockupDrawtext(c, x, `${lineY}-text_h-${titleLift}`, Math.round(h / 12)));
  }
  for (const c of subtitles) {
    out.push(lockupDrawtext(c, x, `${lineY}-text_h-${nearLine}`, Math.round(h / 22)));
  }
  smalls.forEach((c, i) => {
    const y = lineY + Math.round(h * 0.024) + i * Math.round(h * 0.052);
    out.push(lockupDrawtext(c, x, String(y), Math.round(h / 48)));
  });
  return out;
}

function lockupDrawtext(
  c: CompiledCaption,
  xExpr: string,
  yExpr: string,
  defaultSize: number
): string {
  const fontSize = c.size ?? defaultSize;
  const start = c.start;
  const end = c.start + c.duration;
  const fade = Math.min(0.4, c.duration / 2);
  const alpha =
    `if(lt(t,${start}),0,` +
    `if(lt(t,${start + fade}),(t-${start})/${fade},` +
    `if(lt(t,${end - fade}),1,` +
    `if(lt(t,${end}),(${end}-t)/${fade},0))))`;
  return [
    `drawtext=fontfile=${quoteFilterPath(toFfmpegPath(c.fontFile))}`,
    `textfile=${quoteFilterPath(toFfmpegPath(c.textFile))}`,
    `fontcolor=${cssColor(c.color)}`,
    `fontsize=${fontSize}`,
    `x=${xExpr}`,
    `y=${yExpr}`,
    `alpha='${alpha}'`,
  ].join(":");
}

export type FeatherAlign = "left" | "center" | "right";
export interface FeatherParams {
  /** "#rrggbb" the photo melts into; absent = black, exactly as before. */
  background?: string;
  /** Photo size as a fraction of the default 74%×76% box, 0.5..1. */
  scale: number;
  /** Where the photo sits; the lockup text takes the other side. */
  align: FeatherAlign;
}

const FEATHER_SIDE_MARGIN = 0.07; // of frame width, for a left/right photo

/** A recipe's dark_feather params (slide.params), read leniently: anything malformed
 *  falls back to the original centred-on-black scene rather than failing a render. */
export function featherParams(step: RenderSlideStep): FeatherParams {
  const raw = step.rendererParams || {};
  const hex = typeof raw.background === "string" ? /^#?([0-9a-fA-F]{6})$/.exec(raw.background.trim()) : null;
  const scale = typeof raw.scale === "number" && Number.isFinite(raw.scale) ? Math.min(1, Math.max(0.5, raw.scale)) : 1;
  const align: FeatherAlign = raw.align === "left" || raw.align === "right" ? raw.align : "center";
  return { ...(hex ? { background: `#${hex[1].toLowerCase()}` } : {}), scale, align };
}

/** "#rrggbb" -> limited-range BT.601 Y/Cb/Cr, the space geq sees after format=yuv444p. */
export function hexToYuv(hex: string): { y: number; cb: number; cr: number } {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return {
    y: Math.round(16 + (219 * (0.299 * r + 0.587 * g + 0.114 * b)) / 255),
    cb: Math.round(128 + (224 * (-0.168736 * r - 0.331264 * g + 0.5 * b)) / 255),
    cr: Math.round(128 + (224 * (0.5 * r - 0.418688 * g - 0.081312 * b)) / 255),
  };
}

const FEATHER_SLACK = 28; // horizontal drift room

/** Where the feathered photo sits, in the padded (w + slack) canvas the drift crops from. */
export function featherGeometry(step: RenderSlideStep) {
  const { width: w, height: h } = step;
  const { scale, align } = featherParams(step);
  const ar =
    step.srcWidth && step.srcHeight ? step.srcWidth / step.srcHeight : 1.5;
  const maxW = w * 0.74 * scale;
  const maxH = h * 0.76 * scale;
  const innerW = 2 * Math.round(Math.min(maxW, maxH * ar) / 2);
  const innerH = 2 * Math.round(innerW / ar / 2);
  const padW = w + FEATHER_SLACK;
  const margin = Math.round(w * FEATHER_SIDE_MARGIN);
  const px0 = align === "left"
    ? margin + FEATHER_SLACK
    : align === "right"
      ? padW - innerW - margin
      : Math.round((padW - innerW) / 2);
  const py0 = Math.round((h - innerH) / 2);
  return { innerW, innerH, padW, px0, py0, px1: px0 + innerW, py1: py0 + innerH };
}

/**
 * Dark feather: the photo at its own aspect (sized from the probed source
 * dimensions — no crop), its edges melting into the background via a
 * luma/chroma ramp, with a slow eased horizontal drift. The background is black
 * unless the recipe names one (params.background); the photo is centred at full
 * size unless it asks for a smaller one (params.scale) set to one side
 * (params.align). Four recipes opened on the identical centred-on-black frame
 * (SSIM 0.90–0.96 between them on the same photo) before they could ask.
 */
export function darkFeatherFilter(step: RenderSlideStep): string {
  const { width: w, height: h, fps, duration } = step;
  const { background } = featherParams(step);
  const { innerW, innerH, padW, px0, py0, px1, py1 } = featherGeometry(step);
  const slack = FEATHER_SLACK;
  const feather = Math.round(Math.min(w, h) * 0.05);

  // 0 outside the photo, ramping to 1 `feather` px inside its edges.
  const ramp =
    `clip((min(min(X-${px0},${px1}-X),min(Y-${py0},${py1}-Y)))/${feather},0,1)`;

  const t = `min(t/${duration.toFixed(4)},1)`;
  const drift = `(${t}*${t}*(3-2*${t}))`;

  // Fading toward black is fading luma to 0; toward any other colour each plane fades
  // to that colour's own value. Black keeps its original expression byte for byte.
  const toward = background ? hexToYuv(background) : null;
  const planes = toward
    ? `geq=lum='${toward.y}+(lum(X,Y)-${toward.y})*${ramp}':` +
      `cb='${toward.cb}+(cb(X,Y)-${toward.cb})*${ramp}':` +
      `cr='${toward.cr}+(cr(X,Y)-${toward.cr})*${ramp}',`
    : `geq=lum='lum(X,Y)*${ramp}':` +
      `cb='128+(cb(X,Y)-128)*${ramp}':` +
      `cr='128+(cr(X,Y)-128)*${ramp}',`;

  return (
    `scale=${innerW}:${innerH},setsar=1,` +
    `pad=${padW}:${h}:${px0}:${py0}:color=${background ? `0x${background.slice(1)}` : "black"},` +
    `format=yuv444p,` +
    planes +
    `crop=${w}:${h}:x='${slack}-${slack}*${drift}':y=0,` +
    `fps=${fps},format=yuv420p`
  );
}

// One scatter arrangement per photo count. cx/cy = card center (fractions of
// the frame), fh = photo height fraction, deg = tilt, ar = crop aspect,
// film = negative-style frame (vs white print). Tuned so clusters stay clear
// of the text side (left) — the whole scene mirrors when text sits right.
interface WallSlot {
  cx: number;
  cy: number;
  fh: number;
  deg: number;
  ar: number;
  film: boolean;
}

const WALL_LAYOUTS: Record<number, WallSlot[]> = {
  1: [{ cx: 0.66, cy: 0.44, fh: 0.52, deg: -2.2, ar: 1.35, film: true }],
  2: [
    { cx: 0.57, cy: 0.35, fh: 0.4, deg: -3, ar: 0.82, film: true },
    { cx: 0.76, cy: 0.56, fh: 0.38, deg: 2.5, ar: 1.4, film: false },
  ],
  3: [
    { cx: 0.54, cy: 0.27, fh: 0.33, deg: -3, ar: 1.42, film: false },
    { cx: 0.72, cy: 0.36, fh: 0.36, deg: 2, ar: 0.8, film: true },
    { cx: 0.62, cy: 0.64, fh: 0.34, deg: -2, ar: 1.35, film: true },
  ],
  4: [
    { cx: 0.5, cy: 0.28, fh: 0.32, deg: -2.5, ar: 1.4, film: false },
    { cx: 0.67, cy: 0.25, fh: 0.31, deg: 3, ar: 0.82, film: true },
    { cx: 0.57, cy: 0.6, fh: 0.33, deg: -1.8, ar: 1.35, film: true },
    { cx: 0.79, cy: 0.55, fh: 0.33, deg: 2.2, ar: 0.8, film: false },
  ],
  5: [
    { cx: 0.48, cy: 0.28, fh: 0.3, deg: -2.5, ar: 1.4, film: false },
    { cx: 0.64, cy: 0.24, fh: 0.29, deg: 3, ar: 0.82, film: true },
    { cx: 0.55, cy: 0.6, fh: 0.31, deg: -1.8, ar: 1.35, film: true },
    { cx: 0.76, cy: 0.56, fh: 0.31, deg: 2.2, ar: 0.8, film: false },
    { cx: 0.88, cy: 0.28, fh: 0.28, deg: -3, ar: 0.84, film: true },
  ],
  6: [
    { cx: 0.48, cy: 0.27, fh: 0.28, deg: -2.5, ar: 1.4, film: false },
    { cx: 0.66, cy: 0.24, fh: 0.27, deg: 2.5, ar: 0.82, film: true },
    { cx: 0.84, cy: 0.28, fh: 0.27, deg: -2, ar: 1.35, film: false },
    { cx: 0.5, cy: 0.61, fh: 0.28, deg: 2, ar: 0.82, film: true },
    { cx: 0.69, cy: 0.58, fh: 0.29, deg: -2.2, ar: 1.4, film: false },
    { cx: 0.87, cy: 0.62, fh: 0.27, deg: 2.5, ar: 0.84, film: true },
  ],
};

/** Cover-crop one photo into its slot and frame it as a white print or a
 *  film negative (charcoal border, faint outline, sprocket holes). */
function wallCardFilter(slot: WallSlot, h: number): { chain: string; outerW: number; outerH: number } {
  const ih = Math.round(h * slot.fh);
  const iw = Math.round(ih * slot.ar);
  const parts: string[] = [
    `scale=${iw}:${ih}:force_original_aspect_ratio=increase,crop=${iw}:${ih}`,
  ];

  let outerW: number;
  let outerH: number;
  // Every small archive photo uses the same slim ivory matte. Mixing white prints
  // and branded negative frames inside one wall made one template look like two kits.
  const b = Math.max(6, Math.round(ih * 0.025));
  outerW = iw + b * 2;
  outerH = ih + b * 2;
  parts.push(`pad=${outerW}:${outerH}:${b}:${b}:color=0xfaf6ed`);

  const rad = (slot.deg * Math.PI) / 180;
  parts.push(
    `setsar=1,format=rgba,` +
      `rotate=${rad.toFixed(5)}:c=none:ow=rotw(${rad.toFixed(5)}):oh=roth(${rad.toFixed(5)})`
  );

  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  return {
    chain: parts.join(","),
    outerW: Math.ceil(cos * outerW + sin * outerH),
    outerH: Math.ceil(sin * outerW + cos * outerH),
  };
}

function sprocketHoles(
  outerW: number,
  outerH: number,
  rail: number,
  dir: "horizontal" | "vertical"
): string {
  const boxes: string[] = [];
  if (dir === "horizontal") {
    const holeW = Math.round(outerW * 0.06);
    const holeH = Math.round(rail * 0.48);
    const stepX = outerW / 5;
    const firstX = Math.round((stepX - holeW) / 2);
    const yTop = Math.round((rail - holeH) / 2);
    const yBot = outerH - rail + yTop;
    for (let i = 0; i < 5; i++) {
      const x = firstX + Math.round(i * stepX);
      boxes.push(`drawbox=x=${x}:y=${yTop}:w=${holeW}:h=${holeH}:color=0x2b2b2b:t=fill`);
      boxes.push(`drawbox=x=${x}:y=${yBot}:w=${holeW}:h=${holeH}:color=0x2b2b2b:t=fill`);
    }
  } else {
    const holeH = Math.round(outerH * 0.06);
    const holeW = Math.round(rail * 0.48);
    const stepY = outerH / 4;
    const firstY = Math.round((stepY - holeH) / 2);
    const xLeft = Math.round((rail - holeW) / 2);
    const xRight = outerW - rail + xLeft;
    for (let i = 0; i < 4; i++) {
      const y = firstY + Math.round(i * stepY);
      boxes.push(`drawbox=x=${xLeft}:y=${y}:w=${holeW}:h=${holeH}:color=0x2b2b2b:t=fill`);
      boxes.push(`drawbox=x=${xRight}:y=${y}:w=${holeW}:h=${holeH}:color=0x2b2b2b:t=fill`);
    }
  }
  return boxes.join(",");
}

function buildMemoryWallFilter(step: RenderSlideStep): string {
  const { width: w, height: h, fps, duration } = step;
  const mirror = !textOnLeft(step.slideId);
  const slots = WALL_LAYOUTS[Math.min(step.inputs.length, 6)];
  const filters: string[] = [];

  filters.push(
    `color=c=${canvasBackground(step)}:s=${w}x${h}:r=${fps}:d=${duration}[wbgbase]`,
    `[wbgbase]${lockupLineFilter(w, h, true)}[wbg]`,
    `color=c=black@0.0:s=${w}x${h}:r=${fps}:d=${duration},format=rgba[wcv0]`
  );

  slots.forEach((raw, i) => {
    const slot = mirror ? { ...raw, cx: 1 - raw.cx, deg: -raw.deg } : raw;
    const card = wallCardFilter(slot, h);
    const x = Math.round(slot.cx * w - card.outerW / 2);
    const y = Math.round(slot.cy * h - card.outerH / 2);
    filters.push(`[${i}:v]${card.chain}[wc${i}]`);
    filters.push(`[wcv${i}][wc${i}]overlay=${x}:${y}[wcv${i + 1}]`);
  });

  // The whole photo cluster drifts ~26px with smoothstep easing; text stays put.
  const t = `min(t/${duration.toFixed(4)},1)`;
  const drift = `(${t}*${t}*(3-2*${t}))`;
  filters.push(
    `[wbg][wcv${slots.length}]overlay=x='-13+26*${drift}':y=0:shortest=1,` +
      `fps=${fps},format=yuv420p[wall0]`
  );

  const post = [
    buildColorFilter(step.color),
    buildLetterboxFilter(step.color, w, h),
    ...lockupTextFilters(step),
  ].filter((f): f is string => Boolean(f));
  let current = "wall0";
  post.forEach((filter, i) => {
    const next = `wall${i + 1}`;
    filters.push(`[${current}]${filter}[${next}]`);
    current = next;
  });
  filters.push(`[${current}]trim=duration=${duration},fps=${fps},format=yuv420p[vout]`);

  return filters.join(";");
}

export function buildMemoryWallArgs(step: RenderSlideStep): string[] {
  const slots = WALL_LAYOUTS[Math.min(step.inputs.length, 6)];
  const inputs: string[] = [];
  for (const input of step.inputs.slice(0, slots.length)) {
    inputs.push("-loop", "1", "-t", String(step.duration), "-i", input);
  }

  return [
    "-y",
    ...inputs,
    "-filter_complex",
    buildMemoryWallFilter(step),
    "-map",
    "[vout]",
    "-t",
    String(step.duration),
    ...videoEncodeArgs(step.quality, step.fps),
    step.output,
  ];
}
