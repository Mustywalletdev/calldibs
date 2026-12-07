// Quick local runner without the Netlify CLI: serves public/ and the game server on one port.
// Use `npm run dev` (netlify dev) for the real thing.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import gameServer from "../netlify/server/index.mjs";

const root = fileURLToPath(new URL("../public/", import.meta.url));
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json" };
const port = Number(process.env.PORT || 8888);

const handler = gameServer.listeners("request")[0];
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  if (path.startsWith("/api/")) return handler(req, res);
  let file = path === "/" || path.startsWith("/d/") || path === "/host" || path === "/how" ? "index.html" : path.slice(1);
  file = normalize(file).replace(/^(\.\.[/\\])+/, "");
  try {
    const body = await readFile(join(root, file));
    res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
});
for (const l of gameServer.listeners("upgrade")) server.on("upgrade", l);
server.listen(port, () => console.log(`[dibs] local on http://localhost:${port}`));
