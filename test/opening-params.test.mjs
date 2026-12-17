// The openings had the closings' problem: on one photo set, eleven recipes fell into
// three clusters of near-identical first frames (SSIM 0.90–0.99), because the effects
// they open on — dark_feather, moving_background_echo and full_bleed_quote's one bottom
// scrim — gave a recipe nothing to say. These tests hold what they may now say, and that
// saying nothing still renders what it always did.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { EFFECT_PARAMS, effectParamErrors } from "../scripts/lib/engineCapabilities.mjs";
import { resolveScene, validateLook, validatePanels } from "../scripts/lib/lookResolver.mjs";
import { evaluateStoryTemplate } from "../scripts/lib/rules/templateRules.mjs";

const root = process.cwd();
const library = JSON.parse(fs.readFileSync(path.join(root, "layouts", "library.json"), "utf8"));

function runTs(source) {
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const STEP = `{ type: "render_slide", slideId: "s01_open", renderer: "ffmpeg", rendererAssets: [], input: "x.jpg", inputs: [], layers: [],
  output: "o.mp4", duration: 6.5, autoPortrait: false, transition: { type: "none", duration: 0 }, captions: [],
  width: 1920, height: 1080, fps: 30, quality: {} }`;

test("dark_feather without params is the scene it always was", () => {
  const out = runTs(`
    import { darkFeatherFilter, featherLineFilter, lockupLineFilter } from "./src/buildEditorialEffects.ts";
    const step = { ...${STEP}, effect: "dark_feather", rendererParams: {}, srcWidth: 4896, srcHeight: 3264 };
    console.log(JSON.stringify({ f: darkFeatherFilter(step), line: featherLineFilter(step), legacyLine: lockupLineFilter(1920, 1080, false) }));
  `);
  // 3:2 bound by the 0.76 height (821px), centred in the 1948px drift canvas, fading to black.
  assert.match(out.f, /^scale=1232:822,setsar=1,pad=1948:1080:358:129:color=black,format=yuv444p,geq=lum='lum\(X,Y\)\*/);
  assert.match(out.f, /cb='128\+\(cb\(X,Y\)-128\)\*/);
  assert.equal(out.line, out.legacyLine, "both side rules, as before");
});

test("dark_feather params: the photo melts into the recipe's colour, smaller, to one side — the words take the other", () => {
  const out = runTs(`
    import { darkFeatherFilter, featherLineFilter, featherGeometry, hexToYuv, lockupTextFilters } from "./src/buildEditorialEffects.ts";
    const cap = { role: "subtitle", text: "x", textFile: "t.txt", fontFile: "f.ttf", color: "#ffffff", start: 0, duration: 3 };
    const left = { ...${STEP}, effect: "dark_feather", rendererParams: { background: "#4A1712", scale: 0.66, align: "left" }, srcWidth: 4896, srcHeight: 3264, captions: [cap] };
    const right = { ...left, rendererParams: { align: "right" } };
    console.log(JSON.stringify({
      f: darkFeatherFilter(left), g: featherGeometry(left), gr: featherGeometry(right), yuv: hexToYuv("#4A1712"), black: hexToYuv("#000000"),
      lineLeft: featherLineFilter(left), lineRight: featherLineFilter(right),
      textLeftPhoto: lockupTextFilters(left)[0], textRightPhoto: lockupTextFilters(right)[0],
    }));
  `);
  assert.deepEqual(out.black, { y: 16, cb: 128, cr: 128 });
  assert.match(out.f, /pad=1948:1080:\d+:\d+:color=0x4a1712/);
  assert.ok(out.f.includes(`geq=lum='${out.yuv.y}+(lum(X,Y)-${out.yuv.y})*`), "luma fades to the colour's own Y, not to 0");
  assert.ok(out.f.includes(`cr='${out.yuv.cr}+(cr(X,Y)-${out.yuv.cr})*`));
  assert.ok(out.g.innerW <= Math.round(1920 * 0.74 * 0.66) + 1, "scaled down");
  assert.equal(out.g.px0, Math.round(1920 * 0.07) + 28, "left margin plus drift slack");
  assert.equal(out.gr.px1, 1948 - Math.round(1920 * 0.07), "right margin");
  // A photo on the left: one rule, starting past the photo; text on the right.
  assert.match(out.lineLeft, /^drawbox=x=(\d+):y=\d+:w=\d+:h=2/);
  assert.ok(Number(/x=(\d+)/.exec(out.lineLeft)[1]) > out.g.px1, "the rule never crosses the photo");
  assert.ok(!out.lineLeft.includes(","), "one segment, not two");
  assert.match(out.textLeftPhoto, /x=w-text_w-/);
  assert.match(out.lineRight, /^drawbox=x=0:/);
  assert.match(out.textRightPhoto, /:x=86:/);
});

test("dark_feather reads bad params as no params rather than failing a render", () => {
  const out = runTs(`
    import { featherParams } from "./src/buildEditorialEffects.ts";
    const p = (rendererParams) => featherParams({ ...${STEP}, effect: "dark_feather", rendererParams });
    console.log(JSON.stringify([p({ background: "red", scale: 7, align: "up" }), p({ scale: 0.1 })]));
  `);
  assert.deepEqual(out, [{ scale: 1, align: "center" }, { scale: 0.5, align: "center" }]);
});

test("moving_background_echo shows the photo at its own shape, not padded white into a portrait card", () => {
  const out = runTs(`
    import { echoHeroBox, echoCanvasGrade } from "./src/buildPhotoEffects.ts";
    const at = (srcWidth, srcHeight, rendererParams = {}) => ({ ...${STEP}, effect: "moving_background_echo", srcWidth, srcHeight, rendererParams });
    const captioned = { ...at(3840, 5760), captions: [{ text: "x", start: 0, duration: 1, role: "title" }] };
    console.log(JSON.stringify({ land: echoHeroBox(at(4896, 3264)), port: echoHeroBox(at(3840, 5760)), portCap: echoHeroBox(captioned), light: echoCanvasGrade(at(1, 1)), dark: echoCanvasGrade(at(1, 1, { tone: "dark" })) }));
  `);
  for (const [box, ar] of [[out.land, 4896 / 3264], [out.port, 3840 / 5760]]) {
    assert.ok(Math.abs(box.innerW / box.innerH - ar) < 0.01, `box ${box.innerW}x${box.innerH} keeps the photo's ${ar.toFixed(2)}`);
    assert.ok(box.innerW + 2 * box.border <= 1920 * 0.56 + 1 && box.innerH + 2 * box.border <= 1080 * 0.78 + 1);
  }
  assert.ok(out.land.innerW > out.port.innerW, "a landscape print is wider than the old 0.38w card allowed");
  const outer = (b) => b.innerH + 2 * b.border;
  assert.equal(out.port.y, Math.round((1080 - outer(out.port)) / 2), "no caption: centred");
  assert.ok(out.port.y + outer(out.port) > 0.875 * 1080, "uncaptioned portrait print would reach the caption band");
  assert.ok(out.portCap.y + outer(out.portCap) <= Math.round(0.84 * 1080), "a bottom caption keeps the print above its words");
  assert.ok(out.portCap.y >= 0, "and on the canvas");
  assert.match(out.light, /brightness=0\.24/);
  assert.match(out.dark, /brightness=-0\.22/);
});

test("EFFECT_PARAMS: only the effects that read params, and only valid values", () => {
  assert.deepEqual(Object.keys(EFFECT_PARAMS).sort(), ["dark_feather", "moving_background_echo", "photo_strip_left", "photo_strip_right", "photo_strip_up", "portrait_reflection", "tilt_shift"]);
  assert.deepEqual(effectParamErrors("tilt_shift", { axis: "vertical", blur: 18 }), []);
  assert.match(effectParamErrors("tilt_shift", { axis: "diagonal" }).join(), /not one of horizontal\/vertical/);
  assert.match(effectParamErrors("portrait_reflection", { background: "green" }).join(), /not #rrggbb/);
  assert.deepEqual(effectParamErrors("dark_feather", { background: "#12191C", align: "right", scale: 0.86 }), []);
  assert.match(effectParamErrors("dark_feather", { background: "teal" }).join(), /not #rrggbb/);
  assert.match(effectParamErrors("dark_feather", { scale: 0.2 }).join(), /outside 0\.5\.\.1/);
  assert.match(effectParamErrors("dark_feather", { align: "up" }).join(), /not one of left\/center\/right/);
  assert.match(effectParamErrors("moving_background_echo", { tone: "dark", blur: 3 }).join(), /has no param 'blur'/);
  assert.deepEqual(effectParamErrors("still", { anything: 1 }), [], "not this table's business");
});

test("lint: bad params on a reading effect are errors; params a non-reading effect drops are warnings", () => {
  const recipe = JSON.parse(fs.readFileSync(path.join(root, "story-templates", "heritage-ceremony-01.json"), "utf8"));
  const broken = structuredClone(recipe);
  broken.scenes[0].params = { background: "lacquer" };
  const errs = evaluateStoryTemplate(broken, { library }).errors.filter((f) => f.check === "effect_params");
  assert.equal(errs.length, 1);
  assert.match(errs[0].detail, /dark_feather: background 'lacquer'/);
  const dropped = structuredClone(recipe);
  const still = dropped.scenes[1];
  Object.assign(still, { effect: "still", params: { title: "x" } });
  delete still.renderer; delete still.template;
  const warns = evaluateStoryTemplate(dropped, { library }).warnings.filter((f) => f.check === "effect_params");
  assert.ok(warns.some((w) => w.id === still.id && /never passed to the renderer/.test(w.detail)));
});

test("lint: a hybrid scene's params are the template's, not dropped — no effect_params warning", () => {
  // effect "still" is only the placeholder the schema requires; applyStoryTemplate's hybrid
  // branch hands the Remotion template every param. All seven hybrid scenes that carry
  // params today are read (columns/rows, tint, name, title/subtitle/color, heroIndex, ...).
  const recipe = JSON.parse(fs.readFileSync(path.join(root, "story-templates", "modern-teal-01.json"), "utf8"));
  const hybrid = recipe.scenes.find((s) => s.renderer && s.template && s.params);
  assert.ok(hybrid, "modern-teal keeps a hybrid scene with params (s03_circle, glass_frame tint)");
  const warns = evaluateStoryTemplate(recipe, { library }).warnings.filter((f) => f.check === "effect_params");
  assert.deepEqual(warns, []);
});

test("a look may replace a layout's panels, which moves the scrim and costs no photo", () => {
  const template = { looks: { cover: { layout: "full_bleed_quote", layoutOverrides: { panels: [{ id: "col", type: "rect", x: 0, y: 0, width: 640, height: 1080, color: "#17171B", opacity: 0.88 }] } } } };
  const { scene, errors } = resolveScene({ id: "s1", effect: "layer_scene", look: "cover" }, { template, library });
  assert.deepEqual(errors, []);
  assert.deepEqual(scene.resolvedLayout.panels.map((p) => [p.x, p.width, p.color]), [[0, 640, "#17171B"]]);
  assert.equal(scene.resolvedLayout.photoSlots.length, 1);
  const bare = resolveScene({ id: "s1", effect: "layer_scene", layout: "full_bleed_quote" }, { template: {}, library }).scene;
  assert.notEqual(scene.resolvedSignature, bare.resolvedSignature, "a moved scrim is a dressed look");
});

test("V9: a replacement panel that cannot be drawn is refused", () => {
  const canvas = { width: 1920, height: 1080 };
  const details = (panels) => validatePanels("look", panels, canvas).map((f) => f.detail);
  assert.deepEqual(details([{ x: 0, y: 0, width: 1920, height: 300, color: "#F7F3EC", opacity: 0.92 }]), []);
  assert.match(details({}).join(), /must be an array/);
  assert.match(details([{ x: 1800, y: 0, width: 300, height: 100, color: "#000000" }]).join(), /leaves the 1920x1080 canvas/);
  assert.match(details([{ x: 0, y: 0, width: 10, height: 10, color: "black" }]).join(), /not #rrggbb/);
  assert.match(details([{ x: 0, y: 0, width: 10, height: 10, color: "#000000", opacity: 2 }]).join(), /outside 0\.\.1/);
  assert.match(details([{ x: 0, y: 0, width: 10, height: 10, color: "#000000", z: "under" }]).join(), /only "over_photos"/);
  // And validateLook runs it.
  const findings = validateLook("look", { layout: "full_bleed_quote", layoutOverrides: { panels: [{ x: 0, y: 0, width: 10, height: 10, color: "nope" }] } }, { template: { looks: {} }, library });
  assert.ok(findings.some((f) => /panels:/.test(f.detail)));
});

test("portrait_reflection prints the photo at its own shape on the old floor line, on a wall colour if asked", () => {
  const out = runTs(`
    import { buildSlideArgs } from "./src/buildFfmpegCommand.ts";
    import { reflectionGeometry } from "./src/buildPhotoEffects.ts";
    const at = (srcWidth, srcHeight, rendererParams = {}) => ({ ...${STEP}, effect: "portrait_reflection", srcWidth, srcHeight, rendererParams });
    const graph = (step) => { const a = buildSlideArgs(step); const i = a.findIndex((x) => x === "-vf" || x === "-filter_complex"); return a[i + 1]; };
    console.log(JSON.stringify({ port: reflectionGeometry(at(3840, 5760)), land: reflectionGeometry(at(4896, 3264)), old: reflectionGeometry(at(0, 0)),
      blurred: graph(at(3840, 5760)), wall: graph(at(3840, 5760, { background: "#253B32" })) }));
  `);
  const floor = Math.round(1080 * 0.06) + Math.round(1080 * 0.68);
  for (const [g, ar] of [[out.port, 2 / 3], [out.land, 1.5]]) {
    assert.ok(Math.abs(g.innerW / g.innerH - ar) < 0.01, `print ${g.innerW}x${g.innerH} keeps ${ar}`);
    assert.equal(g.y + g.innerH + 2 * g.border, floor, "stands on the same floor line");
    assert.ok(g.innerW + 2 * g.border <= Math.round(1920 * 0.62));
  }
  assert.ok(out.port.innerW < 600, "a portrait print is no longer padded out to a 1190px white card");
  assert.deepEqual([out.old.innerW, out.old.border], [Math.round(1920 * 0.62), 0], "unknown size keeps the old card");
  assert.match(out.blurred, /gblur=sigma=32/);
  assert.doesNotMatch(out.wall, /gblur=sigma=32/);
  assert.match(out.wall, /color=0x253b32@1/);
});

test("tilt_shift: horizontal by default (unchanged), a standing column around the couple when asked", () => {
  const out = runTs(`
    import { buildSlideArgs } from "./src/buildFfmpegCommand.ts";
    const at = (rendererParams) => ({ ...${STEP}, effect: "tilt_shift", srcWidth: 4896, srcHeight: 3264, focusX: 0.25, focusY: 0.5,
      tiltShift: { focusY: 0.5, bandHeight: 0.22, blur: 14 }, rendererParams });
    const graph = (step) => { const a = buildSlideArgs(step); return a[a.indexOf("-vf") + 1]; };
    console.log(JSON.stringify({ base: graph(at({})), v: graph(at({ axis: "vertical", blur: 18 })), bad: graph(at({ axis: "up", blur: 99 })) }));
  `);
  assert.match(out.base, /abs\(Y-540\)/);
  assert.match(out.base, /gblur=sigma=14\.00/);
  assert.match(out.v, /abs\(X-480\)/, "centred on focusX .25 of 1920");
  assert.match(out.v, /gblur=sigma=18\.00/);
  assert.match(out.bad, /abs\(Y-540\)/, "an unknown axis is no axis");
  assert.match(out.bad, /gblur=sigma=30\.00/, "blur is clamped, not refused, at render time");
});
