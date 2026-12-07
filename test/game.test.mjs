import { test, after } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import server from "../netlify/server/index.mjs";

await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
const wsUrl = base.replace("http", "ws") + "/api/ws";
after(() => {
  server.closeAllConnections?.();
  server.close();
  setTimeout(() => process.exit(0), 50).unref();
});

function client(drop, name) {
  const ws = new WebSocket(wsUrl);
  const c = { ws, msgs: [], room: null, pid: null, prize: null };
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    c.msgs.push(m);
    if (m.t === "room") c.room = m;
    if (m.t === "welcome") c.pid = m.pid;
    if (m.t === "prize") c.prize = m.claim;
  });
  c.ready = new Promise((r) => ws.on("open", () => {
    ws.send(JSON.stringify({ t: "hello", drop, pid: Math.random().toString(36).slice(2, 14), name }));
    r();
  }));
  c.send = (m) => ws.send(JSON.stringify(m));
  c.until = async (fn, ms = 4000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (c.room && fn(c)) return true;
      await new Promise((r) => setTimeout(r, 25));
    }
    return false;
  };
  return c;
}

test("demo drop: join, catch, rip, pass", async () => {
  const a = client("demo", "Ada");
  const b = client("demo", "Bo");
  await a.ready;
  await b.ready;
  assert.ok(await a.until((c) => c.pid && c.room.players.some((p) => p.elf)), "elves on the map");
  assert.ok(await a.until((c) => c.room.present?.holderId), "a present is held");
  const humans = [a, b];
  // Wait until one of our humans holds it (elves pass to humans often).
  let holder;
  for (let i = 0; i < 80 && !holder; i++) {
    holder = humans.find((h) => h.room?.present?.holderId === h.pid);
    if (!holder) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(holder, "one of the humans caught it");
  const before = holder.room.present.peeled;
  await new Promise((r) => setTimeout(r, 1400));
  holder.send({ t: "peel" });
  assert.ok(await holder.until((c) => c.room.present.peeled > before || c.room.present.done), "rip counted");
  const other = humans.find((h) => h !== holder);
  holder.send({ t: "pass", to: other.pid });
  assert.ok(await other.until((c) => c.room.present.holderId === c.pid || c.room.present.done), "pass reached the other player");
  a.ws.close();
  b.ws.close();
});

test("host drop: create, play to the win, claim the prize", async () => {
  const res = await fetch(`${base}/api/drops`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Test drop", host: "Tester", elves: false, prizes: [{ type: "giftcard", label: "$5 card", code: "ABCD-1234", pin: "9999" }] }),
  });
  assert.equal(res.status, 201);
  const { id, adminKey } = await res.json();

  const bad = await fetch(`${base}/api/drops`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "x", host: "y", prizes: [{ type: "link", label: "l", url: "javascript:alert(1)" }] }) });
  assert.equal(bad.status, 400);

  const pub = await (await fetch(`${base}/api/drops/${id}`)).json();
  assert.equal(pub.prizesLeft, 1);
  assert.equal(JSON.stringify(pub).includes("ABCD"), false, "codes never leak in public info");

  const a = client(id, "Ada");
  const b = client(id, "Bo");
  await a.ready;
  await b.ready;
  assert.ok(await a.until((c) => c.room.players.length === 2 && c.room.present?.holderId));
  assert.equal(JSON.stringify(a.room).includes("ABCD"), false, "codes never leak in room state");

  // Rip until someone wins, passing whenever the timer gets low.
  let winner;
  for (let i = 0; i < 200 && !winner; i++) {
    for (const h of [a, b]) {
      const pr = h.room.present;
      if (pr?.holderId === h.pid && !pr.done) h.send({ t: "peel" });
    }
    await new Promise((r) => setTimeout(r, 1350));
    winner = [a, b].find((h) => h.prize);
    if ([a, b].some((h) => h.room.drop.status === "ended")) break;
  }
  assert.ok(winner, "someone won");
  assert.equal(winner.prize.prize.code, "ABCD-1234");
  const claim = await (await fetch(`${base}/api/claim`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: winner.prize.token }) })).json();
  assert.equal(claim.claim.prize.pin, "9999");

  const admin = await fetch(`${base}/api/drops/${id}/admin`, { headers: { "x-admin-key": adminKey } });
  assert.equal(admin.status, 200);
  const nope = await fetch(`${base}/api/drops/${id}/admin`, { headers: { "x-admin-key": "wrong" } });
  assert.equal(nope.status, 403);
  a.ws.close();
  b.ws.close();
});

test("themes and hide my city", async () => {
  const res = await fetch(`${base}/api/drops`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Party drop", host: "Tester", elves: true, theme: "party", prizes: [{ type: "code", label: "Code", code: "X1" }] }),
  });
  const { id } = await res.json();
  const a = client(id, "Ada");
  await a.ready;
  assert.ok(await a.until((c) => c.room.drop.bot?.label === "Party bot" && c.room.players.some((p) => p.elf)), "party bots");
  assert.equal(a.room.drop.theme, "party");
  a.send({ t: "hide", on: true });
  assert.ok(await a.until((c) => c.room.players.find((p) => p.pid === c.pid)?.city === "Somewhere on Earth"), "city hidden");
  a.send({ t: "hide", on: false });
  assert.ok(await a.until((c) => { const me = c.room.players.find((p) => p.pid === c.pid); return me && me.city !== "Somewhere on Earth"; }), "city back");
  a.ws.close();
});

test("over the wire: replayed actions ignored, bad powers refused, present types shown, two drops at once", async () => {
  const make = async (presentType) => {
    const res = await fetch(`${base}/api/drops`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Wire test", host: "Tester", elves: false, prizes: [{ type: "code", label: "Big one", code: "WIRE-1", presentType }, { type: "message", label: "Second", message: "hi", presentType: "normal" }] }),
    });
    assert.equal(res.status, 201);
    return (await res.json()).id;
  };
  const d1 = await make("golden");
  const d2 = await make("cursed");
  const a = client(d1, "Ada");
  const b = client(d1, "Bo");
  const c = client(d2, "Cy");
  await Promise.all([a.ready, b.ready, c.ready]);
  assert.ok(await a.until((x) => x.room.present && x.room.players.length === 2));
  assert.equal(a.room.present.type.id, "golden", "players see the present type");
  assert.deepEqual(a.room.drop.upcomingTypes, ["golden", "normal"]);
  assert.equal(a.room.drop.powers, true);
  assert.ok(await c.until((x) => x.room.present?.type.id === "cursed"), "the other drop has its own present");

  const holder = [a, b].find((x) => x.room.present.holderId === x.pid) ?? (await a.until((x) => x.room.present.holderId), [a, b].find((x) => x.room.present.holderId === x.pid));
  assert.ok(holder);
  await new Promise((r) => setTimeout(r, 1400));
  holder.send({ t: "peel", a: 7 });
  assert.ok(await holder.until((x) => x.room.present.peeled === 1 || x.room.present.done || x.room.present.holderId !== x.pid));
  const layersBefore = holder.msgs.filter((m) => m.t === "layer").length;
  if (holder.room.present.holderId === holder.pid && !holder.room.present.done) {
    await new Promise((r) => setTimeout(r, 1400));
    holder.send({ t: "peel", a: 7 }); // replay: same action number
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(holder.msgs.filter((m) => m.t === "layer").length, layersBefore, "replayed rip ignored");
  }
  holder.send({ t: "power", id: "nuke", a: 8 });
  assert.ok(await holder.until((x) => x.msgs.some((m) => m.t === "nope" && m.error === "bad_power")));
  assert.equal(JSON.stringify(c.msgs).includes("WIRE-1"), false, "codes never leak to other drops");
  for (const x of [a, b, c]) x.ws.close();
});
