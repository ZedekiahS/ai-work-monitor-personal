// Which GPT model wrote a list of "random" numbers. Models prefer different numbers,
// so a few lists tell them apart. Method and reference answers come from ModelTrace
// and Dubias (xqy2006, MIT); scripts/build-model-fingerprints.ts makes the data file.
import data from "./model-fingerprint-bank.json" with { type: "json" };

export type FingerprintBank = {
  source: string;
  /** Day the reference answers were last collected. */
  built: string;
  models: { id: string; also: string[] }[];
  mean: number[];
  scale: number[];
  /** Directions that follow the wording around the task rather than the model. */
  nuisance: number[][];
  centroids: number[][];
  /** Turns scores into shares, by number of lists; fitted on answers left out. */
  sharpness: number[];
  /** How often the left-out answers were named right, by number of lists. */
  accuracy: number[];
};
export const fingerprintBank: FingerprintBank = data;

/** Numbers from 1 to this one are asked for. */
export const highest = 355;
/** The longest stretch of numbers without words in between, at most `wanted` of them. */
export function readNumbers(text: string, wanted = Infinity) {
  let best: number[] = [], run: number[] = [], end = 0;
  for (const match of text.matchAll(/\d+/g)) {
    if (/\p{L}/u.test(text.slice(end, match.index))) run = [];
    const value = Number(match[0]);
    if (value >= 1 && value <= highest) run.push(value);
    if (run.length > best.length) best = run;
    end = match.index + match[0].length;
  }
  return best.slice(0, wanted);
}
/** Fewer numbers than this say too little. */
export const enoughNumbers = (wanted: number) => Math.max(80, Math.ceil(wanted * 0.55));

const dot = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i], 0);
export const unit = (v: number[]) => {
  const length = Math.sqrt(dot(v, v)) || 1;
  return v.map((x) => x / length);
};
/** Where one list lies compared with the average model. */
export function fingerprintOf(numbers: number[], bank: Pick<FingerprintBank, "mean" | "scale" | "nuisance">) {
  const counts = Array<number>(highest).fill(0.5);
  for (const n of numbers) counts[n - 1]++;
  const total = numbers.length + highest / 2;
  let out = counts.map((c, i) => (Math.sqrt(c / total) - bank.mean[i]) / bank.scale[i]);
  for (const direction of bank.nuisance) {
    const share = dot(out, direction);
    out = out.map((x, i) => x - share * direction[i]);
  }
  return unit(out);
}
/** Likeness of one list to every model, on a scale that does not depend on the list. */
export function likeness(fingerprint: number[], centroids: number[][]) {
  const raw = centroids.map((c) => dot(fingerprint, c)), mean = raw.reduce((a, b) => a + b, 0) / raw.length;
  const spread = Math.sqrt(raw.reduce((sum, x) => sum + (x - mean) ** 2, 0) / raw.length) || 1;
  return raw.map((x) => (x - mean) / spread);
}
export function shares(scores: number[], sharpness: number) {
  const top = Math.max(...scores), weights = scores.map((x) => Math.exp((x - top) * sharpness)), sum = weights.reduce((a, b) => a + b, 0);
  return weights.map((x) => x / sum);
}

/** A share this low for the chosen model is a sign that another one answered; about 1 in 100 at worst by luck. */
export const farOff = 0.01;

export type Match = { id: string; share: number };
/** Every known model with its share of the evidence, the most likely first. */
export function matchFingerprint(lists: number[][], bank = fingerprintBank): Match[] {
  if (!lists.length) return [];
  const each = lists.map((list) => likeness(fingerprintOf(list, bank), bank.centroids));
  const scores = bank.models.map((_, i) => each.reduce((sum, s) => sum + s[i], 0) / each.length);
  const share = shares(scores, bank.sharpness[Math.min(lists.length, bank.sharpness.length) - 1]);
  return bank.models.map((m, i) => ({ id: m.id, share: share[i] })).sort((a, b) => b.share - a.share);
}
/** The reference a Codex model name belongs to, or null when there is none yet. */
export const referenceOf = (model: string, bank = fingerprintBank) =>
  bank.models.find((m) => m.id === model || m.also.includes(model))?.id ?? null;
