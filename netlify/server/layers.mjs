// Hidden layers. Each present is a stack of layers generated on the server when it spawns.
// Players only learn what a layer was when they rip it. The last layer is always the prize.

export const EFFECTS = {
  normal: { emoji: "🎀", label: "Plain", text: "Nothing happened. Keep going?", negative: false },
  sticky: { emoji: "🍯", label: "STICKY!", text: "−2 seconds", negative: true },
  slippery: { emoji: "🧈", label: "SLIPPERY!", text: "It slipped out of your hands", negative: true },
  heavy: { emoji: "🪨", label: "HEAVY!", text: "Next rip is twice as slow", negative: true },
  golden: { emoji: "✨", label: "GOLDEN!", text: "+3 seconds", negative: false },
  explosive: { emoji: "💥", label: "BOOM!", text: "It blew up in your hands", negative: true },
};

export const STICKY_MS = 2000;
export const GOLDEN_MS = 3000;
export const MAX_LEFT_MS = 10000;
export const HEAVY_PEEL_MS = 2600;

const SAFE_START = 2; // no explosive in the first two layers

function weighted(weights, rng) {
  const entries = Object.entries(weights);
  const sum = entries.reduce((s, [, w]) => s + w, 0);
  let r = rng() * sum;
  for (const [k, w] of entries) {
    if ((r -= w) < 0) return k;
  }
  return entries[0][0];
}

// type: a present type from presents.mjs. Returns an array of effect ids; the last is "prize".
export function generateLayers(type, rng = Math.random) {
  const [min, max] = type.layers;
  const total = min + Math.floor(rng() * (max - min + 1));
  const layers = [];
  let explosives = 0;
  for (let i = 0; i < total - 1; i++) {
    let e = weighted(type.weights, rng);
    if (e === "explosive" && (i < SAFE_START || explosives >= type.maxExplosive)) e = "normal";
    if (e === "explosive") explosives++;
    layers.push(e);
  }
  layers.push("prize");
  return layers;
}
