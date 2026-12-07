// Durable storage on Netlify Blobs, with an in-memory fallback so local runs
// without a Blobs context still work. Everything a restart must not lose goes here:
// drops (with their prizes), claims (a winner's prize), and reports.
import { getStore } from "@netlify/blobs";

const memory = new Map();
let blobsBroken = false;

function store(name) {
  if (blobsBroken) return null;
  try {
    return getStore({ name, consistency: "strong" });
  } catch (err) {
    blobsBroken = true;
    console.warn(`[dibs] Netlify Blobs unavailable, using memory: ${err?.message}`);
    return null;
  }
}

export async function getJSON(name, key) {
  const s = store(name);
  if (s) {
    try {
      const value = await s.get(key, { type: "json" });
      if (value != null) return value;
    } catch (err) {
      console.warn(`[dibs] blobs get ${name} failed: ${err?.message}`);
    }
  }
  return memory.get(`${name}/${key}`) ?? null;
}

export async function setJSON(name, key, value) {
  memory.set(`${name}/${key}`, value);
  const s = store(name);
  if (!s) return;
  try {
    await s.setJSON(key, value);
  } catch (err) {
    console.warn(`[dibs] blobs set ${name} failed: ${err?.message}`);
  }
}
