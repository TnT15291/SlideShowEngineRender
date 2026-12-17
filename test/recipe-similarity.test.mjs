import test from "node:test";
import assert from "node:assert/strict";
import {
  POSITIONS, sampleSlideIndices, ssimGray, rgbHistogram, histogramIntersection,
  compareRecipes, diffAgainstBaseline,
} from "../scripts/compareRecipesSamePhotos.mjs";

const W = 160, H = 90;

function gray(fill) {
  const img = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) img[y * W + x] = fill(x, y);
  return img;
}
const cream = () => gray(() => 235);
const cardLeft = () => gray((x, y) => (x > 20 && x < 70 && y > 15 && y < 75 ? (x * 7 + y * 3) % 200 : 235));
const cardRight = () => gray((x, y) => (x > 90 && x < 140 && y > 15 && y < 75 ? (x * 5 + y * 11) % 200 : 235));
const stripes = () => gray((x) => (x % 8 < 4 ? 20 : 220));
const rgbOf = (img) => { const rgb = new Uint8Array(img.length * 3); img.forEach((v, i) => rgb.fill(v, i * 3, i * 3 + 3)); return rgb; };
const frame = (img) => ({ gray: img, hist: rgbHistogram(rgbOf(img)) });
const film = (images) => Object.fromEntries(POSITIONS.map((pos, k) => [pos, frame(images[k])]));

test("sampleSlideIndices: opening, three body points, closing — body never on a bookend", () => {
  assert.deepEqual(sampleSlideIndices(20), [0, 5, 10, 14, 19]);
  assert.deepEqual(sampleSlideIndices(5), [0, 1, 2, 3, 4]);
  assert.deepEqual(sampleSlideIndices(3), [0, 1, 1, 1, 2]);
  assert.deepEqual(sampleSlideIndices(0), []);
});

test("ssimGray: 1 for identical frames, low for unrelated ones, refuses mismatched sizes", () => {
  assert.equal(ssimGray(cardLeft(), cardLeft(), W, H), 1);
  assert.ok(ssimGray(cardLeft(), stripes(), W, H) < 0.3);
  // Same cream page, card moved to the other side: alike in background, not in layout.
  const moved = ssimGray(cardLeft(), cardRight(), W, H);
  assert.ok(moved > 0.3 && moved < 0.9, `moved card ssim ${moved}`);
  assert.throws(() => ssimGray(cardLeft(), new Uint8Array(10), W, H), /size mismatch/);
});

test("histogramIntersection: 1 for the same palette, 0 for disjoint palettes", () => {
  assert.equal(Math.round(histogramIntersection(frame(cream()).hist, frame(cream()).hist) * 1000) / 1000, 1);
  assert.equal(histogramIntersection(frame(gray(() => 0)).hist, frame(gray(() => 255)).hist), 0);
});

test("compareRecipes: a shared closing is a duplicate-frame finding with a stable key", () => {
  const frames = {
    a: film([cardLeft(), stripes(), cardRight(), stripes(), cream()]),
    b: film([stripes(), cardRight(), stripes(), cardLeft(), cream()]),
  };
  const { pairs, findings } = compareRecipes(frames);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].matched.closing, 1);
  const dup = findings.filter((f) => f.rule === "duplicate-frame");
  assert.ok(dup.some((f) => f.key === "duplicate-frame|a:closing|b:closing"));
  // a's opening reappears as b's body75: caught across positions, not only at matched ones.
  assert.ok(dup.some((f) => f.key === "duplicate-frame|a:opening|b:body75"));
  assert.ok(!findings.some((f) => f.rule === "sibling-look"), "one shared frame does not make two films siblings");
});

test("compareRecipes: two films alike throughout are sibling-look", () => {
  const same = [cardLeft(), cardRight(), cream(), cardLeft(), cream()];
  const { findings } = compareRecipes({ x: film(same), y: film(same) });
  assert.ok(findings.some((f) => f.key === "sibling-look|x|y"));
});

test("diffAgainstBaseline: reports new debt and paid debt separately", () => {
  const findings = [{ key: "k1" }, { key: "k3" }];
  const { added, resolved } = diffAgainstBaseline(findings, ["k1", "k2"]);
  assert.deepEqual(added.map((f) => f.key), ["k3"]);
  assert.deepEqual(resolved, ["k2"]);
});
