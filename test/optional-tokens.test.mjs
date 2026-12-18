// A brief may leave {{meetingPlace}} / {{yearsTogether}} out, and there is no neutral
// word to stand in for either. three-chapters-biography-01 shipped "Từ  đến hôm nay" and
// " năm của những chuyến đi…" on such a brief. The build now drops a line it cannot
// complete (completableVariants) and prefers the line naming what the couple did give;
// the lint (optional_token) makes every such field carry a line that needs no token.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { completableVariants, OPTIONAL_TOKENS, tokensIn } from "../scripts/lib/copyVariants.mjs";
import { evaluateStoryTemplate } from "../scripts/lib/rules/templateRules.mjs";

const root = process.cwd();
const RECIPE = "story-templates/three-chapters-biography-01.json";
const library = JSON.parse(fs.readFileSync(path.join(root, "layouts/library.json"), "utf8"));
const full = { bride: "Linh", groom: "Nam", meetingPlace: "Đà Lạt", yearsTogether: "5" };
const bare = { bride: "Linh", groom: "Nam", meetingPlace: "", yearsTogether: "" };

test("tokensIn lists the tokens a line uses", () => {
  assert.deepEqual(tokensIn("Từ {{meetingPlace}} đến {{date}}"), ["meetingPlace", "date"]);
  assert.deepEqual(tokensIn("không có token"), []);
  assert.deepEqual(tokensIn(undefined), []);
  assert.deepEqual([...OPTIONAL_TOKENS].sort(), ["meetingPlace", "yearsTogether"]);
});

test("a line the brief cannot complete is dropped; one naming what it gave is preferred", () => {
  const field = ["Từ {{meetingPlace}} đến hôm nay", "Từ ngày đầu đến hôm nay", "Từ lần đầu gặp đến hôm nay"];
  assert.deepEqual(completableVariants(field, bare), field.slice(1));
  assert.deepEqual(completableVariants(field, full), [field[0]]);
  // A plain string the brief cannot complete is no copy at all, not a holed sentence.
  assert.equal(completableVariants("{{yearsTogether}} năm", bare), "");
  assert.equal(completableVariants(["{{meetingPlace}}"], bare), "");
});

test("a field every line of which can be completed comes back unchanged", () => {
  const field = ["{{bride}} & {{groom}}", "Hai đứa mình"];
  assert.equal(completableVariants(field, full), field);
  assert.equal(completableVariants("Câu cố định", bare), "Câu cố định");
  assert.equal(completableVariants(undefined, bare), undefined);
  const object = { value: ["A", "B"], fontRole: "heading" };
  assert.equal(completableVariants(object, bare), object);
});

test("lint: a field whose every line needs an optional token is an error", () => {
  const recipe = JSON.parse(fs.readFileSync(path.join(root, RECIPE), "utf8"));
  const scene = recipe.scenes.find((s) => s.id === "s05_journey");
  const ids = (result) => result.errors.filter((f) => f.check === "optional_token").map((f) => f.detail);

  assert.deepEqual(ids(evaluateStoryTemplate(recipe, { library })), []);
  scene.text = { heading: "Từ {{meetingPlace}} đến hôm nay", caption: ["{{yearsTogether}} năm", "{{yearsTogether}} năm bên nhau"] };
  const found = ids(evaluateStoryTemplate(recipe, { library }));
  assert.equal(found.length, 2);
  assert.match(found[0], /text\.heading .*\{\{meetingPlace\}\}/);
  assert.match(found[1], /text\.caption .*\{\{yearsTogether\}\}/);
  // Composed copy is written for one job's brief; the build's narrowing still covers it.
  assert.deepEqual(ids(evaluateStoryTemplate(recipe, { library, profile: "composed" })), []);
});

function buildWithBrief(temp, brief) {
  const analysisDir = path.join(temp, "analysis");
  const musicName = `tokens-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  fs.mkdirSync(path.join(analysisDir, "music"), { recursive: true });
  const photos = Array.from({ length: 40 }, (_, i) => ({
    file: `input/${String(i + 1).padStart(3, "0")}.jpg`,
    orient: i % 2 ? "portrait" : "landscape", qualityNorm: 0.9 - i / 1000, sharpness: 30, meanLuma: 128,
  }));
  const photosPath = path.join(temp, "photos.json");
  fs.writeFileSync(photosPath, JSON.stringify({ photos }));
  fs.writeFileSync(path.join(analysisDir, "photo_content.json"), JSON.stringify({ photos: photos.map((p) => ({ file: p.file, tags: [] })) }));
  const duration = 180;
  fs.writeFileSync(path.join(analysisDir, "music", `${musicName}.json`), JSON.stringify({
    analysisVersion: 2, duration, envelope: [], beatGrid: { beatSeconds: 0.5, phase: 0, source: "test" },
    phrases: Array.from({ length: duration / 8 + 1 }, (_, i) => ({ index: i, time: Math.min(duration, i * 8), kind: "phrase" })),
  }));
  const briefPath = path.join(temp, "brief.json");
  fs.writeFileSync(briefPath, JSON.stringify(brief));
  const outPath = path.join(temp, "timeline.json");
  const r = spawnSync(process.execPath, ["scripts/applyStoryTemplate.mjs", "--template", RECIPE, "--photos", photosPath,
    "--music", `music/${musicName}.mp3`, "--analysis-dir", analysisDir, "--brief", briefPath, "--out", outPath,
    "--accept-misfit"], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return JSON.parse(fs.readFileSync(outPath, "utf8"));
}

const journeyText = (tl) => {
  const slide = tl.slides.find((s) => s.id === "s05_journey");
  assert.ok(slide, "s05_journey did not reach the film");
  return (slide.layers || []).filter((l) => l.type === "text").map((l) => l.text);
};

test("build: a brief without the place or the years ships whole sentences", (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "optional-tokens-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const text = journeyText(buildWithBrief(temp, { bride: "Linh", groom: "Nam" }));
  assert.equal(text.length, 2, JSON.stringify(text));
  for (const line of text) {
    assert.doesNotMatch(line, /\{\{|\s{2}|^\s|^năm /, `holed line: ${JSON.stringify(line)}`);
  }
});

test("build: a brief that names the place and the years says them", (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "optional-tokens-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const text = journeyText(buildWithBrief(temp, { bride: "Linh", groom: "Nam", meetingPlace: "Đà Lạt", yearsTogether: "5" }));
  assert.deepEqual(text, ["Từ Đà Lạt đến hôm nay", "5 năm của những chuyến đi, tiếng cười và trưởng thành bên nhau."]);
});
