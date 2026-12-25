// Rebuilds core/model-fingerprint-bank.json from data/unified_bank.json of the npm
// package `lmfpd` (https://github.com/Ikaleio/dubias, MIT):
//   npx tsx scripts/build-model-fingerprints.ts path/to/unified_bank.json
import fs from "node:fs";
import { farOff, highest, likeness, shares, unit, type FingerprintBank } from "../core/model-fingerprint.js";

const [file] = process.argv.slice(2);
if (!file) throw Error("Give the path of unified_bank.json");
const bank = JSON.parse(fs.readFileSync(file, "utf8")), marginal = bank.robust.hellinger;
// Codex only serves these; fewer candidates also means fewer mix-ups.
const models = bank.models.filter((m: any) => /^gpt-[5-9]/.test(m.id));
const round = (digits: number) => (v: number[]) => v.map((x) => Number(x.toFixed(digits)));
const [mean, scale] = [marginal.feature_mean, marginal.feature_scale].map(round(5));
const nuisance: number[][] = marginal.nuisance_basis.map(round(4));
const dot = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i], 0);
/** The bank keeps how often each number came up, not the order. */
const place = (counts: number[]) => {
  const total = counts.reduce((a, b) => a + b, 0) + highest / 2;
  let out = counts.map((c, i) => (Math.sqrt((c + 0.5) / total) - mean[i]) / scale[i]);
  for (const direction of nuisance) { const share = dot(out, direction); out = out.map((x, i) => x - share * direction[i]); }
  return unit(out);
};
const average = (rows: number[][]) => unit(rows[0].map((_, i) => rows.reduce((sum, r) => sum + r[i], 0)));
const answers: number[][][] = models.map((m: any) => m.frequency_references.map(place));
const centroids = answers.map(average).map(round(4));

// Name answers that were left out of their own model's average.
let seed = 7;
const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const trials = 400, sharpness: number[] = [], accuracy: number[] = [];
for (const lists of [1, 2, 3]) {
  const results: { scores: number[]; right: number }[] = [];
  answers.forEach((own, right) => {
    for (let t = 0; t < trials; t++) {
      const picked = new Set<number>();
      while (picked.size < lists) picked.add(random(own.length));
      const others = centroids.map((c, i) => (i === right ? average(own.filter((_, at) => !picked.has(at))) : c));
      const each = [...picked].map((at) => likeness(own[at], others));
      results.push({ right, scores: others.map((_, i) => each.reduce((sum, s) => sum + s[i], 0) / lists) });
    }
  });
  const loss = (beta: number) => -results.reduce((sum, r) => sum + Math.log(Math.max(shares(r.scores, beta)[r.right], 1e-12)), 0);
  let best = 0.5;
  for (let beta = 0.5; beta <= 20; beta += 0.1) if (loss(beta) < loss(best)) best = beta;
  const named = results.map((r) => { const s = shares(r.scores, best), top = s.indexOf(Math.max(...s)); return { ...r, top }; });
  sharpness.push(Number(best.toFixed(1)));
  accuracy.push(Number((named.filter((r) => r.top === r.right).length / named.length).toFixed(3)));
  console.log(`${lists} list(s): right ${(accuracy.at(-1)! * 100).toFixed(1)}%, sharpness ${sharpness.at(-1)}`);
  if (lists === 3) models.forEach((m: any, i: number) => {
    const own = named.filter((r) => r.right === i), share = (test: (r: (typeof own)[number]) => boolean) => `${(own.filter(test).length / own.length * 100).toFixed(1)}%`;
    console.log(`  ${m.id}: right ${share((r) => r.top === i)}, false alarm ${share((r) => shares(r.scores, best)[i] < farOff)}`);
  });
}

const out: FingerprintBank = {
  source: "https://github.com/Ikaleio/dubias", built: bank.built_at.slice(0, 10),
  // Models the reference cannot tell apart share one entry, "gpt-6-astra/6.1-sol".
  models: models.map((m: any) => ({ id: m.id, also: m.display_name.split("/").slice(1).map((name: string) => (name.startsWith("gpt-") ? name : `gpt-${name}`)) })),
  mean, scale, nuisance, centroids, sharpness, accuracy,
};
fs.writeFileSync(new URL("../core/model-fingerprint-bank.json", import.meta.url), `{\n${Object.entries(out).map(([key, value]) => `${JSON.stringify(key)}:${JSON.stringify(value)}`).join(",\n")}\n}\n`);
