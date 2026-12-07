// Keeps every live drop (room) in memory and wires WebSocket players into them.
import { Room, send, newId, newKey } from "./room.mjs";
import { getJSON, setJSON } from "./store.mjs";
import { cleanName } from "./validate.mjs";
import { randomGeo, normalizeGeo } from "./geo.mjs";
import { defaultTheme } from "./cities.mjs";

const rooms = new Map();
const loading = new Map();
const connectionsByIp = new Map();
const MAX_SOCKETS_PER_IP = 8;
const MAX_ROOM_PLAYERS = 180;

function demoDrop() {
  return { id: "demo", title: "The Worldwide Demo Drop", host: "DIBS elves", kind: "demo", elves: true, theme: "holiday", status: "live", prizes: [], winners: [] };
}

export async function getRoom(id) {
  if (rooms.has(id)) return rooms.get(id);
  if (id !== "demo" && !/^[a-z0-9]{6,16}$/.test(id)) return null;
  if (loading.has(id)) return loading.get(id);
  const p = (async () => {
    const drop = id === "demo" ? demoDrop() : await getJSON("drops", id);
    if (!drop) return null;
    if (rooms.has(id)) return rooms.get(id);
    const room = new Room(drop);
    // After a restart, pick up the round that was in play.
    try {
      room.restore(await getJSON("rounds", id));
    } catch (err) {
      console.warn(`[dibs] could not restore round for ${id}: ${err?.message}`);
    }
    if (rooms.has(id)) return rooms.get(id);
    rooms.set(id, room);
    return room;
  })();
  loading.set(id, p);
  try {
    return await p;
  } finally {
    loading.delete(id);
  }
}

export async function createDrop(clean) {
  const id = newId();
  const adminKey = newKey();
  const drop = {
    id,
    adminKey,
    title: clean.title,
    host: clean.host,
    kind: "host",
    elves: clean.elves,
    powers: clean.powers,
    theme: clean.theme ?? defaultTheme(),
    status: "live",
    prizes: clean.prizes.map((p, i) => ({ ...p, i })),
    winners: [],
    createdAt: Date.now(),
  };
  await setJSON("drops", id, drop);
  rooms.set(id, new Room(drop));
  return { id, adminKey };
}

export function allRooms() {
  return rooms.values();
}

export function connect(ws, req, url, serverGeo, ip) {
  const count = connectionsByIp.get(ip) ?? 0;
  if (count >= MAX_SOCKETS_PER_IP) {
    ws.close(4429, "Too many tabs open");
    return;
  }
  connectionsByIp.set(ip, count + 1);

  let room = null;
  let player = null;
  let lastAction = -1;
  let budget = 30; // messages per second, refilled below
  const refill = setInterval(() => (budget = 30), 1000);
  let alive = true;
  const heartbeat = setInterval(() => {
    if (!alive) return ws.terminate();
    alive = false;
    try {
      ws.ping();
    } catch {}
  }, 15000);
  ws.on("pong", () => (alive = true));

  ws.on("message", async (raw) => {
    alive = true;
    if (--budget < 0) return;
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg.t === "watch" && !room) {
      room = await getRoom(String(msg.drop || "demo"));
      if (!room) return send(ws, { t: "error", error: "no_such_drop" });
      room.watch(ws);
      send(ws, room.snapshot());
      return;
    }
    if (msg.t === "hello" && !player) {
      const dropId = String(msg.drop || "demo");
      if (room && room.drop.id !== dropId) return send(ws, { t: "error", error: "wrong_drop" });
      room = room ?? (await getRoom(dropId));
      if (!room) return send(ws, { t: "error", error: "no_such_drop" });
      const pid = /^[a-zA-Z0-9_-]{8,40}$/.test(msg.pid || "") ? `p-${msg.pid}` : null;
      if (room.players.size >= MAX_ROOM_PLAYERS && !room.players.has(pid)) return send(ws, { t: "error", error: "drop_full" });
      const name = cleanName(msg.name);
      if (!pid) return send(ws, { t: "error", error: "bad_player" });
      if (!name) return send(ws, { t: "error", error: "bad_name" });
      const geo = serverGeo ?? normalizeGeo(msg.geo) ?? randomGeo();
      player = room.join(ws, { pid, name, geo, hidden: msg.hide === true });
      send(ws, { t: "welcome", pid, city: player.city, cc: player.cc, hidden: player.hidden });
      send(ws, room.snapshot());
      return;
    }
    if (!player || !room) return;
    // Game actions carry an increasing number per tab; a repeated or replayed one is ignored.
    if (msg.t === "peel" || msg.t === "pass" || msg.t === "power") {
      if (Number.isInteger(msg.a)) {
        if (msg.a <= lastAction) return;
        lastAction = msg.a;
      }
    }
    if (msg.t === "peel") {
      const r = room.peel(player.pid);
      if (r.error) send(ws, { t: "nope", error: r.error });
    } else if (msg.t === "pass") {
      const r = room.pass(player.pid, typeof msg.to === "string" ? msg.to : "random");
      if (r.error) send(ws, { t: "nope", error: r.error });
    } else if (msg.t === "power") {
      const r = room.usePower(player.pid, String(msg.id));
      if (r.error) send(ws, { t: "nope", error: r.error });
    } else if (msg.t === "hide") {
      room.setHidden(player.pid, msg.on === true);
      send(ws, { t: "welcome", pid: player.pid, city: player.city, cc: player.cc, hidden: player.hidden });
    } else if (msg.t === "sync") {
      send(ws, room.snapshot());
    }
  });

  ws.on("close", () => {
    clearInterval(refill);
    clearInterval(heartbeat);
    connectionsByIp.set(ip, Math.max(0, (connectionsByIp.get(ip) ?? 1) - 1));
    if (room && player) room.leave(ws, player.pid);
    else if (room) room.unwatch(ws);
  });
  ws.on("error", () => {});
}
