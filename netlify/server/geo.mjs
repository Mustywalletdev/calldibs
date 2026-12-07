// Where is a player? Netlify Server knows the visitor's city from its geo data.
// We only ever keep city-level data, and we jitter the point a little.
import * as netlifyServer from "@netlify/server";
import { CITIES } from "./cities.mjs";

function fromContext() {
  try {
    return netlifyServer.getContext?.()?.geo ?? null;
  } catch {
    return null;
  }
}

function fromHeader(req) {
  const raw = req?.headers?.["x-nf-geo"];
  if (!raw) return null;
  try {
    return JSON.parse(Buffer.from(String(raw), "base64").toString("utf8"));
  } catch {
    try {
      return JSON.parse(String(raw));
    } catch {
      return null;
    }
  }
}

export function normalizeGeo(g) {
  if (!g) return null;
  const lat = Number(g.latitude ?? g.lat);
  const lon = Number(g.longitude ?? g.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const cc = typeof g.country === "object" ? g.country?.code : g.cc ?? g.country;
  return {
    city: cleanPlace(g.city) || cleanPlace(typeof g.country === "object" ? g.country?.name : "") || "Somewhere",
    cc: /^[A-Z]{2}$/i.test(cc || "") ? cc.toUpperCase() : "",
    lat: jitter(lat),
    lon: jitter(lon),
  };
}

function cleanPlace(s) {
  return typeof s === "string" ? s.replace(/[^\p{L}\p{N} .,'-]/gu, "").slice(0, 40).trim() : "";
}

function jitter(v) {
  return Math.round((v + (Math.random() - 0.5) * 0.4) * 1000) / 1000;
}

export function geoFromRequest(req) {
  return normalizeGeo(fromContext()) ?? normalizeGeo(fromHeader(req));
}

// Local runs have no geo data: drop the player somewhere random so the map still works.
export function randomGeo() {
  const c = CITIES[Math.floor(Math.random() * CITIES.length)];
  return { city: c.city, cc: c.cc, lat: jitter(c.lat), lon: jitter(c.lon) };
}
