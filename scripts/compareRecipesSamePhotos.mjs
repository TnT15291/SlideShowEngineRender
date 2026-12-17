// Render every recipe on ONE photo set and measure how alike the films look.
//
// Why this exists: the recipe metrics (photoArrangementKey, perceptualSignature) count
// differences a customer never sees — a photo at x=1040 vs x=1120 is "a distinct
// arrangement" to the ratchet and the same film to a couple. Measured on real renders of
// one couple, six recipes ended on a closing frame with SSIM 0.95–0.96 against each other,
// and nine recipes share one font pair, one theme and one grade. The catalogue previews
// hide this, because each preview uses its own staged photographs. This script takes the
// photographs out of the comparison so that only the recipe is left to differ.
//
// What it does, per recipe, on the SAME photos.json:
//   chooseTier1Direction → applyStoryTemplate → fitTextInTimeline   (the template tier's path)
//   → sample the opening, three body scenes and the closing → render them as one short
//   draft film → pull the middle frame of each.
// Then, between every pair of recipes:
//   - structure: SSIM of the frames at the same position (layout, background, type block)
//   - palette:   RGB-histogram intersection at the same position (the "look" at a glance)
//   - the most alike frame pair at ANY positions (one recipe's opening reused as another's body)
//
// Findings:
//   duplicate-frame  some frame of A and some frame of B are near-identical (SSIM ≥ --dup)
//   sibling-look     A and B match on structure AND palette across the BODY scenes
//                    (bookends are left to duplicate-frame, or one shared closing would
//                    count twice and make every pair look like siblings)
//
// The work is isolated in temp/: applyStoryTemplate WRITES photo-assignment.json,
// tier1_color.json, … into its --analysis-dir, so pointing it at a project's analysis
// folder would overwrite that project's state.
//
// Usage:
//   node scripts/compareRecipesSamePhotos.mjs --project projects/tuan-tien
//   node scripts/compareRecipesSamePhotos.mjs --photos path/photos.json --brief path/brief.json
//   ... --recipes warm-film-01,modern-teal-01      only these recipes
//   ... --reuse                                    reuse frames from a previous run (no render)
//   ... --positions opening,closing                render/compare only these positions (fast
//                                                  iteration on bookends; cannot write a baseline)
//   ... --write-baseline                           accept today's findings as the debt ledger
//   ... --check                                    exit 1 on any finding not in the baseline
//
// Output (default analysis/recipe-similarity/, gitignored): report.json, contact-sheet.jpg,
// frames/<recipe>/<position>.jpg, baseline.json.
//
// Frames from --reuse are only as fresh as the run that made them: a renderer or recipe
// change since then is NOT seen. Re-render before trusting a --check after such changes.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const POSITIONS = ["opening", "body25", "body50", "body75", "closing"];
export const BODY = ["body25", "body50", "body75"];
// siblingSsim / siblingPalette: calibrated 2026-12-16 on 25 recipes × one 85-photo set
// (300 pairs). Body structure p50 0.19 / p97 0.32, body palette p50 0.42 / p97 0.72. A
// pair is a sibling only when it is a top-3% outlier on BOTH axes, so "both cream" or
// "both cards" alone never flags. Recalibrate if the photo set changes.
export const DEFAULT_THRESHOLDS = { dup: 0.9, siblingSsim: 0.32, siblingPalette: 0.72 };

const SSIM_W = 160, SSIM_H = 90;   // structure is judged at layout scale, not texture scale
const TILE_W = 320, TILE_H = 180;  // contact-sheet tile, also the histogram source
const BINS = 4;                    // per channel → 64-bin RGB histogram

// ---------- pure measurement (unit-tested) ----------

/** Pick slide indices for the five positions: first, last, and three body points. */
export function sampleSlideIndices(count) {
  if (count <= 0) return [];
  const last = count - 1;
  const body = (fraction) => Math.min(Math.max(Math.round(fraction * last), Math.min(1, last)), Math.max(last - 1, 0));
  return [0, body(0.25), body(0.5), body(0.75), last];
}

/** SSIM on 8-bit gray images of equal size, 8×8 windows at stride 4 (the ffmpeg ssim filter's grid). */
export function ssimGray(a, b, width, height) {
  if (a.length !== width * height || b.length !== width * height) throw new Error("ssimGray: size mismatch");
  const C1 = (0.01 * 255) ** 2, C2 = (0.03 * 255) ** 2, N = 64;
  let total = 0, windows = 0;
  for (let y = 0; y + 8 <= height; y += 4) {
    for (let x = 0; x + 8 <= width; x += 4) {
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      for (let dy = 0; dy < 8; dy++) {
        let i = (y + dy) * width + x;
        for (let dx = 0; dx < 8; dx++, i++) {
          const va = a[i], vb = b[i];
          sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb;
        }
      }
      const ma = sa / N, mb = sb / N;
      const va = saa / N - ma * ma, vb = sbb / N - mb * mb, cov = sab / N - ma * mb;
      total += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
      windows++;
    }
  }
  return windows ? total / windows : 1;
}

/** Normalised RGB histogram (BINS³ bins) of an rgb24 buffer. */
export function rgbHistogram(rgb) {
  const hist = new Float64Array(BINS ** 3);
  const pixels = rgb.length / 3, shift = 8 - Math.log2(BINS);
  for (let i = 0; i < rgb.length; i += 3) {
    hist[((rgb[i] >> shift) * BINS + (rgb[i + 1] >> shift)) * BINS + (rgb[i + 2] >> shift)] += 1 / pixels;
  }
  return hist;
}

export function histogramIntersection(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.min(a[i], b[i]);
  return sum;
}

const mean = (values) => (values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0);
const round = (value) => Math.round(value * 1000) / 1000;

/**
 * Compare recipes. `frames` maps recipeId → { [position]: { gray, hist } }.
 * Returns per-pair numbers and findings; a finding's `key` is stable across runs so a
 * baseline can recognise it.
 */
export function compareRecipes(frames, thresholds = DEFAULT_THRESHOLDS) {
  const ids = Object.keys(frames).sort();
  const pairs = [], findings = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = frames[ids[i]], b = frames[ids[j]];
      // Every position of A against every position of B, once.
      const grid = [];
      for (const pa of POSITIONS) {
        for (const pb of POSITIONS) {
          if (a[pa] && b[pb]) grid.push({ pa, pb, ssim: round(ssimGray(a[pa].gray, b[pb].gray, SSIM_W, SSIM_H)) });
        }
      }
      const matched = {}, palette = {};
      for (const pos of POSITIONS) {
        if (!a[pos] || !b[pos]) continue;
        matched[pos] = grid.find((cell) => cell.pa === pos && cell.pb === pos).ssim;
        palette[pos] = round(histogramIntersection(a[pos].hist, b[pos].hist));
      }
      const top = grid.reduce((x, y) => (y.ssim > x.ssim ? y : x), grid[0]);
      const best = top ? { ssim: top.ssim, a: top.pa, b: top.pb } : { ssim: 0, a: null, b: null };
      const bodyOf = (byPosition) => round(mean(BODY.filter((pos) => byPosition[pos] !== undefined).map((pos) => byPosition[pos])));
      const pair = {
        a: ids[i], b: ids[j],
        structure: round(mean(Object.values(matched))),
        palette: round(mean(Object.values(palette))),
        bodyStructure: bodyOf(matched),
        bodyPalette: bodyOf(palette),
        matched, paletteByPosition: palette, mostAlike: best,
      };
      pairs.push(pair);
      // Every frame pair over the bar, not only the best one: a shared closing AND a
      // shared opening are two problems, and fixing one must not hide the other.
      for (const { pa, pb, ssim } of grid) {
        if (ssim >= thresholds.dup) {
          findings.push({ rule: "duplicate-frame", key: `duplicate-frame|${ids[i]}:${pa}|${ids[j]}:${pb}`, a: ids[i], b: ids[j], positions: [pa, pb], ssim });
        }
      }
      if (pair.bodyStructure >= thresholds.siblingSsim && pair.bodyPalette >= thresholds.siblingPalette) {
        findings.push({ rule: "sibling-look", key: `sibling-look|${ids[i]}|${ids[j]}`, a: ids[i], b: ids[j], structure: pair.bodyStructure, palette: pair.bodyPalette });
      }
    }
  }
  pairs.sort((x, y) => y.bodyStructure + y.bodyPalette - (x.bodyStructure + x.bodyPalette));
  return { pairs, findings };
}

/** Findings not in the baseline (new debt) and baseline keys no longer found (paid debt). */
export function diffAgainstBaseline(findings, baselineKeys) {
  const known = new Set(baselineKeys), current = new Set(findings.map((f) => f.key));
  return {
    added: findings.filter((f) => !known.has(f.key)),
    resolved: [...known].filter((key) => !current.has(key)).sort(),
  };
}

// ---------- orchestration ----------

const root = process.cwd();
const node = process.execPath;
const argv = process.argv.slice(2);
const arg = (flag, fallback = "") => { const i = argv.indexOf(flag); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback; };
const has = (flag) => argv.includes(flag);
const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";

function run(command, args, label) {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 });
  if (result.status !== 0) throw new Error(`${label} failed:\n${(result.stderr || result.stdout || "").slice(-4000)}`);
  return result;
}

function decodeRgb(file, width, height) {
  const result = spawnSync(ffmpeg, ["-v", "error", "-i", file, "-vf", `scale=${width}:${height}:flags=area`, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { maxBuffer: 1 << 26 });
  if (result.status !== 0 || result.stdout.length !== width * height * 3) throw new Error(`cannot decode ${file}`);
  return result.stdout;
}

function toGray(rgb) {
  const gray = new Uint8Array(rgb.length / 3);
  for (let i = 0, p = 0; i < rgb.length; i += 3, p++) gray[p] = Math.round(0.299 * rgb[i] + 0.587 * rgb[i + 1] + 0.114 * rgb[i + 2]);
  return gray;
}

function fingerprint(photosFile) {
  const doc = JSON.parse(fs.readFileSync(photosFile, "utf8"));
  const list = (doc.photos || doc).map((p) => `${path.basename(p.file)}:${p.w}x${p.h}`).sort();
  return { photos: list.length, id: crypto.createHash("sha1").update(list.join("\n")).digest("hex").slice(0, 12) };
}

function resolveInputs() {
  const project = arg("--project");
  const photos = path.resolve(root, arg("--photos", project ? path.join(project, "analysis", "photos.json") : ""));
  if (!photos || !fs.existsSync(photos)) throw new Error("Give --project <dir> (with analysis/photos.json) or --photos <photos.json>. Real photographs only: a layout probe on fixtures proves nothing.");
  const briefArg = arg("--brief", project ? path.join(project, "brief.json") : "");
  const brief = briefArg && fs.existsSync(path.resolve(root, briefArg)) ? path.resolve(root, briefArg) : "";
  const promptArg = arg("--prompt", project ? path.join(project, "prompt.txt") : "");
  const contentArg = project ? path.join(project, "analysis", "photo_content.json") : "";
  const promptPath = promptArg ? path.resolve(root, promptArg) : "";
  const prompt = promptPath && fs.existsSync(promptPath) && fs.readFileSync(promptPath, "utf8").trim() ? promptPath : "";
  return { photos, brief, prompt, content: contentArg && fs.existsSync(path.resolve(root, contentArg)) ? path.resolve(root, contentArg) : "" };
}

function renderRecipeFrames(recipe, inputs, workDir, framesDir, positions = POSITIONS) {
  const recipeDir = path.join(workDir, recipe.id);
  fs.mkdirSync(recipeDir, { recursive: true });
  // A private analysis dir per recipe: applyStoryTemplate writes its reports here.
  const analysisDir = path.join(recipeDir, "analysis");
  fs.mkdirSync(path.join(analysisDir, "music"), { recursive: true });
  fs.copyFileSync(path.join(root, "analysis", "music", "Perfect.json"), path.join(analysisDir, "music", "Perfect.json"));
  if (inputs.content) fs.copyFileSync(inputs.content, path.join(analysisDir, "photo_content.json"));
  const rel = (p) => path.relative(root, p).replace(/\\/g, "/");

  const direction = path.join(recipeDir, "direction.json");
  const timelinePath = path.join(recipeDir, "full.json");
  const video = path.join(recipeDir, "samples.mp4");
  run(node, ["scripts/chooseTier1Direction.mjs", "--recipe", recipe.file, "--prompt", inputs.prompt,
    "--photos", inputs.photos, "--music", path.join(analysisDir, "music", "Perfect.json"), "--pacing", "balanced", "--out", direction], `direction ${recipe.id}`);
  run(node, ["scripts/applyStoryTemplate.mjs", "--template", recipe.file, "--photos", inputs.photos,
    "--music", "music/Perfect.mp3", "--analysis-dir", rel(analysisDir), "--direction", direction,
    "--out", timelinePath, "--output", video, "--name", `${recipe.id} similarity`, "--quality", "draft",
    "--prompt", inputs.prompt, "--accept-misfit", ...(inputs.brief ? ["--brief", inputs.brief] : [])], `timeline ${recipe.id}`);
  run(node, ["scripts/fitTextInTimeline.mjs", timelinePath], `fit text ${recipe.id}`);

  const timeline = JSON.parse(fs.readFileSync(timelinePath, "utf8"));
  const slides = timeline.slides || [];
  const indices = sampleSlideIndices(slides.length);
  if (indices.length !== POSITIONS.length) throw new Error(`${recipe.id}: timeline has ${slides.length} slide(s)`);
  // One short draft film of the five sampled scenes, no transitions, no music. Each
  // scene keeps its own effect, layers AND length: captions and effect timing are
  // authored against the real duration, and shortening a scene fails validation.
  const picked = positions.map((pos) => indices[POSITIONS.indexOf(pos)]);
  const sampled = picked.map((index) => ({ ...slides[index], transition: { type: "none", duration: 0 } }));
  timeline.slides = sampled;
  timeline.music = [];
  timeline.audio = { fade_in: 0, fade_out: 0, crossfade: 0 };
  timeline.output = { ...(timeline.output || {}), path: video };
  const sampleTimeline = path.join(recipeDir, "samples.json");
  fs.writeFileSync(sampleTimeline, JSON.stringify(timeline, null, 2) + "\n");
  run(node, ["--import", "tsx", "src/index.ts", "--timeline", sampleTimeline], `render ${recipe.id}`);

  // A recipe's frames on disk always come from ONE render: frames of positions this run
  // did not render are deleted, never left to be compared against fresher ones.
  const outDir = path.join(framesDir, recipe.id);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  let start = 0;
  const scenes = {};
  positions.forEach((pos, k) => {
    const at = start + sampled[k].duration / 2;
    start += sampled[k].duration;
    run(ffmpeg, ["-y", "-v", "error", "-ss", at.toFixed(3), "-i", video, "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "3", path.join(outDir, `${pos}.jpg`)], `extract ${recipe.id} ${pos}`);
    scenes[pos] = { slide: sampled[k].id, effect: sampled[k].effect, index: picked[k] };
  });
  fs.writeFileSync(path.join(outDir, "scenes.json"), JSON.stringify({ recipe: recipe.id, slideCount: slides.length, scenes }, null, 2) + "\n");
  return scenes;
}

function loadFrames(framesDir, ids, positions = POSITIONS) {
  const frames = {}, tiles = {};
  for (const id of ids) {
    frames[id] = {}; tiles[id] = {};
    for (const pos of positions) {
      const file = path.join(framesDir, id, `${pos}.jpg`);
      if (!fs.existsSync(file)) continue;
      const tile = decodeRgb(file, TILE_W, TILE_H);
      tiles[id][pos] = tile;
      frames[id][pos] = { gray: toGray(decodeRgb(file, SSIM_W, SSIM_H)), hist: rgbHistogram(tile) };
    }
  }
  return { frames, tiles };
}

function writeContactSheet(tiles, ids, file, positions = POSITIONS) {
  const label = 300, width = label + TILE_W * positions.length, height = TILE_H * ids.length;
  const canvas = Buffer.alloc(width * height * 3, 24);
  ids.forEach((id, row) => positions.forEach((pos, col) => {
    const tile = tiles[id][pos];
    if (!tile) return;
    for (let y = 0; y < TILE_H; y++) tile.copy(canvas, ((row * TILE_H + y) * width + label + col * TILE_W) * 3, y * TILE_W * 3, (y + 1) * TILE_W * 3);
  }));
  const ppm = file.replace(/\.jpg$/, ".ppm");
  fs.writeFileSync(ppm, Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), canvas]));
  const font = "fonts/BeVietnamPro-Regular.ttf";
  const labels = ids.map((id, row) => `drawtext=fontfile=${font}:text='${id}':fontcolor=white:fontsize=18:x=12:y=${row * TILE_H + TILE_H / 2 - 9}`).join(",");
  const result = spawnSync(ffmpeg, ["-y", "-v", "error", "-i", ppm, "-vf", labels, "-q:v", "3", file]);
  if (result.status !== 0) run(ffmpeg, ["-y", "-v", "error", "-i", ppm, "-q:v", "3", file], "contact sheet");
  fs.rmSync(ppm, { force: true });
}

export function main() {
  const outDir = path.resolve(root, arg("--out", "analysis/recipe-similarity"));
  const framesDir = path.join(outDir, "frames");
  const baselinePath = path.resolve(root, arg("--baseline", path.join(path.relative(root, outDir), "baseline.json")));
  const thresholds = {
    dup: Number(arg("--dup", DEFAULT_THRESHOLDS.dup)),
    siblingSsim: Number(arg("--sibling-ssim", DEFAULT_THRESHOLDS.siblingSsim)),
    siblingPalette: Number(arg("--sibling-palette", DEFAULT_THRESHOLDS.siblingPalette)),
  };
  const positions = arg("--positions") ? arg("--positions").split(",").map((v) => v.trim()).filter(Boolean) : POSITIONS;
  const unknownPositions = positions.filter((p) => !POSITIONS.includes(p));
  if (unknownPositions.length || !positions.length) throw new Error(`--positions: unknown ${unknownPositions.join(",") || "(none given)"}; choose from ${POSITIONS.join(",")}`);
  const partial = positions.length !== POSITIONS.length;
  if (partial && has("--write-baseline")) throw new Error("--write-baseline needs every position; a partial run would forgive the debt it did not look at");
  const selected = new Set(arg("--recipes").split(",").map((v) => v.trim()).filter(Boolean));
  const templateDir = path.join(root, "story-templates");
  const recipes = fs.readdirSync(templateDir).filter((f) => f.endsWith(".json"))
    .map((f) => ({ file: path.join(templateDir, f), id: path.basename(f, ".json") }))
    .filter((r) => !selected.size || selected.has(r.id))
    .sort((x, y) => x.id.localeCompare(y.id));
  if (recipes.length < 2) throw new Error("Need at least two recipes to compare");

  const inputs = resolveInputs();
  const photoSet = fingerprint(inputs.photos);
  fs.mkdirSync(framesDir, { recursive: true });

  const reuse = has("--reuse");
  const failures = [];
  if (!reuse) {
    fs.mkdirSync(path.join(root, "temp"), { recursive: true });
    const workDir = fs.mkdtempSync(path.join(root, "temp", "recipe-similarity-"));
    if (!inputs.prompt) {
      // Same neutral brief for every recipe, so the prompt cannot be what differs.
      inputs.prompt = path.join(workDir, "prompt.txt");
      fs.writeFileSync(inputs.prompt, "Ấm áp, thanh lịch, ưu tiên gương mặt và cảm xúc tự nhiên.\n");
    }
    try {
      for (const recipe of recipes) {
        const started = Date.now();
        try {
          const scenes = renderRecipeFrames(recipe, inputs, workDir, framesDir, positions);
          console.log(`[similarity] ${recipe.id}: ${positions.map((p) => `${p}=${scenes[p].effect}`).join(" ")} (${((Date.now() - started) / 1000).toFixed(0)}s)`);
        } catch (error) {
          // One broken recipe must not cost the other 24 their comparison; it is
          // reported, left out, and fails the run at the end.
          failures.push({ recipe: recipe.id, error: String(error.message || error).split("\n").slice(0, 6).join("\n") });
          fs.rmSync(path.join(framesDir, recipe.id), { recursive: true, force: true });
          console.error(`[similarity] ${recipe.id}: FAILED\n${failures.at(-1).error}`);
        }
      }
    } finally {
      if (!has("--keep")) fs.rmSync(workDir, { recursive: true, force: true });
      else console.log(`[similarity] work kept: ${path.relative(root, workDir)}`);
    }
    fs.writeFileSync(path.join(outDir, "frames.meta.json"), JSON.stringify({ photoSet, positions, renderedAt: new Date().toISOString() }, null, 2) + "\n");
  } else {
    const meta = path.join(outDir, "frames.meta.json");
    const previous = fs.existsSync(meta) ? JSON.parse(fs.readFileSync(meta, "utf8")).photoSet : null;
    if (!previous || previous.id !== photoSet.id) throw new Error(`--reuse: frames on disk were rendered from photo set ${previous?.id || "(unknown)"}, not ${photoSet.id}. Render again without --reuse.`);
  }

  const ids = recipes.map((r) => r.id).filter((id) => positions.every((p) => fs.existsSync(path.join(framesDir, id, `${p}.jpg`))));
  if (ids.length < 2) throw new Error("Fewer than two recipes have frames to compare");
  const { frames, tiles } = loadFrames(framesDir, ids, positions);
  const { pairs, findings } = compareRecipes(frames, thresholds);
  const scenes = Object.fromEntries(ids.map((id) => [id, JSON.parse(fs.readFileSync(path.join(framesDir, id, "scenes.json"), "utf8")).scenes]));

  writeContactSheet(tiles, ids, path.join(outDir, "contact-sheet.jpg"), positions);
  const report = { version: 1, generatedAt: new Date().toISOString(), photoSet, positions, thresholds, recipes: ids, failures, scenes, findings, pairs };
  fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2) + "\n");

  // ---- console summary ----
  const rel = (p) => path.relative(root, p).replace(/\\/g, "/");
  const structures = pairs.map((p) => p.structure).sort((x, y) => x - y);
  console.log(`\n[similarity] ${ids.length} recipes, ${pairs.length} pairs, photo set ${photoSet.id} (${photoSet.photos} photos)`);
  console.log(`[similarity] structure SSIM: median ${structures[structures.length >> 1]}, max ${structures.at(-1)}`);
  for (const pos of positions) {
    const values = pairs.map((p) => p.matched[pos]).filter((v) => v !== undefined).sort((x, y) => x - y);
    const over = values.filter((v) => v >= thresholds.dup).length;
    console.log(`  ${pos.padEnd(8)} median ${values[values.length >> 1]}  max ${values.at(-1)}  pairs ≥${thresholds.dup}: ${over}/${values.length}`);
  }
  // A partial run without the body scenes has no body numbers; rank by what it did render.
  const byBody = BODY.every((p) => positions.includes(p));
  const ranked = byBody ? pairs : [...pairs].sort((x, y) => y.structure + y.palette - (x.structure + x.palette));
  console.log(`[similarity] most alike pairs, ${byBody ? "body scenes" : positions.join("+")} (structure / palette):`);
  for (const p of ranked.slice(0, 8)) console.log(`  ${(byBody ? p.bodyStructure : p.structure).toFixed(2)} / ${(byBody ? p.bodyPalette : p.palette).toFixed(2)}  ${p.a} ~ ${p.b}  (most alike frame: ${p.mostAlike.a}↔${p.mostAlike.b} ${p.mostAlike.ssim})`);
  const byRule = findings.reduce((acc, f) => ((acc[f.rule] = (acc[f.rule] || 0) + 1), acc), {});
  console.log(`[similarity] findings: ${JSON.stringify(byRule)}`);
  console.log(`[similarity] report ${rel(path.join(outDir, "report.json"))}, contact sheet ${rel(path.join(outDir, "contact-sheet.jpg"))}`);

  if (has("--write-baseline")) {
    if (failures.length) throw new Error(`Refusing to write a baseline with ${failures.length} recipe(s) unrendered — their debt would be silently forgiven`);
    fs.writeFileSync(baselinePath, JSON.stringify({ version: 1, writtenAt: new Date().toISOString(), photoSet, thresholds, recipes: ids, keys: findings.map((f) => f.key).sort() }, null, 2) + "\n");
    console.log(`[similarity] baseline: ${findings.length} finding(s) accepted -> ${rel(baselinePath)}`);
  }

  let exitCode = failures.length ? 1 : 0;
  if (has("--check")) {
    if (!fs.existsSync(baselinePath)) throw new Error(`--check: no baseline at ${rel(baselinePath)}; run once with --write-baseline`);
    const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
    if (baseline.photoSet?.id !== photoSet.id) throw new Error(`--check: baseline was measured on photo set ${baseline.photoSet?.id}, this run on ${photoSet.id}; the numbers are not comparable`);
    if (JSON.stringify(baseline.thresholds) !== JSON.stringify(thresholds)) throw new Error(`--check: thresholds differ from the baseline's ${JSON.stringify(baseline.thresholds)}`);
    // A recipe missing from this run (filtered or failed) must not count as debt paid.
    const inRun = new Set(ids);
    // Nor a position this run did not render; a partial run can only see its own.
    const looked = (key) => {
      const [rule, ...parts] = key.split("|");
      if (rule === "sibling-look") return BODY.every((p) => positions.includes(p));
      return parts.every((part) => positions.includes(part.split(":")[1]));
    };
    const relevant = baseline.keys.filter((key) => key.split("|").slice(1).every((part) => inRun.has(part.split(":")[0])) && looked(key));
    const { added, resolved } = diffAgainstBaseline(findings, relevant);
    for (const key of resolved) console.log(`  resolved  ${key}`);
    for (const f of added) console.log(`  NEW       ${f.key}  ${f.rule === "duplicate-frame" ? `ssim ${f.ssim}` : `structure ${f.structure} palette ${f.palette}`}`);
    console.log(`[similarity] check: ${added.length} new, ${resolved.length} resolved against baseline`);
    if (added.length) exitCode = 1;
  }
  return exitCode;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try { process.exitCode = main(); } catch (error) {
    console.error(`[similarity] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
