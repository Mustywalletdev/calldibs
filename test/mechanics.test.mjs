// Game rules, tested against the real Room with a simulated clock.
import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Room, HOLD_MS, PEEL_MS } from "../netlify/server/room.mjs";
import { generateLayers, STICKY_MS, GOLDEN_MS, HEAVY_PEEL_MS, MAX_LEFT_MS } from "../netlify/server/layers.mjs";
import { PRESENT_TYPES } from "../netlify/server/presents.mjs";
import { newWorld, scoreHandoff, continentOf, TOUR_POINTS } from "../netlify/server/world.mjs";
import { FREEZE_MS } from "../netlify/server/powers.mjs";

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 }));
afterEach(() => mock.timers.reset());

const tick = (ms) => mock.timers.tick(ms);
const GEO = {
  lagos: { city: "Lagos", cc: "NG", lat: 6.5, lon: 3.4 },
  abuja: { city: "Abuja", cc: "NG", lat: 9, lon: 7.4 },
  kano: { city: "Kano", cc: "NG", lat: 12, lon: 8.5 },
  tokyo: { city: "Tokyo", cc: "JP", lat: 35.7, lon: 139.7 },
  berlin: { city: "Berlin", cc: "DE", lat: 52.5, lon: 13.4 },
};

function sock() {
  const s = { readyState: 1, msgs: [], send: (d) => s.msgs.push(JSON.parse(d)) };
  return s;
}

let seq = 0;
function makeRoom({ kind = "host", elves = false, powers = true, prizes, theme } = {}) {
  return new Room({
    id: `t${++seq}`,
    title: "Test",
    host: "Host",
    kind,
    elves,
    powers,
    theme,
    status: "live",
    prizes: prizes ?? [{ type: "code", label: "Prize 1", code: "CODE-1", presentType: "normal" }, { type: "code", label: "Prize 2", code: "CODE-2" }],
    winners: [],
  });
}

function join(room, name, geo = GEO.lagos) {
  const s = sock();
  const pid = `p-${name}`;
  room.join(s, { pid, name, geo });
  return { s, pid, p: room.players.get(pid) };
}

// Room with players, present spawned and held by `holderName` with a chosen stack of layers.
function setup({ names = ["Ada", "Bo", "Cy"], layers, holder = "Ada", ...opts } = {}) {
  const room = makeRoom(opts);
  const ps = {};
  for (const n of names) ps[n] = join(room, n, GEO[n === "Bo" ? "tokyo" : n === "Cy" ? "berlin" : "lagos"]);
  if (!room.present) room.spawn();
  if (layers) {
    room.present.layers = layers;
    room.present.total = layers.length;
    room.present.peeled = 0;
  }
  if (holder) room.give(ps[holder].pid, null, "catch");
  tick(PEEL_MS); // first rip becomes available
  return { room, ps };
}

const holderName = (room) => room.players.get(room.present.holderId)?.name;

// ---------------------------------------------------------------- layers and present types

test("present types: layer counts, prize last, explosive limits", () => {
  for (const type of Object.values(PRESENT_TYPES)) {
    for (let i = 0; i < 400; i++) {
      const layers = generateLayers(type);
      assert.ok(layers.length >= type.layers[0] && layers.length <= type.layers[1], `${type.id} length`);
      assert.equal(layers.at(-1), "prize");
      assert.equal(layers.slice(0, -1).includes("prize"), false);
      const booms = layers.filter((l) => l === "explosive").length;
      assert.ok(booms <= type.maxExplosive, `${type.id} explosives`);
      assert.notEqual(layers[0], "explosive");
      assert.notEqual(layers[1], "explosive");
    }
  }
});

test("present types: odds match the design (normal mostly plain, cursed nastier)", () => {
  const share = (typeId, effect) => {
    let hit = 0;
    let all = 0;
    for (let i = 0; i < 3000; i++) {
      const ls = generateLayers(PRESENT_TYPES[typeId]).slice(0, -1);
      all += ls.length;
      hit += ls.filter((l) => l === effect).length;
    }
    return hit / all;
  };
  assert.ok(share("normal", "normal") > 0.5);
  assert.ok(share("mystery", "normal") < 0.35);
  assert.ok(share("cursed", "explosive") > share("normal", "explosive"));
  assert.ok(share("golden", "golden") > share("normal", "golden"));
});

test("hosted drop uses the host's present type for each prize", () => {
  const room = makeRoom({ prizes: [{ type: "code", label: "Big one", code: "G", presentType: "golden" }] });
  join(room, "Ada");
  assert.equal(room.present.type, "golden");
  const [min, max] = PRESENT_TYPES.golden.layers;
  assert.ok(room.present.total >= min && room.present.total <= max);
  const snap = room.snapshot();
  assert.equal(snap.present.type.id, "golden");
  assert.equal(JSON.stringify(snap).includes('"layers"'), false, "layer stack never sent to players");
});

// ---------------------------------------------------------------- each layer effect

test("normal layer: progress, nothing else", () => {
  const { room, ps } = setup({ layers: ["normal", "normal", "prize"] });
  const before = room.present.deadline;
  assert.deepEqual(room.peel(ps.Ada.pid), { ok: true, effect: "normal", blocked: false, moved: false });
  assert.equal(room.present.peeled, 1);
  assert.equal(room.present.deadline, before);
});

test("sticky layer: -2s, never below 1s left", () => {
  const { room, ps } = setup({ layers: ["sticky", "sticky", "sticky", "sticky", "prize"] });
  const before = room.present.deadline;
  room.peel(ps.Ada.pid);
  assert.equal(room.present.deadline, before - STICKY_MS);
  for (let i = 0; i < 3; i++) {
    tick(PEEL_MS);
    room.peel(ps.Ada.pid);
  }
  assert.ok(room.present.deadline - Date.now() >= 1000 || room.present.holderId !== ps.Ada.pid);
});

test("golden layer: +3s, capped at 10s left", () => {
  const { room, ps } = setup({ layers: ["golden", "golden", "golden", "prize"] });
  const before = room.present.deadline;
  room.peel(ps.Ada.pid);
  assert.equal(room.present.deadline, before + GOLDEN_MS);
  tick(PEEL_MS);
  room.peel(ps.Ada.pid);
  assert.ok(room.present.deadline - Date.now() <= MAX_LEFT_MS);
});

test("heavy layer: next rip takes twice as long", () => {
  const { room, ps } = setup({ layers: ["heavy", "normal", "prize"] });
  room.peel(ps.Ada.pid);
  tick(PEEL_MS);
  assert.equal(room.peel(ps.Ada.pid).error, "slow_down");
  tick(HEAVY_PEEL_MS - PEEL_MS);
  assert.equal(room.peel(ps.Ada.pid).effect, "normal");
});

test("slippery layer: present jumps to someone else, no penalty", () => {
  const { room, ps } = setup({ layers: ["slippery", "normal", "prize"] });
  const r = room.peel(ps.Ada.pid);
  assert.equal(r.moved, true);
  assert.notEqual(room.present.holderId, ps.Ada.pid);
  assert.equal(ps.Ada.p.out, false);
  assert.equal(room.present.peeled, 1, "progress is kept");
});

test("explosive layer: you're out and the present moves on", () => {
  const { room, ps } = setup({ layers: ["normal", "normal", "explosive", "normal", "prize"] });
  room.peel(ps.Ada.pid);
  tick(PEEL_MS);
  room.peel(ps.Ada.pid);
  tick(PEEL_MS);
  const r = room.peel(ps.Ada.pid);
  assert.equal(r.effect, "explosive");
  assert.equal(ps.Ada.p.out, true);
  assert.notEqual(room.present.holderId, ps.Ada.pid);
  assert.ok(ps.Bo.s.msgs.some((m) => m.t === "dropped" && m.why === "boom"));
});

test("every rip tells everyone what the layer was", () => {
  const { room, ps } = setup({ layers: ["sticky", "normal", "prize"] });
  room.peel(ps.Ada.pid);
  const ev = ps.Cy.s.msgs.find((m) => m.t === "layer");
  assert.equal(ev.effect, "sticky");
  assert.equal(ev.name, "Ada");
});

// ---------------------------------------------------------------- winning

test("last layer wins, exactly once, even with a double tap from two tabs", () => {
  const { room, ps } = setup({ layers: ["normal", "prize"] });
  room.peel(ps.Ada.pid);
  tick(PEEL_MS);
  const a = room.peel(ps.Ada.pid); // tab 1
  const b = room.peel(ps.Ada.pid); // tab 2, same instant
  assert.equal(a.effect, "prize");
  assert.equal(b.error, "not_holding");
  assert.equal(room.drop.winners.length, 1);
  assert.equal(room.drop.prizes.filter((x) => x.claimedBy).length, 1);
  assert.equal(ps.Ada.s.msgs.filter((m) => m.t === "prize").length, 1);
  assert.equal(ps.Bo.s.msgs.filter((m) => m.t === "prize").length, 0, "prize only goes to the winner");
});

test("nobody else can rip or pass while someone holds it", () => {
  const { room, ps } = setup({ layers: ["normal", "prize"] });
  assert.equal(room.peel(ps.Bo.pid).error, "not_holding");
  assert.equal(room.pass(ps.Bo.pid, ps.Cy.pid).error, "not_holding");
});

test("elves never take the last layer of a real prize", () => {
  const room = makeRoom({ elves: true });
  join(room, "Ada");
  const elf = [...room.players.values()].find((p) => p.elf);
  room.present.layers = ["prize"];
  room.present.total = 1;
  room.give(elf.pid, null, "catch");
  tick(PEEL_MS);
  assert.equal(room.peel(elf.pid).error, "elf_skip");
  assert.equal(room.drop.winners.length, 0);
});

test("the winner's prize matches the present's prize, then the next present spawns", () => {
  const { room, ps } = setup({ layers: ["prize"] });
  room.peel(ps.Ada.pid);
  const claim = ps.Ada.s.msgs.find((m) => m.t === "prize").claim;
  assert.equal(claim.prize.code, "CODE-1");
  tick(6100);
  assert.equal(room.present.n, 2);
  assert.equal(room.present.done, undefined);
});

// ---------------------------------------------------------------- timers and invalid actions

test("timer runs out: dropped and out until the next present", () => {
  const { room, ps } = setup({ layers: ["normal", "normal", "prize"] });
  tick(HOLD_MS);
  assert.equal(ps.Ada.p.out, true);
  assert.notEqual(room.present.holderId, ps.Ada.pid);
  assert.equal(room.peel(ps.Ada.pid).error, "not_holding");
});

test("invalid actions are rejected", () => {
  const { room, ps } = setup({ layers: ["normal", "normal", "prize"] });
  assert.equal(room.pass(ps.Ada.pid, "p-nobody").error, "cant_pass_to_them");
  assert.equal(room.pass(ps.Ada.pid, ps.Ada.pid).error, "cant_pass_to_them");
  room.peel(ps.Ada.pid);
  assert.equal(room.peel(ps.Ada.pid).error, "slow_down", "rip spam");
  assert.equal(room.usePower(ps.Ada.pid, "nuke").error, "bad_power");
  assert.equal(room.usePower(ps.Ada.pid, "shield").error, "no_power");
  assert.ok(room.pass(ps.Ada.pid, ps.Bo.pid).ok);
  assert.equal(room.pass(ps.Bo.pid, ps.Ada.pid).error, "cant_pass_to_them", "no passing straight back");
});

// ---------------------------------------------------------------- powers

test("shield blocks the next bad layer once", () => {
  const { room, ps } = setup({ layers: ["explosive", "sticky", "prize"] });
  ps.Ada.p.powers.shield = 1;
  assert.ok(room.usePower(ps.Ada.pid, "shield").ok);
  assert.equal(room.usePower(ps.Ada.pid, "shield").error, "no_power");
  const r = room.peel(ps.Ada.pid);
  assert.equal(r.blocked, true);
  assert.equal(room.present.holderId, ps.Ada.pid);
  assert.equal(ps.Ada.p.out, false);
  tick(PEEL_MS);
  const before = room.present.deadline;
  room.peel(ps.Ada.pid);
  assert.equal(room.present.deadline, before - STICKY_MS, "shield is used up");
});

test("shield can't be stacked", () => {
  const { room, ps } = setup({ layers: ["normal", "prize"] });
  ps.Ada.p.powers.shield = 2;
  room.usePower(ps.Ada.pid, "shield");
  assert.equal(room.usePower(ps.Ada.pid, "shield").error, "already_shielded");
  assert.equal(ps.Ada.p.powers.shield, 1);
});

test("time freeze: +3s once per hold, only while holding", () => {
  const { room, ps } = setup({ layers: ["normal", "prize"] });
  ps.Ada.p.powers.freeze = 2;
  ps.Bo.p.powers.freeze = 1;
  assert.equal(room.usePower(ps.Bo.pid, "freeze").error, "not_holding");
  const before = room.present.deadline;
  assert.ok(room.usePower(ps.Ada.pid, "freeze").ok);
  assert.equal(room.present.deadline, before + FREEZE_MS);
  assert.equal(room.usePower(ps.Ada.pid, "freeze").error, "already_frozen");
  assert.equal(ps.Ada.p.powers.freeze, 1);
  tick(HOLD_MS - PEEL_MS + 100);
  assert.equal(room.present.holderId, ps.Ada.pid, "still holding thanks to the freeze");
});

test("speed rip: two layers in one go", () => {
  const { room, ps } = setup({ layers: ["normal", "normal", "normal", "prize"] });
  ps.Ada.p.powers.speed = 1;
  assert.ok(room.usePower(ps.Ada.pid, "speed").ok);
  assert.equal(room.present.peeled, 2);
  assert.equal(ps.Ada.p.powers.speed, 0);
});

test("speed rip stops if the first layer moves the present", () => {
  const { room, ps } = setup({ layers: ["slippery", "normal", "normal", "prize"] });
  ps.Ada.p.powers.speed = 1;
  room.usePower(ps.Ada.pid, "speed");
  assert.equal(room.present.peeled, 1);
  assert.notEqual(room.present.holderId, ps.Ada.pid);
});

test("speed rip can win, and only once", () => {
  const { room, ps } = setup({ layers: ["normal", "prize"] });
  ps.Ada.p.powers.speed = 1;
  room.usePower(ps.Ada.pid, "speed");
  assert.equal(room.drop.winners.length, 1);
  assert.equal(room.drop.winners[0].name, "Ada");
});

test("speed rip isn't used up when a rip isn't ready", () => {
  const { room, ps } = setup({ layers: ["normal", "normal", "normal", "prize"] });
  ps.Ada.p.powers.speed = 1;
  room.peel(ps.Ada.pid);
  assert.equal(room.usePower(ps.Ada.pid, "speed").error, "slow_down");
  assert.equal(ps.Ada.p.powers.speed, 1);
});

test("second chance: saves you from a drop once, automatically", () => {
  const { room, ps } = setup({ layers: ["normal", "normal", "prize"] });
  ps.Ada.p.powers.second = 1;
  assert.equal(room.usePower(ps.Ada.pid, "second").error, "passive");
  tick(HOLD_MS);
  assert.equal(ps.Ada.p.out, false);
  assert.equal(ps.Ada.p.powers.second, 0);
  assert.notEqual(room.present.holderId, ps.Ada.pid, "you still lose the present");
});

test("second chance also survives an explosion", () => {
  const { room, ps } = setup({ layers: ["normal", "normal", "explosive", "prize"] });
  ps.Ada.p.powers.second = 1;
  room.peel(ps.Ada.pid);
  tick(PEEL_MS);
  room.peel(ps.Ada.pid);
  tick(PEEL_MS);
  room.peel(ps.Ada.pid);
  assert.equal(ps.Ada.p.out, false);
});

test("powers are earned by 3 clean passes, max 2 held", () => {
  const { room, ps } = setup({ names: ["Ada", "Bo", "Cy"], layers: Array(30).fill("normal").concat("prize") });
  const order = ["Ada", "Bo", "Cy"];
  let i = 0;
  for (let k = 0; k < 18; k++) {
    const from = order[i % 3];
    const to = order[(i + 1) % 3];
    assert.ok(room.pass(ps[from].pid, ps[to].pid).ok, `pass ${k}`);
    i++;
  }
  const held = (p) => Object.values(p.powers).reduce((a, b) => a + b, 0);
  assert.equal(held(ps.Ada.p), 2, "capped at 2");
  assert.ok(ps.Ada.s.msgs.some((m) => m.t === "earned"));
});

test("hosts can turn powers off", () => {
  const { room, ps } = setup({ powers: false, layers: Array(30).fill("normal").concat("prize") });
  ps.Ada.p.powers.shield = 1;
  assert.equal(room.usePower(ps.Ada.pid, "shield").error, "powers_off");
  for (let k = 0; k < 6; k++) {
    const [from, to] = k % 2 ? ["Bo", "Ada"] : ["Ada", "Bo"];
    room.present.prevHolderId = null;
    room.pass(ps[from].pid, ps[to].pid);
  }
  assert.equal(ps.Bo.p.powers.shield + ps.Bo.p.powers.speed + ps.Bo.p.powers.freeze + ps.Bo.p.powers.second, 0);
});

// ---------------------------------------------------------------- Around the World

test("continents from country codes", () => {
  assert.equal(continentOf("NG"), "AF");
  assert.equal(continentOf("JP"), "AS");
  assert.equal(continentOf("BR"), "SA");
  assert.equal(continentOf("AU"), "OC");
  assert.equal(continentOf("ZZ"), null);
});

test("world meter: new continent, country, city; bots a third; hidden nothing", () => {
  const w = newWorld();
  assert.equal(scoreHandoff(w, GEO.lagos, GEO.tokyo), 34);
  assert.equal(scoreHandoff(w, GEO.tokyo, GEO.tokyo), 0);
  assert.equal(scoreHandoff(w, GEO.lagos, GEO.tokyo), 1, "international hop to a known place");
  assert.equal(scoreHandoff(w, GEO.tokyo, { ...GEO.berlin, elf: true }).toFixed(2), (34 / 3).toFixed(2));
  assert.equal(scoreHandoff(w, GEO.tokyo, { city: "Somewhere on Earth", cc: "", hidden: true }), 0);
});

test("world meter still fills when everyone is in the same country", () => {
  const w = newWorld();
  let total = scoreHandoff(w, GEO.lagos, GEO.lagos);
  total += scoreHandoff(w, GEO.lagos, GEO.abuja);
  total += scoreHandoff(w, GEO.abuja, GEO.kano);
  assert.ok(total > 0);
  assert.ok(w.points < TOUR_POINTS, "but slower");
});

test("world tour: completes, rewards everyone online, boosts hold time, next demo present is golden", () => {
  const room = makeRoom({ kind: "demo" });
  room.drop.prizes = [];
  const a = join(room, "Ada", GEO.lagos);
  const b = join(room, "Bo", GEO.tokyo);
  room.world.points = 95;
  if (room.present.holderId !== a.pid) room.give(a.pid, null, "catch");
  tick(PEEL_MS);
  room.world.cities = [];
  room.pass(a.pid, b.pid);
  assert.equal(room.world.tours, 1);
  assert.equal(room.world.points, 0, "meter resets for the next tour");
  assert.equal(room.nextType, "golden");
  assert.ok(room.holdMs() > HOLD_MS, "boost active");
  assert.ok(b.s.msgs.some((m) => m.t === "tour"));
  assert.ok(b.s.msgs.some((m) => m.t === "earned" && m.why === "World Tour"));
  tick(30_000);
  assert.equal(room.holdMs(), HOLD_MS, "boost ends");
});

// ---------------------------------------------------------------- connections

test("holder disconnects: present bounces on, no penalty", () => {
  const { room, ps } = setup({ layers: ["normal", "normal", "prize"] });
  room.leave(ps.Ada.s, ps.Ada.pid);
  assert.notEqual(room.present.holderId, ps.Ada.pid);
  assert.equal(ps.Ada.p.out, false);
});

test("reconnect within the grace period keeps the same player, streak and powers", () => {
  const { room, ps } = setup({ layers: ["normal", "normal", "prize"] });
  ps.Ada.p.powers.shield = 1;
  ps.Ada.p.best = 4;
  room.leave(ps.Ada.s, ps.Ada.pid);
  tick(3000);
  const s2 = sock();
  room.join(s2, { pid: ps.Ada.pid, name: "Ada", geo: GEO.lagos });
  tick(10_000);
  const p = room.players.get(ps.Ada.pid);
  assert.ok(p, "still in the room");
  assert.equal(p.powers.shield, 1);
  assert.equal(p.best, 4);
});

test("reconnect after the grace period still gets powers back", () => {
  const { room, ps } = setup({ layers: ["normal", "normal", "prize"] });
  ps.Ada.p.powers.freeze = 1;
  room.leave(ps.Ada.s, ps.Ada.pid);
  tick(9000);
  assert.equal(room.players.has(ps.Ada.pid), false);
  room.join(sock(), { pid: ps.Ada.pid, name: "Ada", geo: GEO.lagos });
  assert.equal(room.players.get(ps.Ada.pid).powers.freeze, 1);
});

test("two tabs of the same player share one player", () => {
  const room = makeRoom();
  const a = join(room, "Ada");
  const s2 = sock();
  room.join(s2, { pid: a.pid, name: "Ada", geo: GEO.lagos });
  assert.equal([...room.players.values()].filter((p) => !p.elf).length, 1);
  room.leave(a.s, a.pid);
  tick(10_000);
  assert.ok(room.players.has(a.pid), "the other tab keeps you in");
});

test("several drops run at once without touching each other", () => {
  const r1 = makeRoom();
  const r2 = makeRoom();
  const a = join(r1, "Ada");
  const b = join(r2, "Bo");
  assert.equal(r1.present.holderId, a.pid);
  assert.equal(r2.present.holderId, b.pid);
  r1.present.layers = ["prize"];
  r1.present.total = 1;
  tick(PEEL_MS);
  r1.peel(a.pid);
  assert.equal(r1.drop.winners.length, 1);
  assert.equal(r2.drop.winners.length, 0);
  assert.equal(r2.present.holderId, b.pid);
});

// ---------------------------------------------------------------- restart recovery

test("after a restart the present comes back with its layers, meter and powers", () => {
  const { room, ps } = setup({ layers: ["sticky", "normal", "golden", "normal", "prize"] });
  room.peel(ps.Ada.pid);
  tick(PEEL_MS);
  room.peel(ps.Ada.pid);
  ps.Bo.p.powers.speed = 1;
  room.world.points = 42;
  const saved = JSON.parse(JSON.stringify(room.roundState()));

  const fresh = new Room({ ...room.drop });
  assert.ok(fresh.restore(saved));
  assert.equal(fresh.present.peeled, 2);
  assert.deepEqual(fresh.present.layers, ["sticky", "normal", "golden", "normal", "prize"]);
  assert.equal(fresh.present.holderId, null);
  assert.equal(fresh.world.points, 42);
  const bo = sock();
  fresh.join(bo, { pid: ps.Bo.pid, name: "Bo", geo: GEO.tokyo });
  assert.equal(fresh.present.holderId, ps.Bo.pid, "first person back catches it");
  assert.equal(fresh.players.get(ps.Bo.pid).powers.speed, 1);
});

test("restart recovery skips a present whose prize was already won", () => {
  const { room } = setup({ layers: ["normal", "prize"] });
  const saved = JSON.parse(JSON.stringify(room.roundState()));
  room.drop.prizes[0].claimedBy = "p-x";
  const fresh = new Room({ ...room.drop });
  fresh.restore(saved);
  assert.equal(fresh.present, null);
});

test("old saved rounds are ignored", () => {
  const { room } = setup({ layers: ["normal", "prize"] });
  const saved = JSON.parse(JSON.stringify(room.roundState()));
  saved.savedAt -= 60 * 60 * 1000;
  const fresh = new Room({ ...room.drop });
  assert.equal(fresh.restore(saved), false);
  assert.equal(fresh.present, null);
});
