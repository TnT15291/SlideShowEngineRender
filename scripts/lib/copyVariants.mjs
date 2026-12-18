// Deterministic per-field variant selection: a recipe scene may author `text`/
// `captionPattern` as an ARRAY of 2-3 equivalent lines instead of one string, so
// two couples buying the same template don't receive byte-identical wording.
// Selection must stay reproducible across re-renders of the SAME brief (same
// discipline as textCache.mjs) — no Math.random/Date.now anywhere here.

export function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  // Plain FNV-1a's low bits barely mix — multiplying by an odd constant preserves
  // a simple XOR-parity chain in bit 0 — and `% 2` (the common case: a 2-option
  // variant array) reads exactly that weak bit. Two different couples could land
  // on identical picks for EVERY field at once off one shared low bit (observed
  // empirically, see test/copy-variants.test.mjs). Finish with murmur3's fmix32
  // avalanche so every output bit is a well-mixed function of the whole string
  // before anything reduces it mod N.
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Pick one entry from an array-valued recipe field. `seed` identifies the
 *  customer (e.g. hashSeed of "bride|groom|date"); `key` identifies the FIELD
 *  (e.g. "sceneId:slotId") so different fields on the same customer don't all
 *  flip together off one global index. A non-array value passes through
 *  unchanged — every scene authored before this existed renders byte-for-byte
 *  the same as it always did. */
export function pickVariant(value, seed, key = "") {
  if (!Array.isArray(value)) return value;
  if (!value.length) return undefined;
  const fieldSeed = key ? hashSeed(`${seed}:${key}`) : seed;
  return value[fieldSeed % value.length];
}

// Tokens a brief may leave out with nothing to put in their place. The others
// ({{bride}}, {{date}}, …) fall back to a neutral phrase in applyStoryTemplate, but
// there is no neutral meeting place or number of years: filled with "", they leave a
// hole in the middle of a sentence ("Từ  đến hôm nay", " năm của những chuyến đi").
export const OPTIONAL_TOKENS = Object.freeze(["meetingPlace", "yearsTogether"]);

const TOKEN = /\{\{(\w+)\}\}/g;

/** The token names a copy line uses, in order. */
export function tokensIn(text) {
  return typeof text === "string" ? [...text.matchAll(TOKEN)].map((m) => m[1]) : [];
}

/** Narrow a copy field to the lines this brief can complete, before a variant is picked.
 *  `tokens` maps token name → value; a line naming a token whose value is empty can
 *  only ship with a hole in it, so it is dropped. Among the lines that survive, those
 *  that name an OPTIONAL token are preferred: the couple told us where they met, so the
 *  film says it, instead of shipping the generic line half the time. A field left with
 *  no line returns "", which every caller already treats as "no copy here".
 *
 *  Only string entries are judged; an object entry ({ value, ... }) passes, and its own
 *  `value` is narrowed when the caller picks inside it. When every line can be
 *  completed and none names an optional token, the field comes back unchanged, so
 *  the pick (and the film) is the same as before this existed. */
export function completableVariants(value, tokens) {
  const lines = Array.isArray(value) ? value : [value];
  const completable = lines.filter((line) => tokensIn(line).every((name) => tokens[name]));
  if (!completable.length) return "";
  const personal = completable.filter((line) => tokensIn(line).some((name) => OPTIONAL_TOKENS.includes(name)));
  const chosen = personal.length ? personal : completable;
  if (!Array.isArray(value)) return chosen[0];
  return chosen.length === value.length ? value : chosen;
}
