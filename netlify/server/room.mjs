// One live drop: who is online, where the present is, and who wins what.
// All of this lives in the memory of the single Netlify Server instance, which is
// what lets every player see the same present at the same moment.
import { randomUUID, randomBytes } from "node:crypto";
import { CITIES, themeOf } from "./cities.mjs";
import { setJSON } from "./store.mjs";

export const HOLD_MS = 8000; // time you get before you drop it
export const PEEL_MS = 1300; // one rip takes this long
const NEXT_MS = 6000; // pause between presents
const MIN_LAYERS = 7;
const MAX_LAYERS = 14;
const GRACE_MS = 8000; // keep a player who lost connection this long
const ELF_COUNT = 12;

const DEMO_PRIZES = [
  { label: "Golden Ribbon badge", message: "You opened a present that crossed {hops} hands. The Golden Ribbon is yours." },
  { label: "Certificate of Unwrapping", message: "Officially certified: you ripped the last layer in {city}." },
  { label: "Elf-approved high five", message: "Every elf on the map just high-fived you. It's loud up here." },
  { label: "Lucky Sock", message: "One lucky sock. Nobody knows where the other one went." },
  { label: "Snow Globe of {city}", message: "A tiny snow globe of {city}. Shake it gently." },
  { label: "Bragging Rights", message: "Full bragging rights, valid until the next present opens." },
];

const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

export class Room {
  constructor(drop) {
    this.drop = drop; // { id, title, host, kind: "demo"|"host", elves, status, prizes, winners, adminKey }
    this.players = new Map();
    this.watchers = new Set(); // sockets watching the map before they pick a name
    this.present = null;
    this.feed = [];
    this.trail = drop.trail ?? [];
    this.timers = new Set();
    this.deadlineTimer = null;
    this.paused = true;
    this.broadcastQueued = false;
    if (drop.elves) this.addElves();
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
      p = { pid, name, realGeo: geo, elf: false, sockets: new Set(), out: false, streak: 0, best: 0 };
      this.applyGeo(p, hidden);
      this.players.set(pid, p);
      this.log(`${p.name} joined from ${p.city}`, "join");
    }
    p.sockets.add(socket);
    this.resumeIfNeeded();
    if (this.present && !this.present.holderId && !this.present.done && this.drop.status === "live") this.give(p.pid, null, "catch");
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
    p.leaveTimer = setTimeout(() => {
      if (p.sockets.size) return;
      this.players.delete(pid);
      if (this.present?.holderId === pid) this.handOff(pid, "left");
      if (!this.presence()) this.pause();
      this.queueBroadcast();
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
    this.present = { n, total: randInt(MIN_LAYERS, MAX_LAYERS), peeled: 0, holderId: null, prevHolderId: null, deadline: 0, lastPeelAt: 0, hops: 0, path: [] };
    this.log(`🎁 Present #${n} just dropped`, "spawn");
    const pool = this.eligible();
    const humans = pool.filter((p) => !p.elf);
    const first = humans.length ? pick(humans) : pool.length ? pick(pool) : null;
    if (first) this.give(first.pid, null, "catch");
    this.queueBroadcast();
  }

  give(pid, fromPid, kind) {
    const pr = this.present;
    const p = this.players.get(pid);
    if (!pr || !p) return;
    pr.prevHolderId = fromPid;
    pr.holderId = pid;
    pr.deadline = Date.now() + HOLD_MS;
    pr.lastPeelAt = Date.now() - PEEL_MS + 500; // a short beat before the first rip
    pr.hops++;
    pr.path.push({ name: p.name, city: p.city, cc: p.cc, lat: p.lat, lon: p.lon, elf: p.elf, kind });
    if (pr.path.length > 60) pr.path.shift();
    this.armDeadline();
    if (p.elf) this.scheduleElf(p);
    this.queueBroadcast();
  }

  armDeadline() {
    clearTimeout(this.deadlineTimer);
    const pr = this.present;
    if (!pr?.holderId || this.paused) return;
    const n = pr.n;
    const holder = pr.holderId;
    this.deadlineTimer = setTimeout(() => {
      if (this.present?.n === n && this.present.holderId === holder) this.dropIt(holder);
    }, Math.max(0, pr.deadline - Date.now()) + 50);
  }

  // A player (or elf) asks to rip a layer.
  peel(pid) {
    const pr = this.present;
    if (!pr || pr.holderId !== pid || this.paused) return { error: "not_holding" };
    const now = Date.now();
    if (now >= pr.deadline) return { error: "too_late" };
    if (now - pr.lastPeelAt < PEEL_MS - 80) return { error: "slow_down" };
    const p = this.players.get(pid);
    // Elves never take a real prize from a person.
    if (p.elf && this.drop.kind !== "demo" && pr.total - pr.peeled === 1) return { error: "elf_skip" };
    pr.lastPeelAt = now;
    pr.peeled++;
    if (pr.peeled >= pr.total) {
      this.win(p);
    } else {
      this.queueBroadcast();
    }
    return { ok: true };
  }

  pass(pid, toPid) {
    const pr = this.present;
    if (!pr || pr.holderId !== pid || this.paused) return { error: "not_holding" };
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
    this.give(target.pid, pid, "catch");
    return { ok: true };
  }

  dropIt(pid) {
    const p = this.players.get(pid);
    if (!p) return;
    p.out = true;
    p.streak = 0;
    this.log(`😭 ${p.name} dropped it in ${p.city}`, "drop");
    if (this.present) {
      const last = this.present.path.at(-1);
      if (last) last.kind = "drop";
    }
    this.handOff(pid, "drop");
  }

  // Move the present on to someone random (after a drop, or when the holder leaves).
  handOff(pid, why) {
    const pr = this.present;
    if (!pr) return;
    let options = this.eligible([pid]);
    if (!options.length) {
      for (const p of this.players.values()) if (p.pid !== pid) p.out = false;
      options = this.eligible([pid]);
    }
    if (!options.length) {
      pr.holderId = null;
      clearTimeout(this.deadlineTimer);
      this.queueBroadcast();
      return;
    }
    const humans = options.filter((o) => !o.elf);
    const target = humans.length && Math.random() < 0.6 ? pick(humans) : pick(options);
    this.give(target.pid, why === "drop" ? pid : null, "catch");
  }

  async win(p) {
    const pr = this.present;
    clearTimeout(this.deadlineTimer);
    pr.holderId = null;
    pr.done = true;
    pr.openedBy = p.pid;
    const last = pr.path.at(-1);
    if (last) last.kind = "open";
    const fill = (s) => s.replaceAll("{city}", p.city).replaceAll("{hops}", String(pr.hops));

    let prize;
    if (this.drop.kind === "demo") {
      const d = pick(DEMO_PRIZES);
      prize = { type: "message", label: fill(d.label), message: fill(d.message), demo: true };
    } else {
      const next = this.drop.prizes.find((x) => !x.claimedBy);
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
      at: Date.now(),
    };
    this.drop.winners = [win, ...(this.drop.winners ?? [])].slice(0, 100);
    this.trail = [{ path: pr.path.map(({ lat, lon, kind }) => ({ lat, lon, kind })), n: pr.n }, ...this.trail].slice(0, 6);
    this.log(`🎉 ${p.name} called DIBS on "${prize.label}" in ${p.city}!`, "win");
    this.broadcast({ t: "win", win });

    if (!p.elf) {
      const token = randomBytes(18).toString("base64url");
      const claim = { token, dropId: this.drop.id, dropTitle: this.drop.title, host: this.drop.host, prize, winner: p.name, city: p.city, layers: pr.total, hops: pr.hops, at: Date.now() };
      for (const s of p.sockets) send(s, { t: "prize", claim });
      await setJSON("claims", token, claim);
    }
    if (this.drop.kind !== "demo") await this.persist();

    this.present = { ...pr, holderId: null, done: true };
    this.queueBroadcast();
    this.later(() => this.spawn(), NEXT_MS);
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
    const still = () => this.present?.n === n && this.present.hops === hops && this.present.holderId === elf.pid && !this.paused;
    const fumble = Math.random() < 0.06; // elves occasionally drop it too
    const rips = randInt(0, 4);
    let t = randInt(700, 1600);
    for (let i = 0; i < rips; i++) {
      t += PEEL_MS + randInt(20, 300);
      if (t > HOLD_MS - 1200) break;
      this.later(() => still() && this.peel(elf.pid), t);
    }
    if (fumble) return;
    this.later(() => {
      if (!still()) return;
      const options = this.eligible([elf.pid, this.present.prevHolderId]);
      const humans = options.filter((o) => !o.elf);
      const target = humans.length && Math.random() < 0.55 ? pick(humans) : null;
      this.pass(elf.pid, target?.pid ?? "random");
    }, Math.min(t + randInt(300, 900), HOLD_MS - 400));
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
    if (!pr.holderId) return;
    const holder = this.players.get(pr.holderId);
    if (!holder || (!holder.elf && !holder.sockets.size)) return this.handOff(pr.holderId, "left");
    pr.deadline = Date.now() + HOLD_MS;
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
      players.push({ pid: p.pid, name: p.name, city: p.city, cc: p.cc, lat: p.lat, lon: p.lon, elf: p.elf, hidden: !!p.hidden, out: p.out, streak: p.streak, best: p.best });
    }
    const prizesLeft = this.prizesLeft();
    const upcoming = this.drop.kind === "demo" ? [] : this.drop.prizes.filter((x) => !x.claimedBy).slice(0, 8).map((x) => x.label);
    return {
      t: "room",
      now,
      drop: { id: this.drop.id, title: this.drop.title, host: this.drop.host, kind: this.drop.kind, status: this.drop.status, prizesLeft, upcoming, elves: this.drop.elves, theme: this.drop.theme ?? "holiday", bot: (({ label, plural, emoji }) => ({ label, plural, emoji }))(themeOf(this.drop.theme)) },
      players,
      present: pr
        ? {
            n: pr.n,
            peeled: pr.peeled,
            holderId: pr.holderId,
            prevHolderId: pr.prevHolderId,
            hops: pr.hops,
            done: !!pr.done,
            total: pr.done ? pr.total : null,
            deadlineIn: pr.holderId ? Math.max(0, pr.deadline - now) : null,
            peelIn: pr.holderId ? Math.max(0, pr.lastPeelAt + PEEL_MS - now) : null,
            path: pr.path.map(({ lat, lon, kind, name, city }) => ({ lat, lon, kind, name, city })),
          }
        : null,
      trail: this.trail,
      feed: this.feed.slice(0, 15),
      winners: (this.drop.winners ?? []).slice(0, 10),
      paused: this.paused,
      watching: this.watchers.size,
      holdMs: HOLD_MS,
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

  async persist() {
    if (this.drop.kind === "demo") return;
    const { id } = this.drop;
    await setJSON("drops", id, { ...this.drop, trail: this.trail });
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
