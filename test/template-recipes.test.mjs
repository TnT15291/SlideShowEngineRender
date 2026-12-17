import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { buildPhotoAssignmentRequests, impliedSlotOrient } from "../scripts/lib/templatePhotoRequests.mjs";
import { resolveTemplate, visualSignature } from "../scripts/lib/lookResolver.mjs";
import { perceptualSignature } from "../scripts/lib/geometrySignature.mjs";
import { hasEnglishCopy, inspectCaptionLanguage } from "../scripts/lib/captionLanguage.mjs";
import { scenePhotoCount } from "../scripts/lib/scenePhotoCount.mjs";
import { letterboxBarHeight, minimumTextSize, textSlotsClearLetterbox } from "../scripts/lib/rules/thresholds.mjs";
import { createTextMeasurer } from "../scripts/lib/textMeasure.mjs";

const root = process.cwd();
const library = JSON.parse(fs.readFileSync(path.join(root, "layouts", "library.json"), "utf8"));
const recipes = fs.readdirSync(path.join(root, "story-templates"))
  .filter((file) => file.endsWith(".json"))
  .map((file) => JSON.parse(fs.readFileSync(path.join(root, "story-templates", file), "utf8")));

test("default template overlays leave the photographs in control", () => {
  for (const recipe of recipes) {
    const overlays = recipe.defaults?.overlays || [];
    const totalOpacity = overlays.reduce((sum, overlay) => sum + (overlay.opacity ?? 1), 0);
    assert.ok(
      totalOpacity <= 0.3,
      `${recipe.id} stacks ${totalOpacity.toFixed(2)} opacity across its full-film overlays`,
    );
  }
});
test("authored special transitions stay inside their own grammar limits", () => {
  for (const recipe of recipes) {
    const limits = recipe.transitionGrammar?.limits || {};
    for (const [role, limit] of Object.entries(limits)) {
      const count = recipe.scenes.filter((scene) => scene.transitionRole === role).length;
      assert.ok(count <= limit, `${recipe.id} authors ${count} ${role} beats but caps them at ${limit}`);
    }
  }
});

test("six-frame montage recipes author all six supported photo slots", () => {
  const sixFrameEffects = new Set(["collage_grid", "memory_wall"]);
  for (const recipe of recipes) {
    for (const scene of recipe.scenes.filter((item) => sixFrameEffects.has(item.effect))) {
      const slot = scene.photoSlots?.[0];
      assert.equal(
        slot?.count,
        6,
        `${recipe.id}/${scene.id} authors ${slot?.count ?? 0} photos for ${scene.effect}; expected 6`,
      );
    }
  }
});

test("fixed montage grids keep their authored photo count under gentle pacing", () => {
  const scene = {
    id: "six-grid",
    effect: "collage_grid",
    photoSlots: [{ slot: "grid", count: 6, fixedCount: true }],
  };
  const [request] = buildPhotoAssignmentRequests({
    scenes: [scene],
    library: { layouts: [] },
    direction: { pacing: { controls: { montagePhotoMultiplier: 0.8 } } },
  });
  assert.equal(request.count, 6);
});

test("gentle pacing does not shrink multi-photo hybrid scenes", () => {
  const scene = {
    id: "hybrid-filmstrip",
    effect: "still",
    renderer: "remotion",
    template: "match_cut_windows",
    photoSlots: [{ slot: "assets", count: 3 }],
  };
  const direction = { pacing: { controls: { montagePhotoMultiplier: 0.8 } } };
  const [request] = buildPhotoAssignmentRequests({
    scenes: [{ id: "opening", effect: "video_background" }, scene],
    library: { layouts: [] },
    direction,
  });

  assert.equal(request.count, 3);
  assert.equal(scenePhotoCount(scene, { direction }), request.count);
});

// Both of these ask "how many different PICTURES", so both resolve the recipe first: a
// scene may name its composition through a look rather than a layout, and two recipes on
// one layout are two different pictures once their own looks dress it.
const resolved = new Map(recipes.map((recipe) =>
  [recipe.id, resolveTemplate(recipe, { library }).scenes]));

test("every recipe offers at least seven distinct authored layout looks", () => {
  for (const recipe of recipes) {
    const looks = new Set(
      resolved.get(recipe.id)
        .filter((scene) => scene.effect === "layer_scene")
        .map(visualSignature),
    );
    assert.ok(
      looks.size >= 7,
      `${recipe.id} has ${looks.size} authored layout looks; expected at least 7`,
    );
  }
});

// Every composition a recipe can put on screen, including the two the solver reaches for
// on its own: a wordless recurrence's muteFallback, and each repeat variant that swaps the
// picture. On a long film those beats hold most of the screen time, so leaving them out
// would measure a recipe by scenes the viewer spends the least time looking at.
const compositionsOf = (recipe) => {
  const seen = new Set();
  const add = (scene, alternative) => {
    const merged = { ...scene, ...(alternative || {}) };
    if (alternative?.look) delete merged.layout;
    else if (alternative?.layout) delete merged.look;
    const [only] = resolveTemplate({ ...recipe, scenes: [merged] }, { library }).scenes;
    if (only?.resolvedLayout) {
      seen.add(perceptualSignature(only, recipe, library, library.meta.canvas));
    }
  };
  for (const scene of recipe.scenes || []) {
    if (scene.effect !== "layer_scene") continue;
    add(scene, null);
    if (scene.muteFallback) add(scene, scene.muteFallback);
    for (const variant of scene.repeatable?.variants || []) {
      if (variant.look || variant.layout) add(scene, variant);
    }
  }
  return seen;
};

// Two recipes are two products. They may share the library's geometry — that is what a
// shared layout library is FOR — but a couple choosing between them must not be shown the
// same film twice, so each recipe dresses those primitives in its own frame language, type
// scale and grade (its `layoutPresets` entry plus its `looks`). The bar: any two recipes
// differ in at least two thirds of what a viewer can actually see.
//
// This is the regression that let the per-theme `*_plate` generator ship: it wrote one
// frame per libraryTheme, so all nine white_weddings recipes wore byte-identical looks and
// the nearest pair overlapped 75%. Nothing measured it, because every existing check reads
// ONE recipe at a time.
//
// Scored on perceptualSignature, NOT visualSignature. The fix for that regression gave every
// recipe its own layoutPresets frame, which perturbs the visualSignature hash — so all 300
// pairs scored 0% and this guard quietly became incapable of failing, while thirteen recipes
// still drew the same three-photo row behind thirteen different borders. Byte differences are
// not picture differences; perceptualSignature buckets the dressing by what the eye resolves.
const LOOKALIKE_BAR = 1 / 3;
const LOOKALIKE_CEILING = 1 / 2;
// Debt, not licence. A pair may leave this ledger; none may join it. The recorded value is
// the overlap when it was logged — exceeding it is a regression even while listed.
const KNOWN_LOOKALIKES = new Map();

test("no two recipes share more than a third of what a viewer sees", () => {
  const sets = new Map(recipes.map((recipe) => [recipe.id, compositionsOf(recipe)]));
  const overBar = new Map();
  const overCeiling = [];

  for (let i = 0; i < recipes.length; i++) {
    for (let j = i + 1; j < recipes.length; j++) {
      const a = sets.get(recipes[i].id);
      const b = sets.get(recipes[j].id);
      if (!a.size || !b.size) continue;
      const shared = [...a].filter((signature) => b.has(signature));
      const overlap = shared.length / Math.min(a.size, b.size);
      const key = [recipes[i].id, recipes[j].id].sort().join(" ~ ");
      const detail = `${key}: ${shared.length}/${Math.min(a.size, b.size)} (${(overlap * 100).toFixed(1)}%)`;
      if (overlap > LOOKALIKE_CEILING) overCeiling.push(detail);
      if (overlap > LOOKALIKE_BAR) overBar.set(key, { overlap, detail });
    }
  }

  // Nothing may cross the hard ceiling, ledger or not.
  assert.deepEqual(overCeiling, [], `recipe pairs past the ${LOOKALIKE_CEILING * 100}% ceiling:\n  ${overCeiling.join("\n  ")}`);

  const unlisted = [...overBar.entries()]
    .filter(([key]) => !KNOWN_LOOKALIKES.has(key))
    .map(([, value]) => value.detail);
  assert.deepEqual(unlisted, [], `new recipe pairs that look like each other:\n  ${unlisted.join("\n  ")}`);

  const worsened = [...overBar.entries()]
    .filter(([key, value]) => KNOWN_LOOKALIKES.has(key) && value.overlap > KNOWN_LOOKALIKES.get(key) + 1e-9)
    .map(([key, value]) => `${value.detail}, logged at ${(KNOWN_LOOKALIKES.get(key) * 100).toFixed(1)}%`);
  assert.deepEqual(worsened, [], `known lookalike pairs got worse:\n  ${worsened.join("\n  ")}`);

  // Keep the ledger honest: a pair that no longer breaches the bar must be struck off, so
  // the list can only ever shrink.
  const stale = [...KNOWN_LOOKALIKES.keys()].filter((key) => !overBar.has(key));
  assert.deepEqual(stale, [], `these pairs no longer breach the bar; remove them from KNOWN_LOOKALIKES:\n  ${stale.join("\n  ")}`);
});

// A scene declares the SHAPE of photograph it wants (`photoSlots[].orient`) and a look
// declares WHERE the photograph sits. Nothing joined the two: templatePhotoRequests reads
// `orient` straight off the scene and never looks at the resolved slot, so moving a slot from
// portrait to landscape leaves the request still asking for a portrait photograph, which then
// gets cover-fitted into a landscape box and loses roughly half its height — the half with the
// faces in it. validateLook checks the canvas (V4) and text occlusion (V5) but not this.
//
// The adoption map has an orientation contract, but it only covers adoptions declared there;
// the hand-written three_photo_row batch bypassed it and introduced two of these.
const SQUARE_TOLERANCE = 1.1;   // shared with adoptNewPrimitives' slotClass
const shapeOf = (slot) => {
  if (slot.height > slot.width * SQUARE_TOLERANCE) return "portrait";
  if (slot.width > slot.height * SQUARE_TOLERANCE) return "landscape";
  return "square";
};
// Debt, not licence: this list may shrink, never grow. It held four pre-existing misfits when
// the guard was written; the per-recipe photo-geometry pass retired all four, because giving a
// slot its own arrangement is also the moment to make it the shape its scene asked for.
const KNOWN_ORIENTATION_MISFITS = new Set();

// A scene addresses its layout by slot id. Name one the layout does not have and nothing
// raises a word: templatePhotoRequests looks the id up and finds nothing, so the author's
// `orient` and `quality: "best"` are dropped and the slot is filled as though unspecified;
// layerSceneBuilder likewise renders only text keys that match a real text slot, so authored
// copy for a key that does not exist never reaches the screen.
//
// Found 2026-08-01: six such declarations across four recipes, including a "title reprise"
// beat whose only two text keys were both dead — it had been rendering with no words at all.
test("every scene addresses slots its layout actually has", () => {
  const offenders = [];
  for (const recipe of recipes) {
    for (const scene of resolved.get(recipe.id)) {
      const layout = scene.resolvedLayout;
      if (scene.effect !== "layer_scene" || !layout) continue;
      const photoIds = new Set((layout.photoSlots || []).map((slot) => slot.id));
      const textIds = new Set((layout.textSlots || []).map((slot) => slot.id));

      for (const definition of scene.photoSlots || []) {
        if (definition.slot && !photoIds.has(definition.slot)) {
          offenders.push(
            `${recipe.id}/${scene.id}: photo slot '${definition.slot}' does not exist on `
            + `${scene.layout} (has ${[...photoIds].join(", ")}) — its orient/quality are ignored`,
          );
        }
      }
      for (const key of Object.keys(scene.text || {})) {
        if (!textIds.has(key)) {
          offenders.push(
            `${recipe.id}/${scene.id}: text key '${key}' is not a slot on ${scene.layout} `
            + `(has ${[...textIds].join(", ")}) — this copy never renders`,
          );
        }
      }
    }
  }
  assert.deepEqual(offenders, [], `declarations addressing slots that do not exist:\n  ${offenders.join("\n  ")}`);
});

test("a slot's resolved shape matches the photograph its scene asks for", () => {
  const offenders = [];
  const seen = new Set();
  for (const recipe of recipes) {
    for (const scene of resolved.get(recipe.id)) {
      const layout = scene.resolvedLayout;
      if (scene.effect !== "layer_scene" || !layout) continue;
      const backgroundSlotId = layout.background?.type === "photo_full_bleed"
        ? layout.background.slot
        : null;
      for (const slot of layout.photoSlots || []) {
        if (slot.id === backgroundSlotId) continue;
        const asked = (scene.photoSlots || [])
          .find((candidate) => candidate.slot === slot.id)?.orient;
        if (!asked || asked === "any") continue;
        const actual = shapeOf(slot);
        const opposite = (asked === "portrait" && actual === "landscape")
          || (asked === "landscape" && actual === "portrait");
        if (!opposite) continue;
        const key = `${recipe.id}/${scene.id}.${slot.id}`;
        seen.add(key);
        if (KNOWN_ORIENTATION_MISFITS.has(key)) continue;
        offenders.push(`${key}: asks ${asked}, slot resolves to ${actual} (${slot.width}x${slot.height})`);
      }
    }
  }
  assert.deepEqual(offenders, [],
    `photo requests that land on the wrong shape:\n  ${offenders.join("\n  ")}`);

  const stale = [...KNOWN_ORIENTATION_MISFITS].filter((key) => !seen.has(key));
  assert.deepEqual(stale, [],
    `these no longer misfit; strike them from KNOWN_ORIENTATION_MISFITS:\n  ${stale.join("\n  ")}`);
});

test("scalable gallery tails do not collapse back to one shared look sequence", () => {
  const signatures = recipes.map((recipe) => {
    const tail = resolved.get(recipe.id)
      .filter((scene) => /^s8[345]_/.test(scene.id))
      .map(visualSignature);
    assert.equal(tail.length, 3, `${recipe.id} must author three scalable tail looks`);
    return tail.join(" > ");
  });
  const clashes = signatures.filter((s, i) => signatures.indexOf(s) !== i);
  assert.deepEqual(
    clashes, [],
    `every recipe must own a distinct scalable gallery look sequence; shared: ${[...new Set(clashes)].join(" | ")}`,
  );
});

test("cinematic gallery keeps portrait-safe contain crops on a light matte", () => {
  const gallery = resolved.get("cinematic-film-01")
    .find((scene) => scene.id === "s83_gallery_matte");

  assert.deepEqual(
    gallery.resolvedLayout.background,
    { type: "tint", color: "#D8CFC0" },
  );
});

test("photo-rich recipe tails have distinct treatment sequences", () => {
  const tails = recipes
    .map((recipe) => ({
      id: recipe.id,
      scenes: resolved.get(recipe.id).filter((scene) => /^s8[0-2]_/.test(scene.id)),
    }))
    .filter(({ scenes }) => scenes.length > 0);

  const sequences = tails.map(({ id, scenes }) => {
    assert.equal(scenes.length, 3, `${id} must author all three photo-rich tail beats`);
    return scenes.map(visualSignature).join(" > ");
  });
  const clashes = sequences.filter((sequence, index) => sequences.indexOf(sequence) !== index);
  assert.deepEqual(
    clashes,
    [],
    `recipe tails must not share one treatment sequence: ${[...new Set(clashes)].join(" | ")}`,
  );

  const usage = new Map();
  for (const { scenes } of tails) {
    for (const scene of scenes) {
      const signature = visualSignature(scene);
      usage.set(signature, (usage.get(signature) || 0) + 1);
    }
  }
  const maxShared = Math.ceil(tails.length / 3);
  for (const [signature, count] of usage) {
    assert.ok(
      count <= maxShared,
      `${signature} occupies ${count}/${tails.length * 3} photo-rich tail beats; cap is ${maxShared}`,
    );
  }
});

test("every recipe keeps authored copy at a readable, role-aware type scale", () => {
  for (const recipe of recipes) {
    for (const scene of resolved.get(recipe.id).filter((item) => item.effect === "layer_scene" && item.text)) {
      for (const slot of scene.resolvedLayout?.textSlots || []) {
        if (!scene.text[slot.id]) continue;
        const minimum = minimumTextSize(slot);
        assert.ok(
          slot.sizePx >= minimum,
          `${recipe.id}/${scene.id}/${slot.id} (${slot.role || slot.fontRole}) is ${slot.sizePx}px; expected at least ${minimum}px`,
        );
      }
    }
  }
});

test("the multisong album offers copy variants for its long-form narrative cards", () => {
  const recipe = recipes.find((item) => item.id === "classic-multisong-album-01");
  for (const [sceneId, slots] of Object.entries({
    s01_opening: ["quote"],
    s05_three_photo_row: ["heading", "caption"],
    s14_story_pair: ["body"],
    s16_polaroid_memories: ["heading"],
  })) {
    const scene = recipe.scenes.find((item) => item.id === sceneId);
    for (const slot of slots) {
      assert.equal(scene.text[slot].length, 3, `${recipe.id}/${sceneId}/${slot} needs three variants`);
      assert.equal(new Set(scene.text[slot]).size, 3, `${recipe.id}/${sceneId}/${slot} repeats a variant`);
    }
  }
});

test("the white-weddings title reprise does not repeat its opening copy verbatim", () => {
  const recipe = recipes.find((item) => item.id === "white-weddings-full-01");
  const reprise = recipe.scenes.find((item) => item.id === "s84_title_reprise");
  const earlier = recipe.scenes.slice(0, recipe.scenes.indexOf(reprise));
  const authored = new Set(earlier.flatMap((scene) => [
    ...Object.values(scene.text ?? {}).flatMap((value) => Array.isArray(value) ? value : [value]),
    ...(Array.isArray(scene.captionPattern) ? scene.captionPattern : [scene.captionPattern]),
  ]).filter((value) => typeof value === "string" && value.trim()));
  for (const value of Object.values(reprise.text)) {
    assert.ok(!authored.has(value), `${recipe.id}/${reprise.id} repeats earlier copy: ${value}`);
  }
});

// Clearing `duplicate_caption` is not free: the first rewrite cleared it with a
// heading that no longer fitted — three wrapped lines, 285px of text in a 150px
// slot — which `fit_text` then rescues by dropping the title from 72px to 56px.
// Surviving QA by being repaired is not the same as being authored to fit, and
// nothing else in the suite could tell the two apart, so this measures the real
// glyphs against the real slot. Customer names are substituted at a typical
// length: the recipe cannot control how long a couple's names are, and fit_text
// remains the right answer for the pair that does not fit.
test("the white-weddings title reprise fits its slot instead of leaning on fit_text", () => {
  const recipe = recipes.find((item) => item.id === "white-weddings-full-01");
  const reprise = recipe.scenes.find((item) => item.id === "s84_title_reprise");
  const layout = library.layouts.find((item) => item.id === recipe.looks[reprise.look].layout);
  const sample = (value) => value.replace(/\{\{bride\}\}/g, "Linh").replace(/\{\{groom\}\}/g, "Nam").replace(/\{\{[^}]+\}\}/g, "X");
  const measure = (text, slot) => createdMeasurer.inspect({
    text: sample(text), fontFile: recipe.defaults.fonts[slot.fontRole], size: slot.sizePx,
    width: slot.width, height: slot.height, lineSpacing: slot.lineSpacing || 0,
  });
  const createdMeasurer = createTextMeasurer({ root });
  try {
    for (const slot of layout.textSlots) {
      const value = reprise.text[slot.id];
      if (typeof value !== "string") continue;
      const measured = measure(value, slot);
      assert.ok(measured.fits, `${recipe.id}/${reprise.id}:${slot.id} measures ` +
        `${Math.round(measured.widest)}x${Math.round(measured.blockHeight)} inside ${slot.width}x${slot.height}`);
    }
    // Proved red against the copy this replaced, so the test cannot quietly
    // start passing for a reason other than the one it was written for.
    const heading = layout.textSlots.find((slot) => slot.id === "heading");
    assert.equal(measure("{{bride}} & {{groom}} · Chuyện chúng mình", heading).fits, false,
      "the overflow that made this test necessary now fits — the measurement has lost its teeth");
  } finally {
    createdMeasurer.close();
  }
});

// Cinematic bars are painted over the finished card, so a layer_scene's own words end up
// UNDER them — and every other gate waves it through: the bars are inside the canvas, they
// are below the 5% title-safe margin, and the text still fits its own slot. preflightTimeline
// stops such a render, but only once someone runs one. `cinematic-film-01` is the only recipe
// that draws bars today and every one of its cards clears them by 12px or more; this is what
// keeps that true the next time someone reaches for a different layout.
//
// Judged on the first line, which is all the renderer guarantees: drawtext anchors the block
// at slot.y and never wraps by itself. A slot whose BOX dips into a bar while its line of
// text sits above it is deliberate — full_bleed_quote is authored exactly that way.
test("a recipe that draws cinematic bars puts no words underneath them", () => {
  const canvas = { width: 1920, height: 1080 };
  let checked = 0;
  for (const recipe of recipes) {
    const bar = letterboxBarHeight(recipe.defaults?.color, canvas);
    if (!bar) continue;
    for (const scene of recipe.scenes) {
      const layoutId = recipe.looks?.[scene.look]?.layout ?? scene.layout;
      const layout = library.layouts.find((item) => item.id === layoutId);
      if (!layout) continue;
      const hidden = (layout.textSlots ?? []).filter((slot) =>
        slot.y < bar || slot.y + (slot.sizePx ?? 0) > canvas.height - bar);
      assert.equal(textSlotsClearLetterbox(layout, bar, canvas), true,
        `${recipe.id}/${scene.id} draws ${bar}px bars over ${layoutId}'s ` +
        `${hidden.map((slot) => `${slot.id} (y=${slot.y}, ${slot.sizePx}px)`).join(", ")}`);
      checked += (layout.textSlots ?? []).length;
    }
  }
  // A contract that silently checks nothing is worse than no contract: if the look-to-layout
  // resolution above ever stops finding layouts, this says so instead of going green.
  assert.ok(checked >= 10, `only measured ${checked} text slot(s) — the letterbox contract has stopped reaching the recipes`);
});

test("an art-directed recipe thumbnail names a real renderable scene", () => {
  for (const recipe of recipes.filter((item) => item.thumbnailScene)) {
    const scene = recipe.scenes.find((item) => item.id === recipe.thumbnailScene);
    assert.ok(scene, `${recipe.id}: thumbnail scene ${recipe.thumbnailScene} is missing`);
    assert.equal(scene.effect, "layer_scene", `${recipe.id}: thumbnail scene must be engine-native`);
  }
});

test("authored text does not sit on photos without a protective panel", () => {
  const intersection = (a, b) => {
    const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
    const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
    return { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), width, height };
  };
  const area = (box) => box.width * box.height;

  for (const recipe of recipes) {
    for (const scene of resolved.get(recipe.id).filter((item) => item.effect === "layer_scene" && item.text)) {
      const layout = scene.resolvedLayout;
      const backgroundSlot = layout.background?.type === "photo_full_bleed"
        ? layout.background.slot
        : null;
      const panels = (layout.panels || []).filter((panel) => panel.z === "over_photos");

      for (const textSlot of layout.textSlots || []) {
        if (!scene.text[textSlot.id]) continue;
        for (const photoSlot of (layout.photoSlots || []).filter((slot) => slot.id !== backgroundSlot)) {
          const collision = intersection(textSlot, photoSlot);
          const collisionArea = area(collision);
          if (!collisionArea) continue;

          const protectedArea = panels.reduce(
            (largest, panel) => Math.max(largest, area(intersection(collision, panel))),
            0,
          );
          assert.ok(
            protectedArea / collisionArea >= 0.8,
            `${recipe.id}/${scene.id}: text ${textSlot.id} overlaps photo ${photoSlot.id} without a protective panel`,
          );
        }
      }
    }
  }
});

test("every template owns two or three advanced signature scenes", () => {
  const advanced = new Set(["mask_reveal", "double_exposure", "video_background", "portrait_reflection", "floating_card_gallery", "moving_background_echo", "panel_flip"]);
  for (const recipe of recipes) {
    const signatures = recipe.scenes.filter((scene) => scene.signature);
    const hybrids = recipe.scenes.filter((scene) => scene.renderer && scene.template);
    assert.ok(hybrids.length >= 2 && hybrids.length <= 3, `${recipe.id} has ${hybrids.length} hybrid signature scenes; expected 2-3`);
    assert.ok(signatures.some((scene) => advanced.has(scene.effect) || scene.renderer === "remotion" || scene.renderer === "blender"), `${recipe.id} signature is not an advanced effect`);
  }
});

// Recipes are AUTHORED in Vietnamese; an English film is made by rewriting them
// (lib/recipeCopyPolicy.mjs runs writeRecipeCopy.mjs only for language "en"). So a recipe
// authored in English has no rewrite step on the default vi path — it simply ships in the
// wrong language. classic-multisong-album-01 and studio-white-prewedding-01 both did, with
// their own intro prose written in Vietnamese, and every vi job on them raised QA's
// caption_language finding for a defect that lives in the recipe file.
test("every recipe's authored copy is Vietnamese", () => {
  for (const recipe of recipes) {
    const copy = [];
    const collect = (value) => {
      if (typeof value === "string") copy.push(value);
      else if (Array.isArray(value)) value.forEach(collect);
      else if (value && typeof value === "object") collect(value.value);
    };
    for (const scene of recipe.scenes) {
      for (const source of [scene, scene.muteFallback, ...(scene.repeatable?.variants ?? [])]) {
        if (!source) continue;
        Object.values(source.text ?? {}).forEach(collect);
        collect(source.captionPattern);
      }
    }
    const englishCopy = copy.filter(hasEnglishCopy);
    assert.deepEqual(englishCopy, [], `${recipe.id}: authored display copy contains English`);
    // The same detector QA runs on the finished film, so passing here means the film cannot
    // be flagged for the recipe's own words.
    const verdict = inspectCaptionLanguage(copy, "vi");
    assert.ok(
      !verdict.flags.includes("wrong_caption_language"),
      `${recipe.id}: ${copy.length} authored string(s) carry no Vietnamese (${verdict.signals.enWords} English words)`,
    );
  }
});

// End-to-end on the recipe and settings from the real report: two songs chosen, musicMode
// "full_song" (the intake dropdown has no playlist option), language vi, and no brief — the
// three things that each used to leak English or drop a track.
test("a two-song Vietnamese job keeps both tracks and puts no English on screen", (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "multisong-vi-"));
  const names = [`multisong-a-${process.pid}-${Date.now()}`, `multisong-b-${process.pid}-${Date.now()}`];
  const analyses = names.map((name) => path.join(root, "analysis", "music", `${name}.json`));
  t.after(() => {
    fs.rmSync(temp, { recursive: true, force: true });
    for (const file of analyses) fs.rmSync(file, { force: true });
  });

  const durations = [190, 255];
  analyses.forEach((file, index) => fs.writeFileSync(file, JSON.stringify({
    analysisVersion: 2,
    duration: durations[index],
    beatGrid: { beatSeconds: 0.5, phase: 0, source: "test" },
    phrases: Array.from({ length: Math.floor(durations[index] / 8) }, (_, i) => ({ index: i, time: i * 8, kind: "phrase" })),
    envelope: Array.from({ length: durations[index] * 2 }, () => 0.5),
  })));

  const photosPath = path.join(temp, "photos.json");
  const outPath = path.join(temp, "timeline.json");
  fs.writeFileSync(photosPath, JSON.stringify({
    photos: Array.from({ length: 130 }, (_, i) => ({
      file: `input/${String(i + 1).padStart(3, "0")}.jpg`,
      w: 1920, h: 1080,
      orient: i % 3 ? "landscape" : "portrait",
      qualityNorm: 0.9 - i / 1000,
      sharpness: 30, meanLuma: 128,
      focusX: 0.5, focusY: 0.45,
    })),
  }));

  const result = spawnSync(process.execPath, [
    "scripts/applyStoryTemplate.mjs",
    "--template", "story-templates/classic-multisong-album-01.json",
    "--photos", photosPath,
    "--music", `music/${names[0]}.mp3`,
    "--extra-music", `music/${names[1]}.mp3`,
    "--out", outPath,
    "--language", "vi",
    "--music-mode", "full_song",
    "--accept-misfit",
  ], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);

  const timeline = JSON.parse(fs.readFileSync(outPath, "utf8"));
  assert.equal(timeline.music.length, 2, "both chosen songs must reach the timeline");
  assert.equal(timeline.music[1].path, `music/${names[1]}.mp3`);
  assert.equal(timeline.recipeDecisions.musicEdit.mode, "playlist");
  assert.equal(timeline.recipeDecisions.musicEdit.promotedFrom, "full_song");
  assert.ok(timeline.audio.crossfade > 0, "a playlist needs a crossfade to join its tracks");
  // 190 + 255 with one 2s crossfade eaten at the joint.
  assert.equal(timeline.recipeDecisions.musicEdit.sourceDuration, 443);

  // A hybrid scene's effect is the "still" placeholder, but its params are the template's
  // and must arrive whole: s09_checker_mosaic asks for an 8x5 board, not the default.
  const mosaic = timeline.slides.find((slide) => slide.template === "checker_mosaic");
  assert.ok(mosaic, "the recipe's checker_mosaic signature scene should be built");
  assert.equal(mosaic.params.columns, 8);
  assert.equal(mosaic.params.rows, 5);

  const visible = timeline.slides.flatMap((slide) => [
    ...(slide.captions || []).map((caption) => caption.text),
    ...(slide.layers || []).filter((layer) => layer.type === "text").map((layer) => layer.text),
  ]).filter(Boolean);
  const language = inspectCaptionLanguage(visible, "vi");
  assert.equal(language.flagged, 0, `English on screen: ${JSON.stringify(visible)}`);
  // No --brief, so every token fell back. Those fallbacks are copy and follow --language.
  assert.equal(language.signals.enWords, 0, `English token fallbacks: ${JSON.stringify(visible)}`);
});

test("recipe copy includes captionPattern in the language rewrite contract", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "recipe-copy-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const recipePath = path.join(dir, "recipe.json");
  const outPath = path.join(dir, "copy.json");
  fs.writeFileSync(recipePath, JSON.stringify({
    id: "caption-contract",
    name: "Caption Contract",
    scenes: [{
      id: "s01",
      captionPattern: ["Canned caption A", "Canned caption B"],
      text: { heading: ["Canned heading A", "Canned heading B"], names: "{{bride}} & {{groom}}" },
    }],
  }));
  const env = { ...process.env };
  delete env.DEEPSEEK_API_KEY;
  const run = spawnSync(process.execPath, [
    "scripts/writeRecipeCopy.mjs",
    "--recipe", recipePath,
    "--out", outPath,
    "--language", "vi",
  ], { cwd: root, env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const copy = JSON.parse(fs.readFileSync(outPath, "utf8"));
  assert.equal(copy.totalSlots, 2);
  assert.equal(copy.factSlotsWithheld, 1);
  assert.equal(copy.scenes.s01.captionPattern, "Canned caption A");
});

// Every one of the library's 104 photo slots leaves `orient` unset, so buildPhotoAssignmentRequests
// resolved all of them to "any" and the solver's orientation machinery — a strict filter, a
// supply-aware ordering, a fallback — was fully built and never given anything to enforce. What
// that produced: a portrait photograph in the 3.93:1 banner of stacked_horizon_trio, which QA
// then "rescued" into `contain` at 17% of its slot.
test("a slot's shape constrains the orientation the solver seats in it", () => {
  assert.equal(impliedSlotOrient({ width: 1180, height: 300 }), "landscape"); // stacked_horizon_trio
  assert.equal(impliedSlotOrient({ width: 540, height: 890 }), "portrait");
  assert.equal(impliedSlotOrient({ width: 520, height: 520 }), "any", "a square slot takes either");
  assert.equal(impliedSlotOrient({ width: 620, height: 500 }), "any", "1.24 is squarer than the threshold");
  assert.equal(impliedSlotOrient({}), "any", "geometry we do not have cannot imply anything");

  const library = JSON.parse(fs.readFileSync("layouts/library.json", "utf8"));
  const layout = library.layouts.find((l) => l.id === "stacked_horizon_trio");
  assert.ok(layout, "stacked_horizon_trio should exist");
  const scenes = [
    { id: "s01", effect: "still", photoSlots: [{ slot: "hero" }] },
    { id: "s02", effect: "layer_scene", layout: layout.id },
  ];
  const requests = buildPhotoAssignmentRequests({ scenes, library });
  const banner = requests.filter((r) => r.sceneId === "s02");
  assert.equal(banner.length, layout.photoSlots.length);
  assert.ok(banner.every((r) => r.orient === "landscape"),
    `banner slots asked for ${banner.map((r) => r.orient).join(", ")}`);

  // A recipe that states its own orientation still outranks the geometry.
  const declared = buildPhotoAssignmentRequests({
    scenes: [scenes[0], { ...scenes[1], photoSlots: layout.photoSlots.map((s) => ({ slot: s.id, orient: "portrait" })) }],
    library,
  }).filter((r) => r.sceneId === "s02");
  assert.ok(declared.every((r) => r.orient === "portrait"), "an authored orient must win");
});
