// One live drop: who is online, where the present is, and who wins what.
// All of this lives in the memory of the single Netlify Server instance, which is
// what lets every player see the same present at the same moment. Every rule here is
// decided on the server: the client only asks ("rip", "pass", "use power").
import { randomUUID, randomBytes } from "node:crypto";
import { CITIES, themeOf } from "./cities.mjs";
import { setJSON } from "./store.mjs";
import { EFFECTS, STICKY_MS, GOLDEN_MS, MAX_LEFT_MS, HEAVY_PEEL_MS, generateLayers } from "./layers.mjs";
import { presentType, publicType, randomDemoType } from "./presents.mjs";
import { newWorld, scoreHandoff, tourComplete, startNextTour, publicWorld, BOOST_HOLD_MS } from "./world.mjs";
import { POWERS, FREEZE_MS, EARN_EVERY, emptyPowers, grantRandom } from "./powers.mjs";

export const HOLD_MS = 8000; // time you get before you drop it
export const PEEL_MS = 1300; // one rip takes this long
const NEXT_MS = 6000; // pause between presents
const GRACE_MS = 8000; // keep a player who lost connection this long
const ELF_COUNT = 12;
const ROUND_SAVE_MS = 2000;
const ROUND_MAX_AGE_MS = 15 * 60 * 1000;

const DEMO_PRIZES = {
  normal: [
    { label: "Certificate of Unwrapping", message: "Officially certified: you ripped the last layer in {city}." },
    { label: "Elf-approved high five", message: "Every elf on the map just high-fived you. It's loud up here." },
    { label: "Lucky Sock", message: "One lucky sock. Nobody knows where the other one went." },
    { label: "Snow Globe of {city}", message: "A tiny snow globe of {city}. Shake it gently." },
    { label: "Bragging Rights", message: "Full bragging rights, valid until the next present opens." },
  ],
  mystery: [{ label: "Mystery Badge ❓", message: "Nobody knows what this badge does. That's the point." }],
  cursed: [{ label: "Cursed Crown 💀", message: "You survived a cursed present in {city}. The crown is yours. It hums sometimes." }],
  golden: [{ label: "Golden Ribbon 🌟", message: "A golden present, {hops} catches, and you got the last layer. Legendary." }],
};

const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

export class Room {
  constructor(drop) {
    this.drop = drop; // { id, title, host, kind: "demo"|"host", elves, theme, powers, status, prizes, winners, adminKey }
    this.players = new Map();
    this.watchers = new Set(); // sockets watching the map before they pick a name
    this.memory = new Map(); // pid -> powers etc. of players who left, so a reconnect keeps them
    this.present = null;
    this.world = newWorld();
    this.nextType = null;
    this.feed = [];
    this.trail = drop.trail ?? [];
    this.timers = new Set();
    this.deadlineTimer = null;
    this.paused = true;
    this.broadcastQueued = false;
    this.roundTimer = null;
    if (drop.elves) this.addElves();
  }

  get powersOn() {
    return this.drop.powers !== false;
  }

  holdMs() {
    return HOLD_MS + (this.world.boostUntil > Date.now() ? BOOST_HOLD_MS : 0);
  }

  // ---------- players ----------

  addElves() {
    const theme = themeOf(this.drop.theme);
    const cities = [...CITIES].sort(() => Math.random() - 0.5);
    const names = [...theme.names].sort(() => Math.random() - 0.5);
    for (let i = 0; i < ELF_COUNT; i++) {
      const c = cities[i % cities.length];
      const pid = `elf-${i}`;
      this.players.set(pid, {
        pid,
        name: `${theme.label === "Party bot" ? "" : `${theme.label} `}${names[i % names.length]}`,
        city: c.city,
        cc: c.cc,
        lat: c.lat + (Math.random() - 0.5) * 0.6,
        lon: c.lon + (Math.random() - 0.5) * 0.6,
        elf: true,
        sockets: new Set(),
        out: false,
        streak: 0,
        best: 0,
        powers: emptyPowers(),
        shield: false,
      });
    }
  }

  humansOnline() {
    let n = 0;
    for (const p of this.players.values()) if (!p.elf && p.sockets.size) n++;
    return n;
  }

  presence() {
    return this.humansOnline() + this.watchers.size;
  }

  watch(socket) {
    this.watchers.add(socket);
    this.resumeIfNeeded();
    this.queueBroadcast();
  }

  unwatch(socket) {
    if (!this.watchers.delete(socket)) return;
    if (!this.presence()) this.pause();
    this.queueBroadcast();
  }

  join(socket, { pid, name, geo, hidden }) {
    this.watchers.delete(socket);
    let p = this.players.get(pid);
    if (p && !p.elf) {
      if (name) p.name = name;
      if (!!hidden !== !!p.hidden) this.applyGeo(p, hidden);
      if (p.leaveTimer) clearTimeout(p.leaveTimer);
      p.leaveTimer = null;
    } else {
      p = { pid, name, realGeo: geo, elf: false, sockets: new Set(), out: false, streak: 0, best: 0, powers: emptyPowers(), shield: false };
      const saved = this.memory.get(pid);
      if (saved) {
        p.powers = { ...emptyPowers(), ...saved.powers };
        p.shield = !!saved.shield;
        p.best = saved.best ?? 0;
        p.out = saved.out && saved.n === this.present?.n;
        this.memory.delete(pid);
      }
      this.applyGeo(p, hidden);
      this.players.set(pid, p);
      this.log(`${p.name} joined from ${p.city}`, "join");
    }
    p.sockets.add(socket);
    this.resumeIfNeeded();
    if (this.present && !this.present.holderId && !this.present.done && this.drop.status === "live" && !p.out) this.give(p.pid, null, "catch");
    this.queueBroadcast();
    return p;
  }

  // "Hide my city": show the player as Somewhere on Earth at a random spot.
  applyGeo(p, hidden) {
    p.hidden = !!hidden;
    const g = hidden ? { city: "Somewhere on Earth", cc: "", lat: randInt(-40, 60) + Math.random(), lon: randInt(-170, 170) + Math.random() } : p.realGeo;
    Object.assign(p, { city: g.city, cc: g.cc, lat: g.lat, lon: g.lon });
  }

  setHidden(pid, hidden) {
    const p = this.players.get(pid);
    if (!p || p.elf || p.hidden === !!hidden) return;
    this.applyGeo(p, hidden);
    this.queueBroadcast();
  }

  leave(socket, pid) {
    const p = this.players.get(pid);
    if (!p) return;
    p.sockets.delete(socket);
    if (p.sockets.size) return;
    // Losing connection isn't dropping it: the present bounces on with no penalty.
    if (this.present?.holderId === pid && !this.present.done) this.handOff(pid, "left");
    p.leaveTimer = setTimeout(() => {
      if (p.sockets.size) return;
      this.memory.set(pid, { powers: p.powers, shield: p.shield, best: p.best, out: p.out, n: this.present?.n });
      if (this.memory.size > 500) this.memory.delete(this.memory.keys().next().value);
      this.players.delete(pid);
      if (this.present?.holderId === pid) this.handOff(pid, "left");
      if (!this.presence()) this.pause();
      this.queueBroadcast();
      this.markDirty();
    }, GRACE_MS);
    this.queueBroadcast();
  }

  eligible(exclude = []) {
    const someone = this.presence() > 0;
    const list = [];
    for (const p of this.players.values()) {
      if (exclude.includes(p.pid) || p.out) continue;
      if (p.elf ? this.drop.elves && someone : p.sockets.size > 0) list.push(p);
    }
    return list;
  }

  // ---------- the present ----------

  prizesLeft() {
    if (this.drop.kind === "demo") return null;
    return this.drop.prizes.filter((x) => !x.claimedBy).length;
  }

  spawn() {
    if (this.drop.status !== "live") return;
    if (this.prizesLeft() === 0) return this.end();
    for (const p of this.players.values()) p.out = false;
    const n = (this.present?.n ?? this.drop.round ?? 0) + 1;
    this.drop.round = n;

    let typeId;
    let prizeI = null;
    if (this.drop.kind === "demo") {
      typeId = this.nextType ?? randomDemoType();
      this.nextType = null;
    } else {
      prizeI = this.drop.prizes.findIndex((x) => !x.claimedBy);
      typeId = this.drop.prizes[prizeI]?.presentType ?? "normal";
    }
    const type = presentType(typeId);
    const layers = generateLayers(type);
    this.present = { n, type: type.id, layers, total: layers.length, peeled: 0, revealed: [], prizeI, holderId: null, prevHolderId: null, deadline: 0, lastPeelAt: 0, peelMs: PEEL_MS, hops: 0, path: [] };
    this.log(`${type.emoji} ${type.id === "normal" ? "Present" : `A ${type.label}`} #${n} just dropped`, type.id === "normal" ? "spawn" : `spawn ${type.id}`);
    this.broadcast({ t: "spawn", n, type: publicType(type.id) });
    const pool = this.eligible();
    const humans = pool.filter((p) => !p.elf);
    const first = humans.length ? pick(humans) : pool.length ? pick(pool) : null;
    if (first) this.give(first.pid, null, "catch");
    this.queueBroadcast();
    this.markDirty();
  }

  give(pid, fromPid, kind) {
    const pr = this.present;
    const p = this.players.get(pid);
    if (!pr || !p || pr.done) return;
    const from = fromPid ? this.players.get(fromPid) : null;
    pr.prevHolderId = fromPid;
    pr.holderId = pid;
    pr.lastPeelAt = Date.now() - PEEL_MS + 500; // a short beat before the first rip
    pr.peelMs = PEEL_MS;
    pr.frozeThisHold = false;
    pr.hops++;
    pr.path.push({ name: p.name, city: p.city, cc: p.cc, lat: p.lat, lon: p.lon, elf: p.elf, kind });
    if (pr.path.length > 60) pr.path.shift();
    if (from) {
      scoreHandoff(this.world, from, p);
      if (tourComplete(this.world)) this.worldTour();
    }
    pr.deadline = Date.now() + this.holdMs();
    this.armDeadline();
    if (p.elf) this.scheduleElf(p);
    this.queueBroadcast();
    this.markDirty();
  }

  armDeadline() {
    clearTimeout(this.deadlineTimer);
    const pr = this.present;
    if (!pr?.holderId || this.paused || pr.done) return;
    const n = pr.n;
    const holder = pr.holderId;
    const hops = pr.hops;
    this.deadlineTimer = setTimeout(() => {
      const now = this.present;
      if (now?.n === n && now.hops === hops && now.holderId === holder && !now.done) {
        if (Date.now() < now.deadline) return this.armDeadline(); // deadline moved (golden, freeze)
        this.dropIt(holder);
      }
    }, Math.max(0, pr.deadline - Date.now()) + 50);
  }

  // A player (or elf) asks to rip a layer. `internal` is a Speed Rip's second rip.
  peel(pid, { internal = false } = {}) {
    const pr = this.present;
    if (!pr || pr.done || pr.holderId !== pid || this.paused) return { error: "not_holding" };
    const now = Date.now();
    if (now >= pr.deadline) return { error: "too_late" };
    if (!internal && now - pr.lastPeelAt < pr.peelMs - 80) return { error: "slow_down" };
    const p = this.players.get(pid);
    // Elves never take a real prize from a person.
    if (p.elf && this.drop.kind !== "demo" && pr.total - pr.peeled === 1) return { error: "elf_skip" };
    pr.lastPeelAt = now;
    pr.peelMs = PEEL_MS;
    const effect = pr.layers[pr.peeled];
    pr.peeled++;
    if (effect === "prize" || pr.peeled >= pr.total) {
      this.win(p);
      return { ok: true, effect: "prize" };
    }
    return this.applyEffect(p, effect);
  }

  applyEffect(p, effect) {
    const pr = this.present;
    const now = Date.now();
    const meta = EFFECTS[effect] ?? EFFECTS.normal;
    let blocked = false;
    if (meta.negative && p.shield) {
      p.shield = false;
      blocked = true;
    }
    pr.revealed.push(effect);
    if (pr.revealed.length > 20) pr.revealed.shift();
    let moved = false;
    if (!blocked) {
      if (effect === "sticky") pr.deadline = Math.max(now + 1000, pr.deadline - STICKY_MS);
      if (effect === "golden") pr.deadline = Math.min(now + MAX_LEFT_MS, pr.deadline + GOLDEN_MS);
      if (effect === "heavy") pr.peelMs = HEAVY_PEEL_MS;
      if (effect === "sticky" || effect === "golden") this.armDeadline();
    }
    this.broadcast({ t: "layer", n: pr.n, pid: p.pid, name: p.name, effect, blocked, peeled: pr.peeled });
    if (blocked) this.log(`🛡️ ${p.name}'s shield blocked a ${meta.label.replace("!", "").toLowerCase()} layer`, "power");
    else if (effect !== "normal") this.log(`${meta.emoji} ${p.name} ripped a ${meta.label.replace("!", "").toLowerCase()} layer`, `fx ${effect}`);
    if (!blocked && effect === "slippery") moved = this.slip(p);
    if (!blocked && effect === "explosive") {
      this.knockOut(p, "boom");
      moved = true;
    }
    this.queueBroadcast();
    this.markDirty();
    return { ok: true, effect, blocked, moved };
  }

  slip(p) {
    const pr = this.present;
    let options = this.eligible([p.pid, pr.prevHolderId]);
    if (!options.length) options = this.eligible([p.pid]);
    if (!options.length) return false;
    const target = pick(options);
    this.log(`🧈 It slipped out of ${p.name}'s hands and flew to ${target.name}`, "fx slippery");
    this.give(target.pid, p.pid, "slip");
    return true;
  }

  pass(pid, toPid) {
    const pr = this.present;
    if (!pr || pr.done || pr.holderId !== pid || this.paused) return { error: "not_holding" };
    if (Date.now() >= pr.deadline) return { error: "too_late" };
    const from = this.players.get(pid);
    let options = this.eligible([pid, pr.prevHolderId]);
    if (!options.length) options = this.eligible([pid]);
    if (!options.length) return { error: "nobody_to_pass_to" };
    let target = toPid && toPid !== "random" ? options.find((o) => o.pid === toPid) : null;
    if (toPid && toPid !== "random" && !target) return { error: "cant_pass_to_them" };
    if (!target) target = pick(options);
    from.streak++;
    from.best = Math.max(from.best, from.streak);
    this.log(`${from.name} yeeted it to ${target.name} in ${target.city}`, "pass");
    if (this.powersOn && !from.elf && from.streak % EARN_EVERY === 0) this.reward(from, `${EARN_EVERY} clean passes`);
    this.give(target.pid, pid, "catch");
    return { ok: true };
  }

  reward(p, why) {
    const id = grantRandom(p);
    if (!id) return null;
    const pw = POWERS[id];
    this.log(`${pw.emoji} ${p.name} earned ${pw.label} (${why})`, "power");
    for (const s of p.sockets) send(s, { t: "earned", id, why });
    return id;
  }

  dropIt(pid) {
    const p = this.players.get(pid);
    if (!p) return;
    this.knockOut(p, "timer");
  }

  // Timer ran out or the present exploded. Second Chance saves you from being knocked out once.
  knockOut(p, why) {
    let saved = false;
    if (p.powers?.second > 0) {
      p.powers.second--;
      saved = true;
    } else {
      p.out = true;
    }
    p.streak = 0;
    const where = p.city;
    if (why === "boom") this.log(`💥 It blew up on ${p.name} in ${where}!${saved ? " 💖 Second Chance kept them in." : ""}`, "drop");
    else this.log(`😭 ${p.name} dropped it in ${where}${saved ? ". 💖 Second Chance kept them in." : ""}`, "drop");
    if (this.present) {
      const last = this.present.path.at(-1);
      if (last) last.kind = "drop";
    }
    this.broadcast({ t: "dropped", pid: p.pid, name: p.name, why, saved });
    this.handOff(p.pid, "drop");
  }

  // Move the present on to someone random (after a drop, or when the holder leaves).
  handOff(pid, why) {
    const pr = this.present;
    if (!pr || pr.done) return;
    let options = this.eligible([pid]);
    if (!options.length) {
      for (const p of this.players.values()) if (p.pid !== pid) p.out = false;
      options = this.eligible([pid]);
    }
    if (!options.length) {
      pr.holderId = null;
      clearTimeout(this.deadlineTimer);
      this.queueBroadcast();
      this.markDirty();
      return;
    }
    const humans = options.filter((o) => !o.elf);
    const target = humans.length && Math.random() < 0.6 ? pick(humans) : pick(options);
    if (why === "left") {
      const p = this.players.get(pid);
      this.log(`📶 ${p?.name ?? "Someone"} lost connection. The present bounced to ${target.name}`, "pass");
    }
    this.give(target.pid, why === "drop" ? pid : null, "catch");
  }

  // ---------- powers ----------

  usePower(pid, id) {
    if (!this.powersOn) return { error: "powers_off" };
    const p = this.players.get(pid);
    if (!p || p.elf) return { error: "bad_player" };
    if (!POWERS[id]) return { error: "bad_power" };
    if (!(p.powers?.[id] > 0)) return { error: "no_power" };
    const pr = this.present;
    const holding = pr && !pr.done && pr.holderId === pid && !this.paused && Date.now() < pr.deadline;

    if (id === "second") return { error: "passive" };
    if (id === "shield") {
      if (p.shield) return { error: "already_shielded" };
      p.powers.shield--;
      p.shield = true;
    } else if (id === "freeze") {
      if (!holding) return { error: "not_holding" };
      if (pr.frozeThisHold) return { error: "already_frozen" };
      p.powers.freeze--;
      pr.frozeThisHold = true;
      pr.deadline = Math.min(Date.now() + MAX_LEFT_MS + FREEZE_MS, pr.deadline + FREEZE_MS);
      this.armDeadline();
    } else if (id === "speed") {
      if (!holding) return { error: "not_holding" };
      if (Date.now() - pr.lastPeelAt < pr.peelMs - 80) return { error: "slow_down" };
      p.powers.speed--;
      this.broadcast({ t: "power", pid, name: p.name, id });
      this.log(`${POWERS[id].emoji} ${p.name} used ${POWERS[id].label}`, "power");
      const n = pr.n;
      const first = this.peel(pid);
      if (first.error) {
        p.powers.speed++;
        return first;
      }
      // Second rip only if the present is still in your hands (no slip, boom or win).
      if (this.present?.n === n && this.present.holderId === pid && !this.present.done) this.peel(pid, { internal: true });
      this.queueBroadcast();
      this.markDirty();
      return { ok: true };
    }
    this.broadcast({ t: "power", pid, name: p.name, id });
    this.log(`${POWERS[id].emoji} ${p.name} used ${POWERS[id].label}`, "power");
    this.queueBroadcast();
    this.markDirty();
    return { ok: true };
  }

  // ---------- Around the World ----------

  worldTour() {
    const now = Date.now();
    startNextTour(this.world, now);
    const tours = this.world.tours;
    this.log(`🌍 WORLD TOUR #${tours} COMPLETE! 30 seconds of +3s hold time${this.powersOn ? " and a free power for everyone online" : ""}`, "tour");
    if (this.powersOn) for (const p of this.players.values()) if (!p.elf && p.sockets.size) this.reward(p, "World Tour");
    if (this.drop.kind === "demo") this.nextType = "golden";
    if (this.present?.holderId && !this.present.done) {
      this.present.deadline = Math.min(now + MAX_LEFT_MS + BOOST_HOLD_MS, this.present.deadline + BOOST_HOLD_MS);
      this.armDeadline();
    }
    this.broadcast({ t: "tour", tours, golden: this.drop.kind === "demo" });
  }

  // ---------- winning ----------

  async win(p) {
    const pr = this.present;
    // Everything up to the first await runs in one go, so only one rip can ever win.
    clearTimeout(this.deadlineTimer);
    pr.holderId = null;
    pr.done = true;
    pr.openedBy = p.pid;
    const last = pr.path.at(-1);
    if (last) last.kind = "open";
    const fill = (s) => s.replaceAll("{city}", p.city).replaceAll("{hops}", String(pr.hops));

    let prize;
    if (this.drop.kind === "demo") {
      const d = pick(DEMO_PRIZES[pr.type] ?? DEMO_PRIZES.normal);
      prize = { type: "message", label: fill(d.label), message: fill(d.message), demo: true };
    } else {
      let next = pr.prizeI != null ? this.drop.prizes[pr.prizeI] : null;
      if (!next || next.claimedBy) next = this.drop.prizes.find((x) => !x.claimedBy);
      if (!next) return this.end();
      next.claimedBy = p.pid;
      next.claimedAt = Date.now();
      prize = { ...next };
      delete prize.claimedBy;
    }

    const win = {
      n: pr.n,
      name: p.name,
      city: p.city,
      cc: p.cc,
      elf: p.elf,
      label: prize.label,
      layers: pr.total,
      hops: pr.hops,
      presentType: pr.type,
      at: Date.now(),
    };
    this.drop.winners = [win, ...(this.drop.winners ?? [])].slice(0, 100);
    this.trail = [{ path: pr.path.map(({ lat, lon, kind }) => ({ lat, lon, kind })), n: pr.n }, ...this.trail].slice(0, 6);
    this.log(`🎉 ${p.name} called DIBS on "${prize.label}" in ${p.city}!`, "win");
    this.broadcast({ t: "win", win });
    this.present = { ...pr, holderId: null, done: true };
    this.queueBroadcast();
    this.markDirty();
    this.later(() => this.spawn(), NEXT_MS);

    if (!p.elf) {
      const token = randomBytes(18).toString("base64url");
      const claim = { token, dropId: this.drop.id, dropTitle: this.drop.title, host: this.drop.host, prize, presentType: pr.type, winner: p.name, city: p.city, layers: pr.total, hops: pr.hops, at: Date.now() };
      for (const s of p.sockets) send(s, { t: "prize", claim });
      await setJSON("claims", token, claim);
    }
    if (this.drop.kind !== "demo") await this.persist();
  }

  end() {
    this.drop.status = "ended";
    clearTimeout(this.deadlineTimer);
    this.present = null;
    this.log("🏁 That's every present in this drop. Thanks for playing!", "end");
    this.persist();
    this.queueBroadcast();
  }

  // ---------- elves ----------

  scheduleElf(elf) {
    const pr = this.present;
    const n = pr.n;
    const hops = pr.hops;
    const hold = this.holdMs();
    const still = () => this.present?.n === n && this.present.hops === hops && this.present.holderId === elf.pid && !this.present.done && !this.paused;
    const fumble = Math.random() < 0.06; // elves occasionally drop it too
    const rips = randInt(0, 4);
    let t = randInt(700, 1600);
    for (let i = 0; i < rips; i++) {
      t += PEEL_MS + randInt(20, 300);
      if (t > hold - 1200) break;
      this.later(() => still() && this.peel(elf.pid), t);
    }
    if (fumble) return;
    this.later(() => {
      if (!still()) return;
      const options = this.eligible([elf.pid, this.present.prevHolderId]);
      const humans = options.filter((o) => !o.elf);
      const target = humans.length && Math.random() < 0.55 ? pick(humans) : null;
      this.pass(elf.pid, target?.pid ?? "random");
    }, Math.min(t + randInt(300, 900), hold - 1500));
  }

  later(fn, ms) {
    const id = setTimeout(() => {
      this.timers.delete(id);
      fn();
    }, ms);
    this.timers.add(id);
  }

  // ---------- pause when nobody's here ----------

  pause() {
    if (this.paused) return;
    this.paused = true;
    clearTimeout(this.deadlineTimer);
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
  }

  resumeIfNeeded() {
    if (!this.paused || !this.presence()) return;
    if (this.drop.status !== "live") return;
    this.paused = false;
    if (!this.present || this.present.done) return this.spawn();
    const pr = this.present;
    if (!pr.holderId) {
      // A present with nobody holding it (after a restart, or everyone left): hand it out.
      const pool = this.eligible();
      if (!pool.length) return;
      const humans = pool.filter((p) => !p.elf);
      return this.give((humans.length ? pick(humans) : pick(pool)).pid, null, "catch");
    }
    const holder = this.players.get(pr.holderId);
    if (!holder || (!holder.elf && !holder.sockets.size)) return this.handOff(pr.holderId, "left");
    pr.deadline = Date.now() + this.holdMs();
    this.armDeadline();
    if (holder.elf) this.scheduleElf(holder);
  }

  setStatus(status) {
    this.drop.status = status;
    if (status === "paused") {
      this.pause();
      this.log("⏸ The host paused this drop", "host");
    } else if (status === "live") {
      this.log("▶️ The host resumed this drop", "host");
      this.resumeIfNeeded();
    } else if (status === "ended") {
      this.pause();
      this.end();
    }
    this.persist();
    this.queueBroadcast();
  }

  // ---------- messages out ----------

  log(text, k) {
    this.feed.unshift({ text, k, at: Date.now() });
    this.feed.length = Math.min(this.feed.length, 30);
  }

  snapshot() {
    const pr = this.present;
    const now = Date.now();
    const players = [];
    for (const p of this.players.values()) {
      if (!p.elf && !p.sockets.size) continue;
      if (p.elf && !this.drop.elves) continue;
      players.push({
        pid: p.pid, name: p.name, city: p.city, cc: p.cc, lat: p.lat, lon: p.lon, elf: p.elf, hidden: !!p.hidden,
        out: p.out, streak: p.streak, best: p.best, shield: !!p.shield, powers: p.elf ? null : p.powers,
      });
    }
    const prizesLeft = this.prizesLeft();
    const unclaimed = this.drop.kind === "demo" ? [] : this.drop.prizes.filter((x) => !x.claimedBy);
    return {
      t: "room",
      now,
      drop: {
        id: this.drop.id, title: this.drop.title, host: this.drop.host, kind: this.drop.kind, status: this.drop.status,
        prizesLeft, upcoming: unclaimed.slice(0, 8).map((x) => x.label), upcomingTypes: unclaimed.slice(0, 8).map((x) => x.presentType ?? "normal"),
        elves: this.drop.elves, powers: this.powersOn, theme: this.drop.theme ?? "holiday",
        bot: (({ label, plural, emoji }) => ({ label, plural, emoji }))(themeOf(this.drop.theme)),
      },
      players,
      present: pr
        ? {
            n: pr.n,
            type: publicType(pr.type),
            peeled: pr.peeled,
            revealed: pr.revealed ?? [],
            holderId: pr.holderId,
            prevHolderId: pr.prevHolderId,
            hops: pr.hops,
            done: !!pr.done,
            total: pr.done ? pr.total : null,
            frozeThisHold: !!pr.frozeThisHold,
            deadlineIn: pr.holderId ? Math.max(0, pr.deadline - now) : null,
            peelIn: pr.holderId ? Math.max(0, pr.lastPeelAt + pr.peelMs - now) : null,
            peelMs: pr.peelMs,
            path: pr.path.map(({ lat, lon, kind, name, city }) => ({ lat, lon, kind, name, city })),
          }
        : null,
      world: publicWorld(this.world, now),
      trail: this.trail,
      feed: this.feed.slice(0, 15),
      winners: (this.drop.winners ?? []).slice(0, 10),
      paused: this.paused,
      watching: this.watchers.size,
      holdMs: this.holdMs(),
      peelMs: PEEL_MS,
    };
  }

  queueBroadcast() {
    if (this.broadcastQueued) return;
    this.broadcastQueued = true;
    setTimeout(() => {
      this.broadcastQueued = false;
      this.broadcast(this.snapshot());
    }, 30);
  }

  broadcast(msg) {
    const data = JSON.stringify(msg);
    for (const p of this.players.values()) for (const s of p.sockets) if (s.readyState === 1) s.send(data);
    for (const s of this.watchers) if (s.readyState === 1) s.send(data);
  }

  // ---------- saving ----------

  async persist() {
    await this.saveRound();
    if (this.drop.kind === "demo") return;
    const { id } = this.drop;
    await setJSON("drops", id, { ...this.drop, trail: this.trail });
  }

  // The round in play (present, layers, world meter, powers) is saved a couple of
  // seconds after it changes, so a server restart can pick up where it left off.
  markDirty() {
    if (this.roundTimer) return;
    this.roundTimer = setTimeout(() => {
      this.roundTimer = null;
      this.saveRound();
    }, ROUND_SAVE_MS);
    this.roundTimer.unref?.();
  }

  roundState() {
    const memory = new Map(this.memory);
    for (const p of this.players.values()) {
      if (!p.elf) memory.set(p.pid, { powers: p.powers, shield: p.shield, best: p.best, out: p.out, n: this.present?.n });
    }
    const pr = this.present;
    return {
      v: 1,
      savedAt: Date.now(),
      round: this.drop.round ?? 0,
      present: pr && !pr.done ? { ...pr, holderId: null, prevHolderId: null, deadline: 0 } : null,
      world: this.world,
      memory: [...memory].slice(-500),
      nextType: this.nextType,
    };
  }

  async saveRound() {
    clearTimeout(this.roundTimer);
    this.roundTimer = null;
    await setJSON("rounds", this.drop.id, this.roundState());
  }

  restore(state) {
    if (!state || state.v !== 1 || Date.now() - state.savedAt > ROUND_MAX_AGE_MS) return false;
    if (state.world) this.world = { ...newWorld(), ...state.world };
    this.memory = new Map(state.memory ?? []);
    this.nextType = state.nextType ?? null;
    this.drop.round = Math.max(this.drop.round ?? 0, state.round ?? 0);
    const pr = state.present;
    if (pr && !pr.done && Array.isArray(pr.layers) && pr.peeled < pr.layers.length && this.drop.status === "live") {
      if (pr.prizeI != null && this.drop.prizes?.[pr.prizeI]?.claimedBy) return true; // that prize is gone: start fresh
      this.present = { ...pr, holderId: null, prevHolderId: null, deadline: 0, peelMs: PEEL_MS, frozeThisHold: false };
      this.log(`♻️ Back online. Present #${pr.n} is still in play with ${pr.peeled} layers ripped`, "spawn");
    }
    return true;
  }
}

export function send(socket, msg) {
  if (socket.readyState === 1) socket.send(JSON.stringify(msg));
}

export function newId() {
  return randomUUID().replaceAll("-", "").slice(0, 10);
}

export function newKey() {
  return randomBytes(24).toString("base64url");
}
