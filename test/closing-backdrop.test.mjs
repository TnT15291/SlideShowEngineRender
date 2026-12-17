// A recipe's closing card is its own (lookResolver I5). Before the `closing` block every
// recipe ended on the same picture — the ending photo full-bleed under a 42% black scrim
// with white names — and a same-photo render of all 25 recipes put 113 of 300 pairs at
// SSIM ≥ 0.9 on that one frame. These tests hold the three things that must not drift:
// the default is still that old card exactly, a block can only spend the photo the
// closing already owns, and a block that cannot render is caught by the lint, not by a
// customer.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { resolveScene, validateClosing, validateLook } from "../scripts/lib/lookResolver.mjs";
import { clampFrameToBox, createLayerSceneBuilder, faceCropLoss, fitInsetToPhoto } from "../scripts/lib/layerSceneBuilder.mjs";

const root = process.cwd();
const library = JSON.parse(fs.readFileSync(path.join(root, "layouts", "library.json"), "utf8"));
const canvas = { width: 1920, height: 1080 };
const framePresets = { ...library.designTokens.framePreset, soft: { radius: 40 } };
const closingLayout = library.layouts.find((l) => l.id === "closing_names");

const closingScene = () => ({
  id: "s_close",
  effect: "layer_scene",
  durationRole: "closing",
  look: "close",
  text: { names: "An & Bình", date: "12.07.2026" },
});
const templateWith = (closing, textSlots = {}) => ({
  looks: { close: { layout: "closing_names", layoutOverrides: { textSlots }, ...(closing ? { closing } : {}) } },
});

function build(closing, textSlots = {}) {
  const template = templateWith(closing, textSlots);
  const { scene, errors } = resolveScene(closingScene(), { template, library });
  assert.deepEqual(errors, []);
  const builder = createLayerSceneBuilder({
    library,
    libraryPath: "layouts/library.json",
    endingPhoto: { file: "ending.jpg" },
    heroPhoto: { file: "hero.jpg" },
    getExpandedScenes: () => [],
    getGlobalAssignments: () => new Map(),
    take: () => { throw new Error("a closing card must never draw from the pool"); },
    claimPhoto: () => {},
    pic: (file, x, y, width, height, extra = {}) => {
      const { treatment, ...rest } = extra;
      return { type: "image", path: file, x, y, width, height, ...rest };
    },
    rect: (x, y, width, height, color, opacity) => ({ type: "rect", x, y, width, height, color, opacity }),
    libTheme: () => ({ background: "#FBF6ED", palette: { text: "#2D2D33" } }),
    resolveColor: (c) => c,
    resolveFrame: (name) => (typeof name === "string" ? framePresets[name] : name),
    photoStart: () => 0,
    copyMap: {},
    pickVariant: (v) => v,
    fill: (v) => v,
    resolveFont: () => "fonts/x.ttf",
    defaultTextColor: () => "#2D2D33",
    contrastingInk: (bg) => (bg === "#FBF6ED" || bg === "#FFFFFF" ? "#2D2D33" : "#FFFFFF"),
    textStart: () => 0.2,
    txt: (text, font, x, y, width, height, size, color, align) => ({ type: "text", text, x, y, width, height, size, color, align }),
  });
  return builder(scene).layers;
}

test("no closing block: the closing card is the old one, layer for layer", () => {
  const layers = build(undefined);
  assert.deepEqual(layers.slice(0, 2).map((l) => [l.type, l.path ?? l.color, l.x, l.y, l.width, l.height, l.opacity]), [
    ["image", "ending.jpg", 0, 0, 1920, 1080, undefined],
    ["rect", "#000000", 0, 0, 1920, 1080, 0.42],
  ]);
  assert.ok(layers.filter((l) => l.type === "text").every((l) => l.color === "#FFFFFF"));
});

test("photo backdrop: the scrim is the recipe's — colour, density and band", () => {
  const layers = build({ backdrop: "photo", scrim: { color: "#D96F32", opacity: 0.86, x: 0, y: 600, width: 1920, height: 340 } });
  const scrim = layers.find((l) => l.type === "rect");
  assert.deepEqual([scrim.color, scrim.opacity, scrim.y, scrim.height], ["#D96F32", 0.86, 600, 340]);
  // A light, dense scrim is what the names are read against; a thin one is not.
  const light = build({ backdrop: "photo", scrim: { color: "#FFFFFF", opacity: 0.86 } });
  assert.ok(light.filter((l) => l.type === "text").every((l) => l.color === "#2D2D33"));
  const thin = build({ backdrop: "photo", scrim: { color: "#FFFFFF", opacity: 0.3 } });
  assert.ok(thin.filter((l) => l.type === "text").every((l) => l.color === "#FFFFFF"));
});

test("inset backdrop: paper, then the ENDING photo where the recipe put it, framed", () => {
  const names = { x: 200, y: 380, width: 820, height: 220 };
  const layers = build({ backdrop: "inset", fill: "#11100F", photo: { x: 1120, y: 140, width: 600, height: 800, rotation: 3 }, frame: "soft", ink: "#E8D3A4" }, { names });
  assert.deepEqual([layers[0].type, layers[0].color, layers[0].opacity], ["rect", "#11100F", 1]);
  const photo = layers.find((l) => l.type === "image");
  assert.deepEqual([photo.path, photo.x, photo.y, photo.width, photo.height, photo.rotation, photo.frame], ["ending.jpg", 1120, 140, 600, 800, 3, { radius: 40 }]);
  assert.equal(layers.filter((l) => l.type === "image").length, 1, "one photo — the one the closing owns");
  assert.ok(layers.filter((l) => l.type === "text").every((l) => l.color === "#E8D3A4"));
});

test("fill backdrop: no photograph at all, names in the theme's ink on the theme's paper", () => {
  const layers = build({ backdrop: "fill" });
  assert.equal(layers.filter((l) => l.type === "image").length, 0);
  assert.equal(layers[0].color, "#FBF6ED");
  assert.ok(layers.filter((l) => l.type === "text").every((l) => l.color === "#2D2D33"));
});

test("a closing block on any scene but the closing card is an error", () => {
  const { errors } = resolveScene({ id: "s5", effect: "layer_scene", durationRole: "normal", look: "close" },
    { template: templateWith({ backdrop: "fill" }), library });
  assert.equal(errors.length, 1);
  assert.match(errors[0].detail, /not the closing card/);
});

test("the closing block is part of the look's signature, so a restyled closing counts as dressed", () => {
  const sig = (closing) => resolveScene(closingScene(), { template: templateWith(closing), library }).scene.resolvedSignature;
  assert.notEqual(sig({ backdrop: "fill" }), sig(undefined));
  assert.notEqual(sig({ backdrop: "fill" }), sig({ backdrop: "inset", photo: { x: 0, y: 0, width: 900, height: 1080 } }));
});

test("validateClosing: what cannot render is refused", () => {
  const resolved = { textSlots: closingLayout.textSlots };
  const check = (closing) => validateClosing("close", closing, resolved, { canvas, framePresets }).map((f) => f.detail);
  assert.deepEqual(check({ backdrop: "inset", photo: { x: 1300, y: 100, width: 520, height: 260 } }), []);
  assert.match(check({ backdrop: "curtain" })[0], /backdrop 'curtain'/);
  assert.match(check({ backdrop: "inset" })[0], /needs photo/);
  assert.match(check({ backdrop: "inset", photo: { x: 1500, y: 0, width: 600, height: 400 } }).join(), /leaves the 1920x1080 canvas/);
  // closing_names' names slot is 260..1660 × 380..600: a photo in the middle buries it.
  assert.match(check({ backdrop: "inset", photo: { x: 700, y: 300, width: 500, height: 500 } }).join(), /covers \d+% of text slot 'names'/);
  assert.match(check({ backdrop: "inset", photo: { x: 1300, y: 100, width: 520, height: 260 }, frame: "nope" }).join(), /unknown frame preset/);
  assert.match(check({ backdrop: "fill", scrim: { color: "#000000" } }).join(), /scrim only applies/);
  assert.match(check({ backdrop: "photo", scrim: { color: "black" } }).join(), /not #rrggbb/);
  assert.match(check({ backdrop: "photo", scrim: { x: 0, y: 0 } }).join(), /needs all of x, y, width, height/);
  assert.match(check({ backdrop: "photo", flourish: true }).join(), /unknown key 'flourish'/);
});

test("validateLook runs the closing check against the look's own text positions", () => {
  // Moving the names out of the way is what makes room for an inset photo.
  const look = (namesX) => ({
    layout: "closing_names",
    layoutOverrides: { textSlots: { names: { x: namesX, width: 700 }, date: { x: namesX, width: 700 } } },
    closing: { backdrop: "inset", photo: { x: 1000, y: 140, width: 700, height: 800 } },
  });
  const errs = (l) => validateLook("close", l, { template: { looks: {} }, library }).filter((f) => /closing:/.test(f.detail));
  assert.deepEqual(errs(look(160)), []);
  assert.ok(errs(look(900)).length > 0);
});

test("every shipped recipe has its own closing, and every one of them validates", () => {
  const dir = path.join(root, "story-templates");
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const recipe = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    const closing = recipe.scenes.find((s) => s.durationRole === "closing");
    const look = recipe.looks?.[closing?.look];
    assert.ok(look?.closing, `${recipe.id}: closing look '${closing?.look}' has no closing block`);
    const findings = validateLook(closing.look, look, { template: recipe, library }).filter((f) => f.severity !== "warning");
    assert.deepEqual(findings, [], `${recipe.id}`);
  }
});

// The real ending photo the same-photo audit used: landscape 3:2, the couple at the left.
const landscapeCouple = { w: 4896, h: 3264, faceBoxEstimate: { x: 0.068, y: 0.463, width: 0.362, height: 0.216 }, focusX: 0.249, focusY: 0.571 };

test("an inset the renderer would refuse to crop moves toward the photo's shape, inside its rect", () => {
  // heritage-ceremony's arch: 520x840. Cut to that, this photo loses most of both faces;
  // the renderer would letterbox it and leave an empty gold arch around a small picture.
  const rect = { x: 240, y: 120, width: 520, height: 840 };
  assert.ok(faceCropLoss(landscapeCouple.faceBoxEstimate, { width: 4896, height: 3264 }, rect.width, rect.height, 0.249, 0.571) > 0.18);
  const box = fitInsetToPhoto(rect, landscapeCouple, 0.18);
  assert.ok(box.x >= rect.x && box.y >= rect.y && box.x + box.width <= rect.x + rect.width && box.y + box.height <= rect.y + rect.height, JSON.stringify(box));
  assert.ok(Math.abs((box.x + box.width / 2) - (rect.x + rect.width / 2)) <= 1, "centred across");
  assert.ok(Math.abs((box.y + box.height / 2) - (rect.y + rect.height / 2)) <= 1, "centred down");
  assert.ok(faceCropLoss(landscapeCouple.faceBoxEstimate, { width: 4896, height: 3264 }, box.width, box.height, 0.249, 0.571) <= 0.18 * 0.9);
  assert.ok(box.width / box.height > rect.width / rect.height, "moved toward landscape");
  assert.ok(box.width / box.height < 4896 / 3264 + 1e-9, "but no further than the photo itself");
});

test("an inset that crops safely, or a photo with no face, keeps the rect as authored", () => {
  const wide = { x: 140, y: 200, width: 980, height: 680 };
  assert.deepEqual(fitInsetToPhoto(wide, landscapeCouple, 0.18), wide);
  const tall = { x: 240, y: 120, width: 520, height: 840 };
  assert.deepEqual(fitInsetToPhoto(tall, { ...landscapeCouple, faceBoxEstimate: undefined }, 0.18), tall);
  assert.deepEqual(fitInsetToPhoto(tall, landscapeCouple, 0), tall, "face-safe framing disabled");
});

test("a frame cut for the authored rect is clamped to the box it landed on", () => {
  assert.deepEqual(clampFrameToBox({ radius: [260, 260, 0, 0], border: 8 }, 520, 380), { radius: [190, 190, 0, 0], border: 8 });
  assert.deepEqual(clampFrameToBox({ radius: 40 }, 300, 300), { radius: 40 });
  assert.equal(clampFrameToBox(undefined, 10, 10), undefined);
});
