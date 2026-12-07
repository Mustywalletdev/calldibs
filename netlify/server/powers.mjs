// Player powers: earned by playing (never bought), at most MAX_HELD at once.

export const POWERS = {
  shield: { emoji: "🛡️", label: "Shield", text: "Blocks your next bad layer." },
  speed: { emoji: "⚡", label: "Speed Rip", text: "Rip two layers at once." },
  freeze: { emoji: "⏸️", label: "Time Freeze", text: "+3 seconds on your timer." },
  second: { emoji: "💖", label: "Second Chance", text: "Saves you once from getting knocked out." },
};

export const MAX_HELD = 2;
export const FREEZE_MS = 3000;
export const EARN_EVERY = 3; // clean passes in a row

export function emptyPowers() {
  return { shield: 0, speed: 0, freeze: 0, second: 0 };
}

export function heldCount(powers) {
  return Object.values(powers).reduce((a, b) => a + b, 0);
}

// Give a random power if there's room. Returns the id or null.
export function grantRandom(player, rng = Math.random) {
  if (!player.powers) player.powers = emptyPowers();
  if (heldCount(player.powers) >= MAX_HELD) return null;
  const ids = Object.keys(POWERS);
  const id = ids[Math.floor(rng() * ids.length)];
  player.powers[id]++;
  return id;
}
