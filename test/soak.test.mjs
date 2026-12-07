// Ten simulated minutes of the real demo room with elves: the game keeps moving,
// every layer type actually turns up, and there's never more than one winner per present.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { Room } from "../netlify/server/room.mjs";

test("demo room soak: layers match the odds, one winner per present, no stalls", () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 5_000_000 });
  try {
    const room = new Room({ id: "demo", title: "Demo", host: "x", kind: "demo", elves: true, theme: "holiday", status: "live", prizes: [], winners: [] });
    const msgs = [];
    const s = { readyState: 1, send: (d) => msgs.push(JSON.parse(d)) };
    room.join(s, { pid: "p-watcher", name: "Watcher", geo: { city: "Lagos", cc: "NG", lat: 6.5, lon: 3.4 } });
    for (let i = 0; i < 600; i++) mock.timers.tick(1000);

    const layers = msgs.filter((m) => m.t === "layer");
    const counts = {};
    for (const l of layers) counts[l.effect] = (counts[l.effect] ?? 0) + 1;
    const wins = msgs.filter((m) => m.t === "win");
    const spawns = msgs.filter((m) => m.t === "spawn");
    const perPresent = {};
    for (const w of wins) perPresent[w.win.n ?? w.win.at] = (perPresent[w.win.n ?? w.win.at] ?? 0) + 1;

    console.log(`  ${layers.length} layers, ${wins.length} wins, ${spawns.length} presents, ${msgs.filter((m) => m.t === "tour").length} world tours`, counts);
    assert.ok(wins.length >= 5, "presents get opened");
    assert.ok(Object.values(perPresent).every((n) => n === 1), "one winner per present");
    for (const e of ["normal", "sticky", "slippery", "heavy", "golden"]) assert.ok(counts[e] > 0, `${e} turns up`);
    assert.ok(counts.normal > counts.slippery, "plain layers are the most common");
  } finally {
    mock.timers.reset();
  }
});
