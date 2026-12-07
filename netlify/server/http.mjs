// HTTP API: create a drop, read it, host controls, prize claims and reports.
import { timingSafeEqual } from "node:crypto";
import { createDrop, getRoom } from "./hub.mjs";
import { getJSON, setJSON } from "./store.mjs";
import { cleanDrop, cleanText } from "./validate.mjs";
import { geoFromRequest } from "./geo.mjs";

const hits = new Map(); // simple per-IP, per-action hourly limits
function limited(ip, action, max) {
  const key = `${action}:${ip}`;
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < 3600_000);
  if (list.length >= max) return true;
  list.push(now);
  hits.set(key, list);
  return false;
}

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req, max = 64 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw Object.assign(new Error("too_big"), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw Object.assign(new Error("bad_json"), { status: 400 });
  }
}

function keyMatches(given, real) {
  if (typeof given !== "string" || typeof real !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(real);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function clientIp(req) {
  return String(req.headers["x-nf-client-connection-ip"] || req.socket?.remoteAddress || "unknown");
}

function publicDrop(room) {
  const d = room.drop;
  return {
    id: d.id,
    title: d.title,
    host: d.host,
    kind: d.kind,
    status: d.status,
    elves: d.elves,
    theme: d.theme ?? "holiday",
    prizesLeft: room.prizesLeft(),
    total: d.kind === "demo" ? null : d.prizes.length,
    upcoming: d.kind === "demo" ? [] : d.prizes.filter((p) => !p.claimedBy).map((p) => p.label),
  };
}

export async function handleHttp(req, res) {
  const url = new URL(req.url, "http://localhost");
  const path = url.pathname;
  const ip = clientIp(req);
  const method = req.method || "GET";

  if (path === "/api/health") return json(res, 200, { ok: true });

  if (path === "/api/whereami" && method === "GET") {
    const geo = geoFromRequest(req);
    return json(res, 200, { geo });
  }

  if (path === "/api/drops" && method === "POST") {
    if (limited(ip, "create", 8)) return json(res, 429, { error: "You've made a lot of drops this hour. Try again later." });
    const body = await readBody(req);
    const { drop, error } = cleanDrop(body);
    if (error) return json(res, 400, { error });
    const { id, adminKey } = await createDrop(drop);
    return json(res, 201, { id, adminKey });
  }

  let m = path.match(/^\/api\/drops\/([a-z0-9]{4,16})$/);
  if (m && method === "GET") {
    const room = await getRoom(m[1]);
    if (!room) return json(res, 404, { error: "That drop doesn't exist." });
    return json(res, 200, publicDrop(room));
  }

  m = path.match(/^\/api\/drops\/([a-z0-9]{4,16})\/admin(?:\/(pause|resume|end))?$/);
  if (m) {
    const room = await getRoom(m[1]);
    if (!room || room.drop.kind === "demo") return json(res, 404, { error: "That drop doesn't exist." });
    if (!keyMatches(req.headers["x-admin-key"], room.drop.adminKey)) return json(res, 403, { error: "Wrong host key." });
    const action = m[2];
    if (action && method === "POST") {
      if (room.drop.status === "ended") return json(res, 409, { error: "This drop has ended." });
      room.setStatus(action === "pause" ? "paused" : action === "resume" ? "live" : "ended");
    } else if (method !== "GET") {
      return json(res, 405, { error: "method" });
    }
    const d = room.drop;
    return json(res, 200, {
      ...publicDrop(room),
      prizes: d.prizes.map((p) => ({ label: p.label, type: p.type, presentType: p.presentType ?? "normal", claimed: !!p.claimedBy, claimedAt: p.claimedAt ?? null })),
      winners: d.winners ?? [],
    });
  }

  if (path === "/api/claim" && method === "POST") {
    if (limited(ip, "claim", 120)) return json(res, 429, { error: "Slow down." });
    const body = await readBody(req, 4096);
    const token = typeof body.token === "string" && /^[A-Za-z0-9_-]{20,40}$/.test(body.token) ? body.token : null;
    if (!token) return json(res, 400, { error: "bad token" });
    const claim = await getJSON("claims", token);
    if (!claim) return json(res, 404, { error: "Prize not found." });
    return json(res, 200, { claim });
  }

  if (path === "/api/report" && method === "POST") {
    if (limited(ip, "report", 20)) return json(res, 429, { error: "Too many reports this hour." });
    const body = await readBody(req, 4096);
    const dropId = cleanText(body.dropId, 16);
    const reason = cleanText(body.reason, 500);
    if (!dropId || !reason) return json(res, 400, { error: "Tell us what's wrong." });
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await setJSON("reports", id, { dropId, reason, at: Date.now() });
    console.warn(`[dibs] report for drop ${dropId}`);
    return json(res, 201, { ok: true });
  }

  return json(res, 404, { error: "not found" });
}
