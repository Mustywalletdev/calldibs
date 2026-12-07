// DIBS! on Netlify Server: one long-lived Node process holds every live drop in memory
// and pushes each pass, rip and drop to every player over WebSockets.
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import * as netlifyServer from "@netlify/server";
import { handleHttp, clientIp } from "./http.mjs";
import { connect, allRooms } from "./hub.mjs";
import { geoFromRequest } from "./geo.mjs";

const server = createServer((req, res) => {
  handleHttp(req, res).catch((err) => {
    const status = err?.status ?? 500;
    if (status === 500) console.error(`[dibs] ${req.method} ${new URL(req.url, "http://x").pathname} failed: ${err?.message}`);
    if (!res.headersSent) res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: status === 500 ? "Something broke on our side." : err.message }));
  });
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname !== "/api/ws") {
    socket.destroy();
    return;
  }
  const geo = geoFromRequest(req);
  const ip = clientIp(req);
  wss.handleUpgrade(req, socket, head, (ws) => connect(ws, req, url, geo, ip));
});

try {
  netlifyServer.onShutdown?.(async ({ drained }) => {
    await Promise.allSettled([...allRooms()].map((r) => r.persist()));
    for (const client of wss.clients) client.close(1012, "Server restarting");
    await drained;
  });
} catch {
  // Not running on Netlify (local script): no lifecycle hooks.
}

export default server;
