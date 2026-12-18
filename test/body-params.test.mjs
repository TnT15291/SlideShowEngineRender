// Body scenes that rendered the same frame in different recipes given the same photos:
// every photo strip was one cream strip on one blurred hero (garden-diary ~ modern-teal
// 0.996), and a portrait taken off dream_glow or mirror_split lost the effect outright,
// so both became the same plain blur-background frame (0.991). These tests hold what a
// recipe may now say, and that saying nothing still renders what it always did.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { effectParamErrors } from "../scripts/lib/engineCapabilities.mjs";
import { evaluateStoryTemplate } from "../scripts/lib/rules/templateRules.mjs";

const root = process.cwd();
const library = JSON.parse(fs.readFileSync(path.join(root, "layouts", "library.json"), "utf8"));

function runTs(source) {
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const STRIP = `{ type: "render_slide", slideId: "strip", renderer: "ffmpeg", rendererAssets: [], input: "input/001.jpg",
  inputs: ["input/001.jpg", "input/002.jpg", "input/003.jpg", "input/004.jpg"], layers: [], output: "o.mp4", duration: 10,
  easing: "gentle", autoPortrait: false, transition: { type: "none", duration: 0 }, captions: [],
  width: 1920, height: 1080, fps: 30, quality: "draft" }`;

const graphOf = `(a) => a[a.findIndex((x) => x === "-filter_complex" || x === "-vf") + 1]`;

test("photo strip without params is the strip it always was", () => {
  const g = runTs(`
    import { buildSlideArgs } from "./src/buildFfmpegCommand.ts";
    const graph = ${graphOf};
    const step = { ...${STRIP}, effect: "photo_strip_right", requestedEffect: "photo_strip_right", rendererParams: {} };
    console.log(JSON.stringify(graph(buildSlideArgs(step))));
  `);
  assert.match(g, /crop=1920:1080,gblur=sigma=10,eq=brightness=-0\.12:contrast=0\.94:saturation=0\.82,setsar=1/);
  assert.match(g, /scale=614:691:force_original_aspect_ratio=increase/);
  assert.match(g, /\[strip\]pad=iw\+\d+:ih\+\d+:\d+:\d+:color=0xf7f2e8\[stripframed\]/);
  assert.match(g, /overlay=x='\(W-w\)\/2\+\(-0\.5\+t\/10\.0000\)\*W\*0\.62':y=\(H-h\)\/2:shortest=1/);
  assert.doesNotMatch(g, /rotate=/);
});

test("photo strip params: the recipe's wall, mat, size, slant and height", () => {
  const [teal, diary] = runTs(`
    import { buildSlideArgs } from "./src/buildFfmpegCommand.ts";
    const graph = ${graphOf};
    const step = (rendererParams) => ({ ...${STRIP}, effect: "photo_strip_right", requestedEffect: "photo_strip_right", rendererParams });
    console.log(JSON.stringify([
      graph(buildSlideArgs(step({ background: "#1C2B30", mat: "#FFFFFF", size: 0.74, align: "top" }))),
      graph(buildSlideArgs(step({ background: "#EFE4D2", mat: "#FFFDFC", size: 0.82, tilt: -3 }))),
    ]));
  `);
  assert.match(teal, /crop=1920:1080,drawbox=x=0:y=0:w=iw:h=ih:color=0x1c2b30@1:t=fill,setsar=1/);
  assert.doesNotMatch(teal, /gblur/, "a flat wall, not the blurred hero");
  assert.match(teal, /scale=455:511:/, "cells 0.74 of the old 614x691");
  assert.match(teal, /color=0xffffff\[stripframed\]/);
  assert.match(teal, /:y=65:shortest=1/, "6% from the top");
  assert.match(diary, /color=0xfffdfc,format=rgba,rotate=-0\.05236:ow=rotw\(-0\.05236\):oh=roth\(-0\.05236\):c=none\[stripframed\]/);
  assert.match(diary, /y=\(H-h\)\/2:shortest=1/);
});

test("photo strip reads bad params as the old strip; the lint refuses them", () => {
  const p = runTs(`
    import { photoStripParams } from "./src/buildMontageCommand.ts";
    console.log(JSON.stringify(photoStripParams({ rendererParams: { mat: "white", background: 3, size: 0.2, tilt: 40, align: "middle" } })));
  `);
  assert.deepEqual(p, { position: "center", align: "center", mat: "0xf7f2e8", size: 0.6, tilt: 6 });
  assert.match(effectParamErrors("photo_strip_right", { size: 0.2 }).join(), /outside 0\.6\.\.1/);
  assert.match(effectParamErrors("photo_strip_left", { position: "left" }).join(), /has no param 'position'/);
  assert.deepEqual(effectParamErrors("photo_strip_up", { position: "left", tilt: 2 }), []);

  const recipe = JSON.parse(fs.readFileSync(path.join(root, "story-templates", "modern-teal-01.json"), "utf8"));
  const strip = recipe.scenes.find((s) => s.effect === "photo_strip_right");
  assert.ok(strip.params, "modern-teal names its own strip");
  strip.params = { ...strip.params, mat: "white" };
  const errs = evaluateStoryTemplate(recipe, { library }).errors.filter((f) => f.check === "effect_params");
  assert.equal(errs.length, 1);
  assert.match(errs[0].detail, /photo_strip_right: mat 'white' is not #rrggbb/);
});

const PORTRAIT = `{ type: "render_slide", slideId: "p", renderer: "ffmpeg", rendererAssets: [], rendererParams: {}, input: "x.jpg",
  inputs: ["x.jpg"], layers: [], output: "o.mp4", duration: 6, easing: "gentle", transition: { type: "none", duration: 0 },
  captions: [], width: 1920, height: 1080, fps: 30, quality: "draft", effect: "portrait_blur_background",
  srcWidth: 2000, srcHeight: 3000, focusX: 0.5, focusY: 0.4, faceBox: { x: 0.4, y: 0.3, width: 0.2, height: 0.1 } }`;

test("a portrait taken off a signature effect keeps what that effect does without cropping", () => {
  const out = runTs(`
    import { buildEffectFilter as buildFramingFilterForTest } from "./src/buildPhotoEffects.ts";
    const run = (requestedEffect, extra = {}) => buildFramingFilterForTest({ ...${PORTRAIT}, autoPortrait: true, requestedEffect, ...extra });
    console.log(JSON.stringify({
      authored: buildFramingFilterForTest({ ...${PORTRAIT}, autoPortrait: false, requestedEffect: "portrait_blur_background" }),
      authoredWithStaleAsk: buildFramingFilterForTest({ ...${PORTRAIT}, autoPortrait: false, requestedEffect: "dream_glow" }),
      glow: run("dream_glow"), mirror: run("mirror_split"), prism: run("prism_split"), spot: run("spotlight_focus"),
      tilt: run("tilt_shift"), mirrorLandscape: run("mirror_split", { srcWidth: 3000, srcHeight: 2000 }),
    }));
  `);
  const plain = out.authored;
  assert.match(plain, /^split\[bg\]\[fg\];/);
  assert.equal(out.authoredWithStaleAsk, plain, "not rerouted = the blur background it always was");
  assert.equal(out.tilt, plain, "tilt_shift's background is already blurred");
  assert.ok(out.glow.startsWith(plain + ","));
  assert.match(out.glow, /blend=all_mode=screen:all_opacity=0\.32/);
  assert.match(out.prism, /rgbashift=rh=7:bh=-7/);
  assert.match(out.spot, /vignette=angle=PI\/3/);
  // The diptych: the whole portrait width in each 960px half, the right one mirrored.
  assert.match(out.mirror, /\[md_l_src\]scale=960:1080:force_original_aspect_ratio=increase,crop=960:1080:/);
  assert.match(out.mirror, /\[md_r_src\]scale=960:1080:.*,hflip\[md_r\]/);
  assert.match(out.mirror, /\[md_l\]\[md_r\]hstack=inputs=2/);
  assert.doesNotMatch(out.mirror, /gblur/);
  assert.equal(out.mirrorLandscape, out.spot, "a landscape cannot be halved without the crop the reroute avoided");
  const all = [out.glow, out.mirror, out.prism, out.spot, plain];
  assert.equal(new Set(all).size, all.length, "five effects, five frames");
});

test("dream_glow, prism_split and spotlight_focus on a landscape are the filters they were", () => {
  const out = runTs(`
    import { buildEffectFilter as buildFramingFilterForTest } from "./src/buildPhotoEffects.ts";
    const step = (effect) => ({ ...${PORTRAIT}, srcWidth: 3000, srcHeight: 2000, effect, requestedEffect: effect, autoPortrait: false });
    console.log(JSON.stringify(["dream_glow", "prism_split", "spotlight_focus"].map((e) => buildFramingFilterForTest(step(e)))));
  `);
  const cover = /^scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080:'[^']+':'[^']+',setsar=1,/;
  assert.match(out[0], cover);
  assert.ok(out[0].endsWith(",split=2[dg_base][dg_soft_src];[dg_soft_src]gblur=sigma=10,eq=brightness=0.06:saturation=1.12[dg_soft];[dg_base][dg_soft]blend=all_mode=screen:all_opacity=0.32,fps=30,format=yuv420p"));
  assert.ok(out[1].endsWith(",rgbashift=rh=7:bh=-7:edge=smear,eq=contrast=1.04:saturation=1.08,fps=30,format=yuv420p"));
  assert.ok(out[2].endsWith(",vignette=angle=PI/3:x0=w/2:y0=h*0.46:aspect=1920/1080,eq=contrast=1.06:saturation=0.96,fps=30,format=yuv420p"));
});

// tilt_shift drew the photo full-bleed whatever the recipe said, so garden-botanical and
// garden-diary, given the same photo for their detail beat, rendered one frame (SSIM 0.955)
// that differed only in which way the sharp band ran.
test("tilt_shift: params.background lays the frame out as a matted print; without it nothing moves", () => {
  const out = runTs(`
    import { buildSlideArgs } from "./src/buildFfmpegCommand.ts";
    const at = (rendererParams) => ({ ...${STRIP}, inputs: undefined, effect: "tilt_shift", requestedEffect: "tilt_shift",
      srcWidth: 4896, srcHeight: 3264, focusX: 0.5, focusY: 0.5, tiltShift: { focusY: 0.5, bandHeight: 0.22, blur: 14 }, rendererParams });
    const graph = (step) => { const a = buildSlideArgs(step); return a[a.indexOf("-vf") + 1]; };
    console.log(JSON.stringify({
      base: graph(at({})),
      matOnly: graph(at({ mat: "#FFFFFF", size: 0.7, tilt: 3 })),
      print: graph(at({ background: "#C8B496", mat: "#FFFDFC", size: 0.8, tilt: 2.5 })),
      flat: graph(at({ background: "#C8B496" })),
      column: graph(at({ axis: "vertical", background: "#1C2B30", size: 2, tilt: -40 })),
      bad: graph(at({ background: "kraft" })),
    }));
  `);
  assert.match(out.base, /\[ts_blur\]\[ts_focus\]overlay,fps=30,format=yuv420p$/, "no params: the full-bleed graph, unchanged");
  assert.equal(out.matOnly, out.base, "mat/size/tilt without a background is no print");
  assert.equal(out.bad, out.base, "a background that is not #rrggbb is no background");

  assert.match(out.print, /\[ts_blur\]\[ts_focus\]overlay,split=2\[tp_card\]\[tp_wall\]/);
  assert.match(out.print, /drawbox=x=0:y=0:w=iw:h=ih:color=0xc8b496@1:t=fill/);
  assert.match(out.print, /scale=1536:864,pad=1596:924:30:30:color=0xfffdfc/, "0.8 of 1920x1080 inside a mat");
  assert.match(out.print, /rotate=0\.04363:ow=rotw\(0\.04363\)/);
  assert.match(out.print, /overlay=x=\(W-w\)\/2:y=\(H-h\)\/2,fps=30,format=yuv420p$/);
  assert.doesNotMatch(out.flat, /rotate=/, "tilt 0 draws the print square");
  assert.match(out.flat, /scale=1536:864/, "size defaults to 0.8");

  assert.match(out.column, /abs\(X-960\)/, "the print keeps the authored band");
  assert.match(out.column, /scale=1824:1026/, "size is clamped to 0.95");
  assert.match(out.column, /rotate=-0\.10472/, "tilt is clamped to -6 degrees");
});

test("tilt_shift print params are held to EFFECT_PARAMS by the lint", () => {
  assert.deepEqual(effectParamErrors("tilt_shift", { background: "#C8B496", mat: "#FFFDFC", size: 0.8, tilt: 2.5 }), []);
  assert.match(effectParamErrors("tilt_shift", { background: "kraft" }).join(), /background/);
  assert.match(effectParamErrors("tilt_shift", { size: 1 }).join(), /size/);
  assert.match(effectParamErrors("tilt_shift", { tilt: 9 }).join(), /tilt/);
});

test("tilt_shift print: a photo rerouted off the crop is printed whole at its own shape, not dropped to the blur frame", () => {
  const out = runTs(`
    import { buildSlideArgs } from "./src/buildFfmpegCommand.ts";
    const at = (srcWidth, srcHeight, rendererParams) => ({ ...${STRIP}, inputs: undefined, effect: "portrait_blur_background",
      requestedEffect: "tilt_shift", autoPortrait: true, srcWidth, srcHeight, focusX: 0.5, focusY: 0.5,
      faceBox: { x: 0.4, y: 0.2, width: 0.2, height: 0.2 }, tiltShift: { focusY: 0.5, bandHeight: 0.22, blur: 14 }, rendererParams });
    const graph = (step) => { const a = buildSlideArgs(step); return a[a.indexOf("-vf") + 1]; };
    console.log(JSON.stringify({
      landscape: graph(at(4896, 3264, { background: "#C8B496", size: 0.8, tilt: 2.5 })),
      upright: graph(at(3264, 4896, { background: "#C8B496", size: 0.8 })),
      plain: graph(at(3264, 4896, {})),
    }));
  `);
  // 3:2 inside 1536x864: height-bound, 1296x864, no crop anywhere before the band.
  assert.match(out.landscape, /^scale=1296:864,setsar=1,format=yuv420p,split=3\[ts_sharp\]/);
  assert.doesNotMatch(out.landscape, /crop=/);
  assert.match(out.landscape, /abs\(Y-259\)/, "the band sits on the face, read against the print");
  assert.match(out.landscape, /color=0xc8b496@1/);
  assert.match(out.upright, /^scale=576:864,setsar=1,/, "a portrait prints upright");
  assert.match(out.plain, /^split\[bg\]\[fg\]/, "no background, no print: the blur frame as before");
  assert.doesNotMatch(out.plain, /alphamerge/);
});
