import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

function runTs(source) {
  return spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
}

test("tilt_shift normalizes defaults and compiles a native masked blur graph", () => {
  const result = runTs(`
    import { normalizeTimeline } from "./src/normalizeTimeline.ts";
    import { validateTimeline } from "./src/validateTimeline.ts";
    import { compileTimeline } from "./src/compileTimeline.ts";
    import { buildSlideArgs, isImplementedEffect } from "./src/buildFfmpegCommand.ts";
    // 001.jpg is landscape (960x720, cover-crop loss 0.25 into 640x360). tilt_shift is in
    // compileTimeline's CROPPING_EFFECTS, so a portrait source here would silently reroute
    // to portrait_blur_background and this test would inspect THAT graph instead of tilt_shift's.
    const raw = {
      project: { name: "test", width: 640, height: 360, fps: 30, quality: "draft" },
      music: [], audio: {}, output: { path: "output/test.mp4" }, overlays: [],
      slides: [{ id: "s1", image: "input/001.jpg", duration: 3, effect: "tiltshift", transition: { type: "none", duration: 0 }, captions: [] }]
    };
    const normalized = normalizeTimeline(raw);
    const timeline = validateTimeline(normalized, process.cwd());
    const step = compileTimeline(timeline, process.cwd(), "temp").steps[0];
    const args = buildSlideArgs(step);
    const graph = args[args.indexOf("-vf") + 1];
    console.log(JSON.stringify({ config: step.tiltShift, graph, implemented: isImplementedEffect("tilt_shift") }));
  `);
  assert.equal(result.status, 0, result.stderr);
  const value = JSON.parse(result.stdout.trim());
  assert.deepEqual(value.config, { focusY: 0.5, bandHeight: 0.22, blur: 14 });
  assert.equal(value.implemented, true);
  assert.match(value.graph, /gblur=sigma=14\.00/);
  assert.match(value.graph, /\[ts_sharp\]\[ts_mask\]alphamerge\[ts_focus\];\[ts_blur\]\[ts_focus\]overlay/);
  assert.doesNotMatch(value.graph, /maskedmerge/, "maskedmerge negotiated the gray mask's format for all inputs");
});

test("tiltShift controls are rejected on unrelated effects", () => {
  const result = runTs(`
    import { normalizeTimeline } from "./src/normalizeTimeline.ts";
    import { validateTimeline } from "./src/validateTimeline.ts";
    const raw = {
      project: { name: "test", width: 640, height: 360, fps: 30, quality: "draft" },
      music: [], audio: {}, output: { path: "output/test.mp4" }, overlays: [],
      slides: [{ id: "s1", image: "input/001.jpg", duration: 3, effect: "still", tiltShift: { focusY: 0.5, bandHeight: 0.2, blur: 10 }, transition: { type: "none", duration: 0 }, captions: [] }]
    };
    try { validateTimeline(normalizeTimeline(raw), process.cwd()); process.exit(2); }
    catch (error) { console.error(error.message); process.exit(error.message.includes("only applies to effect tilt_shift") ? 0 : 3); }
  `);
  assert.equal(result.status, 0, result.stderr);
});

test("tilt_shift keeps the detected face group inside its sharp band", () => {
  const result = runTs(`
    import { buildSlideArgs } from "./src/buildFfmpegCommand.ts";
    const step = {
      type: "render_slide", slideId: "faces-above-centre", renderer: "ffmpeg",
      rendererAssets: [], rendererParams: {}, input: "unused.jpg", inputs: [],
      layers: [], output: "unused.mp4", duration: 3, effect: "tilt_shift",
      requestedEffect: "tilt_shift", autoPortrait: false,
      transition: { type: "none", duration: 0 }, captions: [],
      focusX: 0.36, focusY: 0.24,
      faceBox: { x: 0.18, y: 0.10, width: 0.36, height: 0.28 },
      tiltShift: { focusY: 0.5, bandHeight: 0.22, blur: 14 },
      width: 640, height: 360, fps: 30, quality: "draft",
    };
    const args = buildSlideArgs(step);
    console.log(args[args.indexOf("-vf") + 1]);
  `);
  assert.equal(result.status, 0, result.stderr);
  // Face centre is y=.24 => 86px, not the authored/default dead-centre 180px.
  assert.match(result.stdout, /abs\(Y-86\)/);
  assert.doesNotMatch(result.stdout, /abs\(Y-180\)/);
  // The cover crop now uses the same subject-aware path as the other native effects.
  assert.match(result.stdout, /crop=640:360:.*0\.36.*0\.24/);
});

test("the native creative effects compile to their intended FFmpeg filters", () => {
  const result = runTs(`
    import { normalizeTimeline } from "./src/normalizeTimeline.ts";
    import { validateTimeline } from "./src/validateTimeline.ts";
    import { compileTimeline } from "./src/compileTimeline.ts";
    import { buildSlideArgs } from "./src/buildFfmpegCommand.ts";
    const effects = ["dream_glow", "prism_split", "spotlight_focus", "mirror_split", "portrait_reflection", "floating_card_gallery", "moving_background_echo", "panel_flip"];
    // dream_glow/prism_split/spotlight_focus/mirror_split are in compileTimeline's
    // CROPPING_EFFECTS — 001.jpg (landscape, crop loss 0.25) keeps them off the
    // portrait_blur_background reroute so this inspects each effect's own filter graph.
    const raw = {
      project: { name: "test", width: 640, height: 360, fps: 30, quality: "draft" },
      music: [], audio: {}, output: { path: "output/test.mp4" }, overlays: [],
      slides: effects.map((effect, i) => ({ id: "s" + i, image: "input/001.jpg", duration: 3, effect, transition: { type: "none", duration: 0 }, captions: [] }))
    };
    const timeline = validateTimeline(normalizeTimeline(raw), process.cwd());
    const graphs = compileTimeline(timeline, process.cwd(), "temp").steps.map((step) => {
      const args = buildSlideArgs(step); return args[args.indexOf("-vf") + 1];
    });
    console.log(JSON.stringify(graphs));
  `);
  assert.equal(result.status, 0, result.stderr);
  const graphs = JSON.parse(result.stdout.trim());
  assert.match(graphs[0], /blend=all_mode=screen/);
  assert.match(graphs[1], /rgbashift=/);
  assert.match(graphs[2], /vignette=/);
  assert.match(graphs[3], /hstack=inputs=2/);
});

test("dream_glow/prism_split/spotlight_focus/mirror_split follow a detected face instead of cropping dead-centre", () => {
  const result = runTs(`
    import { normalizeTimeline } from "./src/normalizeTimeline.ts";
    import { validateTimeline } from "./src/validateTimeline.ts";
    import { compileTimeline } from "./src/compileTimeline.ts";
    import { buildSlideArgs } from "./src/buildFfmpegCommand.ts";
    const effects = ["dream_glow", "prism_split", "spotlight_focus", "mirror_split"];
    // Same 001.jpg as above (landscape, crop loss 0.25, stays off the portrait reroute).
    // One slide per effect with no focus (dead centre, backward-compatible default) and one
    // with an off-centre face so the two graphs can be diffed.
    const raw = {
      project: { name: "test", width: 640, height: 360, fps: 30, quality: "draft" },
      music: [], audio: {}, output: { path: "output/test.mp4" }, overlays: [],
      slides: effects.flatMap((effect, i) => ([
        { id: "center" + i, image: "input/001.jpg", duration: 3, effect, transition: { type: "none", duration: 0 }, captions: [] },
        { id: "face" + i, image: "input/001.jpg", duration: 3, effect,
          focusX: 0.82, focusY: 0.2, faceBox: { x: 0.7, y: 0.05, width: 0.24, height: 0.3 },
          transition: { type: "none", duration: 0 }, captions: [] },
      ]))
    };
    const timeline = validateTimeline(normalizeTimeline(raw), process.cwd());
    const graphs = compileTimeline(timeline, process.cwd(), "temp").steps.map((step) => {
      const args = buildSlideArgs(step); return args[args.indexOf("-vf") + 1];
    });
    console.log(JSON.stringify(graphs));
  `);
  assert.equal(result.status, 0, result.stderr);
  const graphs = JSON.parse(result.stdout.trim());
  for (let i = 0; i < 4; i++) {
    const [centerGraph, faceGraph] = [graphs[i * 2], graphs[i * 2 + 1]];
    assert.match(centerGraph, /crop=640:360:'\(iw-ow\)\*0\.5':'\(ih-oh\)\*0\.5'/);
    assert.notEqual(faceGraph, centerGraph);
    assert.match(faceGraph, /0\.82/);
  }
});

test("mirror_split does not place its seam through a detected face", () => {
  const result = runTs(`
    import { buildSlideArgs } from "./src/buildFfmpegCommand.ts";
    const step = {
      type: "render_slide", slideId: "face-on-seam", renderer: "ffmpeg",
      rendererAssets: [], rendererParams: {}, input: "unused.jpg", inputs: [],
      layers: [], output: "unused.mp4", duration: 3, effect: "mirror_split",
      requestedEffect: "mirror_split", autoPortrait: false,
      transition: { type: "none", duration: 0 }, captions: [],
      focusX: 0.538, focusY: 0.372,
      faceBox: { x: 0.515, y: 0.318, width: 0.046, height: 0.109 },
      width: 640, height: 360, fps: 30, quality: "draft",
    };
    const args = buildSlideArgs(step);
    console.log(args[args.indexOf("-vf") + 1]);
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /vignette=/);
  assert.doesNotMatch(result.stdout, /hstack=inputs=2/);
});

// The graph tests above all passed while every tilt_shift rendered black and white:
// maskedmerge negotiated the gray mask's pixel format for the photo too. Only running
// the graph shows that, so this one does: colour bars in, colour must come out.
test("tilt_shift keeps the photo's colour, full-bleed and as a print", () => {
  const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
  const result = runTs(`
    import { buildSlideArgs } from "./src/buildFfmpegCommand.ts";
    const at = (rendererParams) => ({ type: "render_slide", slideId: "t", renderer: "ffmpeg", rendererAssets: [], input: "x.jpg",
      layers: [], output: "o.mp4", duration: 1, easing: "gentle", autoPortrait: false, transition: { type: "none", duration: 0 },
      captions: [], width: 640, height: 360, fps: 25, quality: "draft", effect: "tilt_shift", requestedEffect: "tilt_shift",
      srcWidth: 640, srcHeight: 360, focusX: 0.5, focusY: 0.5, tiltShift: { focusY: 0.5, bandHeight: 0.22, blur: 14 }, rendererParams });
    const graph = (step) => { const a = buildSlideArgs(step); return a[a.indexOf("-vf") + 1]; };
    console.log(JSON.stringify([graph(at({})), graph(at({ background: "#C8B496", tilt: 2 }))]));
  `);
  assert.equal(result.status, 0, result.stderr);
  for (const graph of JSON.parse(result.stdout.trim())) {
    const run = spawnSync(ffmpeg, ["-hide_banner", "-f", "lavfi", "-i", "testsrc2=s=640x360:d=0.2",
      "-vf", `${graph},signalstats,metadata=print:key=lavfi.signalstats.SATAVG`, "-frames:v", "1", "-f", "null", "-"], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    const saturation = Number(/SATAVG=([\d.]+)/.exec(run.stderr)?.[1]);
    assert.ok(saturation > 40, `tilt_shift drained the colour (SATAVG ${saturation}) from: ${graph.slice(0, 80)}…`);
  }
});
