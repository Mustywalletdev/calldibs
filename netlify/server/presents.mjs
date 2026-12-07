// Present types. To add one, add an entry here: layer count range, layer odds,
// how many explosives it may hold, and how it looks. Nothing else needs to change.

export const PRESENT_TYPES = {
  normal: {
    id: "normal",
    label: "Present",
    emoji: "🎁",
    blurb: "A regular present.",
    layers: [7, 14],
    weights: { normal: 55, sticky: 12, slippery: 10, heavy: 10, golden: 10, explosive: 3 },
    maxExplosive: 1,
  },
  mystery: {
    id: "mystery",
    label: "Mystery Present",
    emoji: "❓",
    blurb: "Anything can happen. Way more surprises inside.",
    layers: [7, 14],
    weights: { normal: 25, sticky: 17, slippery: 17, heavy: 17, golden: 17, explosive: 7 },
    maxExplosive: 2,
  },
  cursed: {
    id: "cursed",
    label: "Cursed Present",
    emoji: "💀",
    blurb: "Fewer layers, so it opens fast. Nastier ones, though.",
    layers: [5, 9],
    weights: { normal: 35, sticky: 20, slippery: 10, heavy: 15, golden: 5, explosive: 15 },
    maxExplosive: 3,
  },
  golden: {
    id: "golden",
    label: "Golden Present",
    emoji: "🌟",
    blurb: "The big one. More layers, more golden luck.",
    layers: [10, 16],
    weights: { normal: 55, sticky: 8, slippery: 7, heavy: 5, golden: 22, explosive: 3 },
    maxExplosive: 1,
  },
};

export function presentType(id) {
  return PRESENT_TYPES[id] ?? PRESENT_TYPES.normal;
}

export function publicType(id) {
  const t = presentType(id);
  return { id: t.id, label: t.label, emoji: t.emoji, blurb: t.blurb };
}

// The demo drop mixes types so people see all of them.
export function randomDemoType(rng = Math.random) {
  const r = rng();
  if (r < 0.55) return "normal";
  if (r < 0.75) return "mystery";
  if (r < 0.9) return "cursed";
  return "golden";
}
