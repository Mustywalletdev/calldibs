// DIBS! client. Everything people type is rendered with textContent, never as HTML.
import { sfx, isMuted, setMuted } from "./sound.js";
import { shareWin } from "./share.js";

const $ = (sel, el = document) => el.querySelector(sel);

// replaceChildren() turns null into the text "null"; skip empty slots instead.
const nativeReplace = Element.prototype.replaceChildren;
Element.prototype.replaceChildren = function (...kids) {
  return nativeReplace.apply(this, kids.flat().filter((k) => k != null && k !== false));
};

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style") el.style.cssText = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}

const SVG = "http://www.w3.org/2000/svg";
function s(tag, attrs = {}) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  return el;
}

const store = {
  get(k, d = null) {
    try {
      const v = localStorage.getItem(k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {}
  },
};

function myPid() {
  let pid = store.get("dibs:pid");
  if (!pid || !/^[a-zA-Z0-9_-]{8,40}$/.test(pid)) {
    const bytes = crypto.getRandomValues(new Uint8Array(15));
    pid = Array.from(bytes, (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
    store.set("dibs:pid", pid);
  }
  return pid;
}

const flag = (cc) => (cc && /^[A-Z]{2}$/.test(cc) ? String.fromCodePoint(...[...cc].map((c) => 127397 + c.charCodeAt(0))) : "🌍");

function toast(text, ms = 3200) {
  const t = $("#toast");
  t.textContent = text;
  t.classList.add("on");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove("on"), ms);
}

async function copy(text, what = "Copied") {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} ✔`);
  } catch {
    toast("Couldn't copy. Select it and copy by hand.");
  }
}

// ---------------------------------------------------------------- routing

function route() {
  const path = location.pathname;
  for (const a of document.querySelectorAll("[data-nav]")) a.classList.remove("on");
  stopGame();
  document.body.dataset.theme = "holiday";
  $("#reportBtn").hidden = true;
  if (path === "/host") {
    document.querySelector('[data-nav="host"]').classList.add("on");
    return renderHost();
  }
  if (path === "/how") {
    document.querySelector('[data-nav="how"]').classList.add("on");
    return renderHow();
  }
  const m = path.match(/^\/d\/([a-z0-9]{4,16})\/?$/);
  document.querySelector('[data-nav="play"]').classList.toggle("on", !m);
  return renderPlay(m ? m[1] : "demo");
}

document.addEventListener("click", (e) => {
  const a = e.target.closest("a[href^='/']");
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || a.target) return;
  e.preventDefault();
  if (a.getAttribute("href") !== location.pathname + location.hash) history.pushState(null, "", a.getAttribute("href"));
  route();
  window.scrollTo(0, 0);
});
window.addEventListener("popstate", route);

// ---------------------------------------------------------------- the game

const game = {
  ws: null,
  dropId: "demo",
  pid: null,
  joined: false,
  room: null,
  recvAt: 0,
  map: null,
  retry: 0,
  closedOnPurpose: false,
  adminKey: null,
  lastHolder: null,
  pendingPeel: false,
};

function stopGame() {
  game.closedOnPurpose = true;
  try {
    game.ws?.close();
  } catch {}
  game.ws = null;
  game.room = null;
  game.joined = false;
  game.map = null;
  cancelAnimationFrame(game.raf);
  clearTimeout(game.reconnectTimer);
}

function wsUrl() {
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws`;
}

function connect() {
  game.closedOnPurpose = false;
  const ws = new WebSocket(wsUrl());
  game.ws = ws;
  ws.addEventListener("open", () => {
    game.retry = 0;
    setConn(true);
    const name = store.get("dibs:name");
    if (name && game.wantsJoin) sendHello(name);
    else ws.send(JSON.stringify({ t: "watch", drop: game.dropId }));
  });
  ws.addEventListener("message", (e) => {
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    onMessage(m);
  });
  ws.addEventListener("close", (e) => {
    if (game.ws !== ws) return;
    setConn(false);
    game.joined = false;
    if (game.closedOnPurpose) return;
    if (e.code === 4429) return toast("Too many DIBS tabs open from your network. Close a few and refresh.", 6000);
    const wait = Math.min(8000, 400 * 2 ** game.retry++) + Math.random() * 300;
    game.reconnectTimer = setTimeout(connect, e.code === 1012 ? 300 : wait);
  });
}

function setConn(ok) {
  const el = $("#conn");
  if (!el) return;
  el.textContent = ok ? "live" : "reconnecting…";
  $("#connDot")?.classList.toggle("live-dot", ok);
}

function sendHello(name) {
  game.wantsJoin = true;
  if (game.ws?.readyState === 1) game.ws.send(JSON.stringify({ t: "hello", drop: game.dropId, pid: myPid(), name, hide: store.get("dibs:hide") === true }));
}

function sendMsg(m) {
  if (game.ws?.readyState === 1) game.ws.send(JSON.stringify(m));
}

// Game actions carry an increasing number so the server can drop double taps and replays.
let actionSeq = 0;
function sendAction(m) {
  sendMsg({ ...m, a: ++actionSeq });
}

const NOPE = {
  slow_down: null,
  not_holding: null,
  too_late: "Too late, it slipped!",
  nobody_to_pass_to: "Nobody to pass to right now. Rip or hang on!",
  cant_pass_to_them: "They can't catch it right now. Pick someone else.",
  powers_off: "Powers are off in this drop.",
  no_power: "You don't have that power.",
  already_shielded: "Your shield is already up 🛡️",
  already_frozen: "One freeze per catch ⏸️",
  passive: "Second Chance works by itself when you'd get knocked out 💖",
};

// What each hidden layer does. The server decides; this is just how it looks and sounds.
const EFFECTS = {
  normal: { emoji: "🎀", label: "Plain layer", text: "Nothing happened. One more?" },
  sticky: { emoji: "🍯", label: "STICKY!", text: "−2 seconds", bad: true },
  slippery: { emoji: "🧈", label: "SLIPPERY!", text: "It slipped out of your hands", bad: true },
  heavy: { emoji: "🪨", label: "HEAVY!", text: "Next rip is twice as slow", bad: true },
  golden: { emoji: "✨", label: "GOLDEN!", text: "+3 seconds" },
  explosive: { emoji: "💥", label: "BOOM!", text: "It blew up in your hands", bad: true },
  prize: { emoji: "🎉", label: "DIBS!", text: "That was the last layer" },
};

const POWERS = {
  shield: { emoji: "🛡️", label: "Shield", text: "Blocks your next bad layer" },
  speed: { emoji: "⚡", label: "Speed Rip", text: "Rips two layers at once" },
  freeze: { emoji: "⏸️", label: "Freeze", text: "+3 seconds, once per catch" },
  second: { emoji: "💖", label: "Second Chance", text: "Saves you once, automatically" },
};

const PRESENT_TYPES = {
  normal: { emoji: "🎁", label: "Present", blurb: "Mostly plain layers. A classic." },
  mystery: { emoji: "❓", label: "Mystery present", blurb: "Anything goes. Every layer is a coin flip." },
  golden: { emoji: "🌟", label: "Golden present", blurb: "Lots of golden layers. The best prize is inside." },
  cursed: { emoji: "💀", label: "Cursed present", blurb: "Fewer layers, more bombs. Rip carefully." },
};
const typeOf = (t) => PRESENT_TYPES[t?.id ?? t] ?? PRESENT_TYPES.normal;

// Big pop-up message over the map (and over your card while you hold the present).
function flash(text, kind = "", ms = 1800) {
  for (const id of ["#mapflash", "#cardflash"]) {
    const el = $(id);
    if (!el || (id === "#cardflash" && !flash.mine)) continue;
    el.replaceChildren(...[].concat(text).map((t) => h("div", { text: t })));
    el.className = `flash on ${kind}`;
    clearTimeout(el.timer);
    el.timer = setTimeout(() => (el.className = "flash"), ms);
  }
  flash.mine = false;
}

function shakeScreen(cls = "jolt") {
  const app = $("#app");
  app.classList.remove(cls);
  void app.offsetWidth;
  app.classList.add(cls);
}

function onMessage(m) {
  if (m.t === "room") {
    const prev = game.room?.present;
    const wasOut = me()?.out;
    game.room = m;
    game.recvAt = performance.now();
    game.pendingPeel = false;
    document.body.dataset.theme = m.drop.theme || "holiday";
    const pr = m.present;
    const nowOut = me()?.out;
    if (pr && pr.holderId === game.pid && (prev?.holderId !== game.pid || prev?.n !== pr.n)) {
      buzz();
      sfx.catch();
      game.catches = (store.get("dibs:catches", 0) || 0) + 1;
      store.set("dibs:catches", game.catches);
      game.timerMax = 0;
      toast(`${typeOf(pr.type).emoji} You caught it! Rip a layer or yeet it on.`);
    } else if (prev?.holderId === game.pid && pr?.n === prev.n && pr.holderId !== game.pid && !pr.done && !nowOut) {
      sfx.yeet();
    }
    if (nowOut && !wasOut && game.joined) sfx.drop();
    if (pr && pr.holderId === game.pid) game.timerMax = Math.max(game.timerMax || 0, m.holdMs || 8000, pr.deadlineIn || 0);
    renderRoom();
  } else if (m.t === "welcome") {
    game.joined = true;
    game.me = { city: m.city, cc: m.cc, hidden: m.hidden };
    $("#you") && ($("#you").dataset.sig = "");
    renderRoom();
  } else if (m.t === "win") {
    const w = m.win;
    const mine = game.room?.players?.some((p) => p.pid === game.pid && p.name === w.name) && !w.elf;
    if (!mine) toast(`🎉 ${w.name} called DIBS on "${w.label}" in ${w.city}! (${w.layers} layers, ${w.hops} catches)`, 5000);
    sfx.win(mine);
    burst(mine ? 220 : 60);
    if (game.adminKey) setTimeout(() => loadAdmin(), 500);
  } else if (m.t === "prize") {
    saveClaim(m.claim);
    showPrize(m.claim, true);
  } else if (m.t === "layer") {
    onLayer(m);
  } else if (m.t === "dropped") {
    if (m.pid !== game.pid) return; // other people's drops are in the feed
    if (m.why === "boom") {
      sfx.boom();
      flash(["💥 BOOM!", m.saved ? "💖 Second Chance saved you" : "It blew up in your hands. You're out."], "bad", 2600);
      shakeScreen("boom");
    } else if (m.saved) {
      sfx.shield();
      flash(["💖 Second Chance!", "You dropped it but you're still in"], "good", 2200);
    }
  } else if (m.t === "earned") {
    const pw = POWERS[m.id];
    if (!pw) return;
    sfx.earned();
    toast(`${pw.emoji} You earned ${pw.label}! ${m.why === "World Tour" ? "(World Tour bonus)" : "(3 clean passes)"}`, 4000);
  } else if (m.t === "tour") {
    sfx.tour();
    burst(160);
    flash(["🌍 AROUND THE WORLD!", `Tour #${m.tours} done${game.room?.drop?.powers !== false ? " · everyone online gets a power" : ""} · +3s holds for 30s${m.golden ? " · next present is GOLDEN 🌟" : ""}`], "tour", 4500);
  } else if (m.t === "spawn") {
    sfx.spawn();
    const t = typeOf(m.type);
    if (["golden", "cursed"].includes(m.type?.id ?? m.type)) flash([`${t.emoji} ${t.label.toUpperCase()}!`, t.blurb], m.type?.id ?? m.type, 3000);
  } else if (m.t === "nope") {
    game.pendingPeel = false;
    const text = NOPE[m.error];
    if (text) toast(text);
  } else if (m.t === "error") {
    if (m.error === "no_such_drop") renderMissing();
    else if (m.error === "bad_name") {
      toast("Pick a different name.");
      store.set("dibs:name", null);
      game.wantsJoin = false;
      renderRoom();
    } else if (m.error === "drop_full") toast("This drop is full right now. You can keep watching.");
  }
}

function onLayer(m) {
  const fx = EFFECTS[m.effect];
  if (!fx || m.effect === "prize") return;
  if (m.pid !== game.pid) return; // other people's rips are in the feed
  const mine = true;
  if (m.blocked) {
    sfx.shield();
    flash.mine = mine;
    flash([`🛡️ BLOCKED ${fx.emoji}`, `Your shield ate the ${fx.label.replace("!", "").toLowerCase()} layer`], "good", 1800);
    return;
  }
  if (m.effect === "normal") return; // the rip sound already played
  if (m.effect === "explosive") return; // "dropped" handles the boom
  sfx[m.effect]?.();
  flash.mine = mine;
  flash([`${fx.emoji} ${fx.label}`, fx.text], fx.bad ? "bad" : "good", 1700);
  if (mine && m.effect === "sticky") shakeScreen();
  if (mine) buzz(m.effect === "heavy" ? 200 : 80);
}

function buzz(ms = 120) {
  try {
    if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(ms);
  } catch {}
}

// ---------------------------------------------------------------- play view

function renderPlay(dropId) {
  game.dropId = dropId;
  game.pid = `p-${myPid()}`;
  game.wantsJoin = !!store.get("dibs:name");
  game.adminKey = dropId !== "demo" ? new URLSearchParams(location.hash.slice(1)).get("admin") : null;
  $("#reportBtn").hidden = dropId === "demo";

  const app = $("#app");
  app.replaceChildren();
  if (dropId === "demo") {
    app.append(
      h("section", { class: "hero" },
        h("div", {},
          h("h1", {}, "Pass the present. Call ", h("em", { text: "DIBS!" })),
          h("p", { text: "One present, the whole world. Catch it, rip a layer, yeet it on before your timer runs out. Nobody knows how many layers are left. Whoever rips the last one wins what's inside." }),
          h("div", { class: "steps" },
            h("span", { class: "chip" }, h("b", { text: "1 " }), "Catch it"),
            h("span", { class: "chip" }, h("b", { text: "2 " }), "Rip layers 🎀"),
            h("span", { class: "chip" }, h("b", { text: "3 " }), "Yeet it before 8s 🚀"),
            h("span", { class: "chip" }, h("b", { text: "4 " }), "Last layer = DIBS 🎉"),
          ),
        ),
        h("a", { class: "cta", href: "/host" }, "🎁 Host your own drop"),
      ),
    );
  }

  const mapwrap = h("div", { class: "mapwrap" },
    s("svg", { id: "map", viewBox: "0 0 960 500", role: "img", "aria-label": "World map showing everyone playing and where the present is" }),
    h("div", { class: "hud", id: "hud" }),
    h("div", { class: "flash", id: "mapflash", "aria-live": "polite" }),
    h("div", { class: "worldmeter", id: "worldmeter" }),
    h("div", { class: "maplegend" },
      h("span", {}, h("i", { style: "background:var(--gold)" }), "You"),
      h("span", {}, h("i", { style: "background:var(--blue)" }), "Players"),
      h("span", {}, h("i", { style: "background:var(--bot)" }), h("span", { id: "legendBot", text: "Elves (bots)" })),
      h("span", {}, h("i", { style: "background:#59608a" }), "Dropped it"),
    ),
  );
  const panel = h("aside", { class: "panel" },
    h("div", { class: "card", id: "you" }),
    game.adminKey ? h("div", { class: "card", id: "admin" }) : null,
    h("div", { class: "card", id: "dropinfo" }),
    h("div", { class: "card" }, h("h3", { text: "Live feed" }), h("ul", { class: "feed", id: "feed" })),
    h("div", { class: "card" }, h("h3", { text: "Recent DIBS" }), h("ul", { class: "winners", id: "winners" })),
  );
  app.append(h("section", { class: "play" }, mapwrap, panel));

  setupMap();
  renderYou();
  connect();
  loop();
  if (game.adminKey) loadAdmin();
}

function renderMissing() {
  stopGame();
  $("#app").replaceChildren(
    h("div", { class: "card prose", style: "margin:40px auto" },
      h("h2", { text: "That drop doesn't exist 🤷" }),
      h("p", { class: "muted", text: "The link might be wrong, or the drop was removed." }),
      h("a", { class: "cta", href: "/" }, "Play the live demo"),
    ),
  );
}

function renderRoom() {
  if (!game.room) return;
  renderHud();
  renderYou();
  renderDropInfo();
  renderFeed();
  renderWinners();
  drawPlayers();
}

function renderHud() {
  const r = game.room;
  const humans = r.players.filter((p) => !p.elf).length;
  const elves = r.players.filter((p) => p.elf).length;
  const pr = r.present;
  const holder = pr?.holderId ? r.players.find((p) => p.pid === pr.holderId) : null;
  const bot = botInfo();
  const lb = $("#legendBot");
  if (lb) lb.textContent = `${bot.plural[0].toUpperCase()}${bot.plural.slice(1)} (bots)`;
  $("#hud").replaceChildren(
    h("span", { class: "chip" }, h("span", { id: "connDot", class: "live-dot" }), h("span", { id: "conn", text: "live" })),
    h("span", { class: "chip", text: `${humans} player${humans === 1 ? "" : "s"}${elves ? ` · ${elves} ${bot.plural}` : ""}${r.watching ? ` · ${r.watching} watching` : ""}` }),
    pr && !pr.done ? h("span", { class: `chip type-${pr.type?.id ?? "normal"}`, text: `${typeOf(pr.type).emoji} #${pr.n}${pr.type?.id && pr.type.id !== "normal" ? ` ${typeOf(pr.type).label.split(" ")[0]}` : ""} · ${pr.peeled} layer${pr.peeled === 1 ? "" : "s"} ripped · ${pr.hops} catches` }) : null,
    holder ? h("span", { class: "chip", text: `${flag(holder.cc)} ${holder.name} has it` }) : null,
    r.drop.status === "paused" ? h("span", { class: "chip", text: "⏸ paused by host" }) : null,
    r.drop.status === "ended" ? h("span", { class: "chip", text: "🏁 drop ended" }) : null,
  );
  renderWorld();
}

const CONTINENTS = [
  ["AF", "Africa"],
  ["EU", "Europe"],
  ["AS", "Asia"],
  ["NA", "N. America"],
  ["SA", "S. America"],
  ["OC", "Oceania"],
];

// Around the World: fills as the present crosses countries and continents.
function renderWorld() {
  const box = $("#worldmeter");
  const w = game.room?.world;
  if (!box || !w) return;
  const pct = Math.min(100, Math.round((w.points / w.goal) * 100));
  const boost = Math.ceil((w.boostIn || 0) / 1000);
  const open = !!game.wmOpen;
  if (!sameSig(box, `${pct}:${w.continents.join()}:${w.tours}:${boost > 0}:${open}`)) return;
  if (!box.dataset.wired) {
    box.dataset.wired = "1";
    box.setAttribute("role", "button");
    box.setAttribute("tabindex", "0");
    const toggle = () => {
      game.wmOpen = !game.wmOpen;
      renderWorld();
    };
    box.addEventListener("click", toggle);
    box.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), toggle()));
  }
  box.classList.toggle("open", open);
  box.classList.toggle("boost", boost > 0);
  box.title = "Around the World. Tap for details.";
  box.setAttribute("aria-label", `Around the World meter, ${pct}% full`);
  box.replaceChildren(
    h("div", { class: "wm-line" },
      h("span", { class: "wm-globe", text: boost > 0 ? "⏱️" : "🌍" }),
      h("div", { class: "wm-bar" }, h("div", { style: `width:${pct}%` })),
    ),
    open
      ? h("div", { class: "wm-more" },
          h("b", { text: boost > 0 ? "World Tour! +3s on every catch" : `Around the World · ${pct}%` }),
          h("p", { text: "Pass the present to new countries and continents to fill it. When it's full, everyone online gets a power." }),
          h("div", { class: "wm-conts" }, CONTINENTS.map(([code, name]) => h("span", { class: w.continents.includes(code) ? "on" : "", title: name, text: code }))),
        )
      : null,
  );
}

function me() {
  return game.room?.players.find((p) => p.pid === game.pid);
}

function botInfo() {
  return game.room?.drop?.bot ?? { label: "Elf", plural: "elves", emoji: "🧝" };
}

function hideToggle() {
  const on = store.get("dibs:hide") === true;
  return h("label", { class: "check small", style: "margin:10px 0 0" },
    h("input", { type: "checkbox", checked: on, onchange: (e) => {
      store.set("dibs:hide", e.target.checked);
      sendMsg({ t: "hide", on: e.target.checked });
    } }),
    h("span", {}, "Hide my city", h("br"), h("small", { class: "muted", text: "Show me as \"Somewhere on Earth\" at a random spot." })),
  );
}

function renderYou() {
  const box = $("#you");
  if (!box) return;
  const r = game.room;
  const name = store.get("dibs:name");

  if (!game.joined || !name) {
    if (!sameSig(box, `join:${game.wantsJoin && name}:${r?.drop?.kind}`)) return;
    box.className = "card";
    const input = h("input", { type: "text", maxlength: "16", placeholder: "Your name", value: name || "", "aria-label": "Your name", autocomplete: "nickname" });
    const go = () => {
      const v = input.value.trim().replace(/\s+/g, " ");
      if (!v) return input.focus();
      store.set("dibs:name", v);
      sendHello(v);
    };
    input.addEventListener("keydown", (e) => e.key === "Enter" && go());
    box.replaceChildren(
      h("h2", { text: game.wantsJoin && name ? "Joining…" : "Jump in" }),
      h("p", { class: "muted", text: r?.drop?.kind === "host" ? `Prizes in this drop come from ${r.drop.host}. Pick a name and you're on the map.` : "Pick a name and you're on the map. The present could land on you any second." }),
      h("div", { class: "joinform" }, input, h("button", { class: "btn btn-go", type: "button", onclick: go }, "I'm in")),
      hideToggle(),
    );
    if (!(game.wantsJoin && name)) setTimeout(() => document.activeElement === document.body && input.focus(), 50);
    return;
  }

  const pr = r?.present;
  const self = me();
  if (r?.drop?.status === "ended") {
    if (!sameSig(box, "ended")) return;
    box.className = "card";
    box.replaceChildren(h("p", { class: "status-big", text: "🏁 This drop is over" }), h("p", { class: "muted", text: "Every present has been opened. Check Recent DIBS for who won." }), h("a", { class: "cta", href: "/" }, "Play the live demo"));
    return;
  }

  if (pr && pr.holderId === game.pid && !pr.done) return renderHolding(box, pr);

  let headline = "👀 Stay ready";
  let sub = "The present can land on you at any moment. You'll get 8 seconds.";
  if (r?.drop?.status === "paused") {
    headline = "⏸ Paused";
    sub = "The host paused this drop. Hang tight.";
  } else if (self?.out) {
    headline = "😭 You dropped it";
    sub = "You're out for this present. You're back in when the next one drops.";
  } else if (pr?.done) {
    headline = "🎉 Opened!";
    sub = "Next present drops in a few seconds…";
  }
  const powersOn = r?.drop?.powers !== false;
  if (!sameSig(box, `watch:${headline}:${self?.streak}:${self?.best}:${self?.city}:${self?.hidden}:${JSON.stringify(self?.powers)}:${self?.shield}:${powersOn}`)) return;
  box.className = "card";
  box.replaceChildren(
    h("p", { class: "status-big", text: headline }),
    h("p", { class: "muted", text: sub }),
    h("div", { class: "stats" },
      h("span", { class: "chip", text: `${flag(self?.cc ?? game.me?.cc)} ${name} · ${self?.city ?? game.me?.city ?? ""}` }),
      h("span", { class: "chip", text: `🔥 streak ${self?.streak ?? 0}` }),
      h("span", { class: "chip", text: `🏆 best ${self?.best ?? 0}` }),
    ),
    powersOn ? powerBar(self, null) : null,
    hideToggle(),
    h("p", { class: "small muted", style: "margin:10px 0 0" }, "Not you? ", h("button", { class: "linkish", type: "button", onclick: () => {
      store.set("dibs:name", null);
      location.reload();
    } }, "Change name")),
  );
}

// Only rebuild a box when what it shows changed, so typing and clicks aren't interrupted.
function sameSig(box, sig) {
  if (box.dataset.sig === sig) return false;
  box.dataset.sig = sig;
  return true;
}

function renderHolding(box, pr) {
  const r = game.room;
  const others = r.players.filter((p) => p.pid !== game.pid && !p.out && p.pid !== pr.prevHolderId);
  const mine = me();
  const dist = (p) => (mine ? (p.lat - mine.lat) ** 2 + (p.lon - mine.lon) ** 2 : 0);
  others.sort((a, b) => (a.elf === b.elf ? dist(a) - dist(b) : a.elf ? 1 : -1));
  const targets = others.slice(0, 6);
  const type = typeOf(pr.type);
  const typeId = pr.type?.id ?? "normal";
  const powersOn = r.drop.powers !== false;
  if (!box.classList.contains("holding")) box.dataset.sig = "";
  if (!sameSig(box, `hold:${pr.n}:${pr.hops}:${pr.peeled}:${targets.map((t) => t.pid).join(",")}:${JSON.stringify(mine?.powers)}:${mine?.shield}:${pr.frozeThisHold}`)) return;

  box.className = `card holding present-${typeId}`;
  box.replaceChildren(
    $("#cardflash") ?? h("div", { class: "flash", id: "cardflash", "aria-live": "assertive" }),
    h("div", { class: "holdtop" },
      h("span", { class: "bigpresent", id: "bigpresent", text: type.emoji }),
      h("div", {},
        h("p", { class: "status-big", text: typeId === "normal" ? "IT'S YOURS!" : `${type.label.toUpperCase()}!` }),
        h("p", { class: "muted small", style: "margin:0", text: `${pr.peeled} layer${pr.peeled === 1 ? "" : "s"} ripped. How many left? Nobody knows.` }),
        mine?.shield ? h("span", { class: "shieldtag", text: "🛡️ Shield up" }) : null,
      ),
    ),
    pr.revealed?.length
      ? h("div", { class: "revealed", title: "Layers ripped so far" }, pr.revealed.slice(-12).map((e) => h("span", { class: `lay lay-${e}`, title: EFFECTS[e]?.label ?? e, text: EFFECTS[e]?.emoji ?? "🎀" })))
      : null,
    (store.get("dibs:catches", 0) || 0) <= 2
      ? h("div", { class: "coach" },
          h("b", { text: "First catch? Here's the deal:" }),
          h("ol", {},
            h("li", {}, "Tap ", h("b", { text: "RIP" }), " to tear off a layer. Any layer could be the last one."),
            h("li", {}, "Rip the last layer and you call ", h("b", { text: "DIBS" }), " on the prize."),
            h("li", {}, h("b", { text: "YEET" }), " it before the bar runs out, or you drop it and you're out."),
          ),
        )
      : null,
    h("div", { class: "timer", id: "timer" }, h("div", { id: "timerFill" })),
    h("div", { class: "timerlabel" }, h("span", { id: "timerText", text: "" }), h("span", { text: "then you drop it" })),
    h("button", { class: "rip", id: "ripBtn", type: "button", onclick: rip }, h("div", { class: "fill", id: "ripFill" }), h("span", { text: "RIP A LAYER 🎀" })),
    powersOn ? powerBar(mine, pr) : null,
    h("button", { class: "btn btn-go yeet", type: "button", onclick: () => yeet("random") }, "YEET IT 🚀"),
    targets.length ? h("div", { class: "targets" }, targets.map((p) =>
      h("button", { class: `target${p.elf ? " elf" : ""}`, type: "button", onclick: () => yeet(p.pid) }, `${flag(p.cc)} ${p.name}`, h("small", { text: `${p.city}${p.elf ? ` · ${botInfo().label.toLowerCase()}` : ""}` })),
    )) : null,
    h("p", { class: "keys" }, h("kbd", { text: "Space" }), " rip  ·  ", h("kbd", { text: "Enter" }), " yeet to random", powersOn && heldCount(mine) ? ["  ·  ", h("kbd", { text: "1" }), h("kbd", { text: "2" }), h("kbd", { text: "3" }), " shield, speed, freeze"] : null),
  );
}

const heldCount = (p) => (p?.powers ? Object.values(p.powers).reduce((a, b) => a + b, 0) : 0);

// Your powers. While holding, Shield / Speed Rip / Freeze are buttons; Second Chance is automatic.
function powerBar(self, pr) {
  const pw = self?.powers;
  if (!pw) return null;
  const holding = !!pr;
  const items = Object.entries(POWERS).filter(([id]) => pw[id] > 0);
  if (!items.length) return null;
  return h("div", { class: "powers" }, items.map(([id, p]) => {
    const n = pw[id];
    const why =
      id === "second" ? "Automatic" :
      !holding ? "Use while holding" :
      id === "shield" && self.shield ? "Already up" :
      id === "freeze" && pr.frozeThisHold ? "Used this catch" : null;
    return h("button", {
      class: `power power-${id}`,
      type: "button",
      disabled: !holding || !!why,
      "data-why": why,
      title: `${p.label}: ${p.text}`,
      onclick: () => usePower(id),
    }, h("span", { class: "pe", text: p.emoji }), h("span", { class: "pl" }, h("b", { text: `${p.label}${n > 1 ? ` ×${n}` : ""}` }), h("small", { text: why ?? p.text })));
  }));
}

function usePower(id) {
  const pr = game.room?.present;
  if (!pr || pr.holderId !== game.pid) return;
  const self = me();
  if (!(self?.powers?.[id] > 0)) return toast(NOPE.no_power);
  if (id === "shield" && self.shield) return toast(NOPE.already_shielded);
  if (id === "freeze" && pr.frozeThisHold) return toast(NOPE.already_frozen);
  if (id === "speed") {
    if (game.pendingPeel) return;
    if (performance.now() < game.recvAt + (pr.peelIn ?? 0) - 60) return toast("Wait for the rip bar to fill ⚡");
    game.pendingPeel = true;
    sfx.rip();
    setTimeout(() => sfx.rip(), 90);
    popPresent();
  } else {
    sfx[id === "shield" ? "shield" : "power"]();
    flash.mine = true;
    flash(id === "shield" ? ["🛡️ Shield up", "Your next bad layer is blocked"] : ["⏸️ Time frozen", "+3 seconds"], "good", 1400);
  }
  sendAction({ t: "power", id });
}

function popPresent() {
  const bp = $("#bigpresent");
  bp?.classList.remove("pop");
  void bp?.offsetWidth;
  bp?.classList.add("pop");
}

function rip() {
  const pr = game.room?.present;
  if (!pr || pr.holderId !== game.pid || game.pendingPeel) return;
  const readyAt = game.recvAt + (pr.peelIn ?? 0);
  if (performance.now() < readyAt - 60) return;
  game.pendingPeel = true;
  sfx.rip();
  popPresent();
  sendAction({ t: "peel" });
}

function yeet(to) {
  const pr = game.room?.present;
  if (!pr || pr.holderId !== game.pid) return;
  sendAction({ t: "pass", to });
}

document.addEventListener("keydown", (e) => {
  if (e.target.closest("input, textarea, select")) return;
  const pr = game.room?.present;
  if (!pr || pr.holderId !== game.pid) return;
  if (e.code === "Space") {
    e.preventDefault();
    rip();
  } else if (e.key === "Enter") {
    e.preventDefault();
    yeet("random");
  } else if (["1", "2", "3"].includes(e.key) && game.room?.drop?.powers !== false) {
    usePower(["shield", "speed", "freeze"][Number(e.key) - 1]);
  }
});

// Animation loop: timer bar, rip cooldown, present marker motion.
function loop() {
  const tick = () => {
    const r = game.room;
    const pr = r?.present;
    if (pr && pr.holderId === game.pid && !pr.done) {
      const elapsed = performance.now() - game.recvAt;
      const left = Math.max(0, (pr.deadlineIn ?? 0) - elapsed);
      const frac = Math.min(1, left / Math.max(game.timerMax || 0, r.holdMs || 8000));
      const fill = $("#timerFill");
      if (fill) fill.style.transform = `scaleX(${frac})`;
      $("#timer")?.classList.toggle("danger", left < 2500);
      $("#you")?.classList.toggle("panic", left < 2000);
      const tt = $("#timerText");
      if (tt) tt.textContent = `${(left / 1000).toFixed(1)}s left`;
      const bp = $("#bigpresent");
      if (bp) bp.className = `bigpresent ${left < 2000 ? "shake-3" : left < 4500 ? "shake-2" : "shake-1"}${bp.classList.contains("pop") ? " pop" : ""}`;
      const peelLeft = Math.max(0, (pr.peelIn ?? 0) - elapsed);
      const rf = $("#ripFill");
      if (rf) rf.style.transform = `scaleX(${game.pendingPeel ? 1 : Math.min(1, peelLeft / (pr.peelMs || r.peelMs || 1300))})`;
      const rb = $("#ripBtn");
      if (rb) {
        rb.disabled = game.pendingPeel || peelLeft > 60;
        rb.classList.toggle("heavy", (pr.peelMs || 0) > (r.peelMs || 1300));
      }
      const sp = $(".power-speed");
      if (sp && !sp.dataset.why) sp.disabled = game.pendingPeel || peelLeft > 60;
      // Ticking clock in the last 2.5 seconds, faster at the end.
      const step = left < 1200 ? 250 : 500;
      const slot = Math.floor(left / step);
      if (left > 0 && left < 2500 && slot !== game.lastTick) {
        game.lastTick = slot;
        sfx.tick(left < 1200);
      }
    }
    else $("#you")?.classList.remove("panic");
    animatePresent();
    game.raf = requestAnimationFrame(tick);
  };
  cancelAnimationFrame(game.raf);
  game.raf = requestAnimationFrame(tick);
}

function renderDropInfo() {
  const box = $("#dropinfo");
  if (!box) return;
  const d = game.room.drop;
  if (d.kind === "demo") {
    box.replaceChildren(
      h("h3", { text: "🌍 The worldwide demo drop" }),
      h("p", { class: "muted small", style: "margin:0 0 8px", text: "Prizes here are just for fun: badges, certificates and bragging rights. Elves keep the present moving when the map is quiet." }),
      h("a", { href: "/host", text: "Want to give away real codes, vouchers or gift cards? Host a drop →" }),
    );
    return;
  }
  box.replaceChildren(
    h("h3", { text: `🎁 ${d.title}` }),
    h("p", { class: "muted small", style: "margin:0 0 8px", text: `Hosted by ${d.host} · ${d.prizesLeft ?? 0} prize${d.prizesLeft === 1 ? "" : "s"} left${d.elves ? ` · ${botInfo().plural} help, but never win` : ""}` }),
    d.upcoming?.length ? h("ul", { class: "prizelist" }, d.upcoming.map((l, i) => h("li", { title: typeOf(d.upcomingTypes?.[i]).label, text: `${typeOf(d.upcomingTypes?.[i]).emoji} ${l}` }))) : null,
  );
}

function renderFeed() {
  const ul = $("#feed");
  if (!ul) return;
  ul.replaceChildren(...game.room.feed.map((f) => h("li", { class: f.k, text: f.text })));
}

function renderWinners() {
  const ul = $("#winners");
  if (!ul) return;
  const w = game.room.winners;
  if (!w.length) return ul.replaceChildren(h("li", {}, h("span", { class: "muted", text: "Nobody yet. Could be you." })));
  ul.replaceChildren(...w.map((x) => h("li", {}, h("span", { text: `${flag(x.cc)} ${x.name}${x.elf ? ` ${botInfo().emoji}` : ""}` }), h("span", { text: x.label }))));
}

// ---------------------------------------------------------------- map

async function setupMap() {
  const svg = $("#map");
  if (!window.d3?.geoNaturalEarth1 || !window.topojson) {
    svg.replaceWith(h("div", { class: "mapfail", text: "The map couldn't load, but the game still works. Watch the panel!" }));
    return;
  }
  const projection = d3.geoNaturalEarth1().fitExtent([[10, 40], [950, 490]], { type: "Sphere" });
  const path = d3.geoPath(projection);
  const gBase = s("g");
  const gOld = s("g");
  const gTrail = s("g");
  const gPlayers = s("g");
  const gPresent = s("g", { class: "present-mark" });
  gBase.append(s("path", { class: "sphere", d: path({ type: "Sphere" }) }));
  svg.append(gBase, gOld, gTrail, gPlayers, gPresent);
  gPresent.append(s("circle", { class: "present-ring", r: 16 }), Object.assign(s("text"), { textContent: "🎁" }));
  gPresent.style.display = "none";
  game.map = { svg, projection, path, gBase, gOld, gTrail, gPlayers, gPresent, anim: null, pos: null };
  try {
    const world = await (await fetch("https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-110m.json")).json();
    if (!game.map) return;
    const land = topojson.feature(world, world.objects.countries);
    gBase.append(s("path", { class: "land", d: path(land) }));
  } catch {}
  drawPlayers();
}

function drawPlayers() {
  const m = game.map;
  const r = game.room;
  if (!m || !r) return;
  const proj = m.projection;

  // past presents
  m.gOld.replaceChildren(...(r.trail || []).map((t) => s("path", { class: "trail-old", d: m.path({ type: "LineString", coordinates: t.path.map((p) => [p.lon, p.lat]) }) })));

  // current present's journey
  const pr = r.present;
  const pts = pr?.path ?? [];
  const kids = [];
  if (pts.length > 1) kids.push(s("path", { class: "trail", d: m.path({ type: "LineString", coordinates: pts.map((p) => [p.lon, p.lat]) }) }));
  for (const p of pts) {
    if (p.kind !== "drop") continue;
    const [x, y] = proj([p.lon, p.lat]);
    kids.push(s("path", { class: "drop-x", d: `M${x - 5},${y - 5}L${x + 5},${y + 5}M${x + 5},${y - 5}L${x - 5},${y + 5}` }));
  }
  m.gTrail.replaceChildren(...kids);

  // players
  const dots = [];
  for (const p of r.players) {
    const xy = proj([p.lon, p.lat]);
    if (!xy) continue;
    const isMe = p.pid === game.pid;
    const cls = isMe ? "p-me" : p.out ? "p-out" : p.elf ? "p-elf" : "p-human";
    const g = s("g");
    const c = s("circle", { class: `p-dot ${cls}`, cx: xy[0], cy: xy[1], r: isMe ? 7 : p.elf ? 4.5 : 6 });
    const title = s("title");
    title.textContent = `${p.name} · ${p.city}${p.elf ? " (bot)" : ""}`;
    c.append(title);
    g.append(c);
    if (isMe || !p.elf) {
      const label = s("text", { class: "p-label", x: xy[0] + 9, y: xy[1] + 4 });
      label.textContent = isMe ? "you" : p.name;
      g.append(label);
    }
    // Tap a player on the map to yeet it to them.
    if (pr?.holderId === game.pid && !isMe && !p.out) {
      const hit = s("circle", { class: "p-hit", cx: xy[0], cy: xy[1], r: 14 });
      hit.addEventListener("click", () => yeet(p.pid));
      g.append(hit);
    }
    dots.push(g);
  }
  m.gPlayers.replaceChildren(...dots);

  // present marker target
  const holder = pr?.holderId ? r.players.find((p) => p.pid === pr.holderId) : null;
  const opened = pr?.done ? pts.at(-1) : null;
  const target = holder ? [holder.lon, holder.lat] : opened ? [opened.lon, opened.lat] : null;
  if (!target) {
    m.gPresent.style.display = "none";
    m.pos = null;
    return;
  }
  m.gPresent.style.display = "";
  const tid = pr.type?.id ?? "normal";
  m.gPresent.setAttribute("class", `present-mark mark-${tid}`);
  const em = m.gPresent.querySelector("text");
  if (em && em.textContent !== typeOf(tid).emoji) em.textContent = typeOf(tid).emoji;
  const key = `${pr.n}:${pr.hops}:${pr.done}`;
  if (m.key === key) return;
  m.key = key;
  if (!m.pos) {
    m.pos = target;
    m.anim = null;
  } else {
    m.anim = { from: m.pos, to: target, start: performance.now(), dur: 650, interp: d3.geoInterpolate(m.pos, target) };
  }
}

function animatePresent() {
  const m = game.map;
  if (!m?.pos) return;
  let ll = m.pos;
  if (m.anim) {
    const t = Math.min(1, (performance.now() - m.anim.start) / m.anim.dur);
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    ll = m.anim.interp(e);
    if (t >= 1) {
      m.pos = m.anim.to;
      m.anim = null;
    }
  }
  const xy = m.projection(ll);
  if (!xy) return;
  const lift = m.anim ? Math.sin(Math.PI * Math.min(1, (performance.now() - m.anim.start) / m.anim.dur)) * 30 : 0;
  m.gPresent.setAttribute("transform", `translate(${xy[0]},${xy[1] - 16 - lift})`);
}

// ---------------------------------------------------------------- prizes

function claims() {
  return store.get("dibs:claims", []);
}

function saveClaim(claim) {
  const list = claims().filter((c) => c.token !== claim.token);
  list.unshift({ token: claim.token, label: claim.prize.label, dropTitle: claim.dropTitle, at: claim.at });
  store.set("dibs:claims", list.slice(0, 50));
  updatePrizesBtn();
}

function updatePrizesBtn() {
  const n = claims().length;
  $("#myPrizesBtn").hidden = !n;
  $("#myPrizesCount").textContent = n ? `(${n})` : "";
}

function showPrize(claim, fresh) {
  const p = claim.prize;
  const body = [];
  if (p.type === "code") body.push(secret("Your code", p.code));
  if (p.type === "giftcard") {
    body.push(secret("Card number / code", p.code));
    if (p.pin) body.push(secret("PIN", p.pin));
  }
  if (p.type === "link") {
    const domain = p.domain || new URL(p.url).hostname;
    body.push(
      h("p", { class: "note" }, "This link goes to ", h("b", { text: domain }), ". Only open it if you trust that site."),
      h("div", { class: "actions" }, h("a", { class: "cta", href: p.url, target: "_blank", rel: "noopener noreferrer nofollow" }, `Open ${domain} ↗`)),
    );
  }
  if (p.type === "message") body.push(h("p", { class: "label", style: "font-size:18px", text: p.message }));
  if (p.note) body.push(h("p", { class: "note", text: p.note }));

  openModal(
    h("div", { class: "reveal" },
      h("div", { style: "font-size:64px", text: "🎉" }),
      h("h2", { text: fresh ? "DIBS! YOU GOT IT" : "Your prize" }),
      h("p", { class: "label", text: p.label }),
      ...body,
      h("p", { class: "note small", text: p.demo ? "Demo prize, just for fun." : `From ${claim.host} via "${claim.dropTitle}". It's saved under My prizes on this device.` }),
      h("div", { class: "actions" },
        h("button", { class: "btn btn-go", type: "button", onclick: async (e) => {
          e.currentTarget.disabled = true;
          const r = await shareWin({ label: p.label, city: claim.city ?? game.me?.city, layers: claim.layers, hops: claim.hops, theme: game.room?.drop?.theme });
          if (r === "downloaded") toast("Card saved. Attach it to your post 📸", 4500);
          e.currentTarget.disabled = false;
        } }, "📣 Share my win"),
        h("button", { class: "btn", type: "button", onclick: closeModal }, "Nice!"),
      ),
    ),
  );
  if (fresh) burst(260);
}

function secret(label, value) {
  return h("div", { class: "secret" },
    h("div", { style: "flex:1" }, h("small", { text: label }), h("code", { text: value })),
    h("button", { class: "btn", type: "button", onclick: () => copy(value) }, "Copy"),
  );
}

async function showMyPrizes() {
  const list = claims();
  const ul = h("div", {}, ...list.map((c) =>
    h("button", { class: "target", type: "button", style: "width:100%;margin:6px 0", onclick: async () => {
      try {
        const res = await fetch("/api/claim", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: c.token }) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        showPrize(data.claim, false);
      } catch {
        toast("Couldn't load that prize. Try again.");
      }
    } }, `🎁 ${c.label}`, h("small", { text: c.dropTitle })),
  ));
  openModal(h("div", { class: "reveal" }, h("h2", { text: "My prizes" }), ul, h("div", { class: "actions" }, h("button", { class: "btn", type: "button", onclick: closeModal }, "Close"))));
}

function openModal(content) {
  const d = $("#modal");
  $("#modalBody").replaceChildren(content);
  if (!d.open) d.showModal();
}
function closeModal() {
  $("#modal").close();
}
$("#modal").addEventListener("click", (e) => e.target === $("#modal") && closeModal());
$("#myPrizesBtn").addEventListener("click", showMyPrizes);

const muteBtn = $("#muteBtn");
const drawMute = () => {
  muteBtn.textContent = isMuted() ? "🔇" : "🔊";
  muteBtn.setAttribute("aria-label", isMuted() ? "Turn sound on" : "Turn sound off");
};
muteBtn.addEventListener("click", () => {
  setMuted(!isMuted());
  drawMute();
  if (!isMuted()) sfx.catch();
});
drawMute();

$("#reportBtn").addEventListener("click", async () => {
  const reason = prompt("What's wrong with this drop? (scam, offensive, fake prizes…)");
  if (!reason?.trim()) return;
  const res = await fetch("/api/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dropId: game.dropId, reason }) });
  toast(res.ok ? "Thanks. We'll look at it." : "Couldn't send the report. Try again later.");
});

// ---------------------------------------------------------------- host admin panel

async function loadAdmin(action) {
  const box = $("#admin");
  if (!box) return;
  try {
    const res = await fetch(`/api/drops/${game.dropId}/admin${action ? `/${action}` : ""}`, { method: action ? "POST" : "GET", headers: { "x-admin-key": game.adminKey } });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "error");
    const share = `${location.origin}/d/${game.dropId}`;
    box.replaceChildren(
      h("h3", { text: "🔑 Host controls" }),
      h("div", { class: "copyrow" }, h("input", { type: "text", readonly: true, value: share, "aria-label": "Player link" }), h("button", { class: "btn", type: "button", onclick: () => copy(share, "Player link copied") }, "Copy")),
      h("div", { class: "stats", style: "margin:0 0 10px" },
        data.status === "live" ? h("button", { class: "btn", type: "button", onclick: () => loadAdmin("pause") }, "⏸ Pause") : null,
        data.status === "paused" ? h("button", { class: "btn", type: "button", onclick: () => loadAdmin("resume") }, "▶️ Resume") : null,
        data.status !== "ended" ? h("button", { class: "btn", type: "button", onclick: () => confirm("End this drop now? Unopened prizes stay unclaimed.") && loadAdmin("end") }, "🏁 End drop") : null,
        h("button", { class: "btn", type: "button", onclick: () => loadAdmin() }, "↻"),
      ),
      h("ul", { class: "winners" }, data.prizes.map((p) => h("li", {}, h("span", { text: `${p.claimed ? "✅" : typeOf(p.presentType).emoji} ${p.label}` }), h("span", { text: p.claimed ? "claimed" : "waiting" })))),
    );
  } catch (e) {
    box.replaceChildren(h("h3", { text: "🔑 Host controls" }), h("p", { class: "err", text: e.message === "Wrong host key." ? "That host link isn't right. Use the exact link you got when you made the drop." : "Couldn't load host controls." }));
  }
}

// ---------------------------------------------------------------- host a drop

const TYPES = [
  ["code", "Redeem code"],
  ["giftcard", "Gift card (code + PIN)"],
  ["link", "Voucher link"],
  ["message", "Message or perk"],
];

function renderHost() {
  const app = $("#app");
  const rows = h("div", {});
  const err = h("p", { class: "err" });
  const title = h("input", { type: "text", maxlength: "60", placeholder: "Holiday giveaway for our community" });
  const host = h("input", { type: "text", maxlength: "24", placeholder: "Your name or brand" });
  const elves = h("input", { type: "checkbox", checked: true });
  const powers = h("input", { type: "checkbox", checked: true });
  let theme = new Date().getUTCMonth() === 11 ? "holiday" : "classic";
  const THEME_CARDS = [
    ["holiday", "🧝", "Holiday", "Elves, snow, red and gold"],
    ["classic", "📦", "Classic", "Couriers, clean and neutral"],
    ["party", "🎈", "Party", "Party bots, loud and bright"],
  ];
  const themePicker = h("div", { class: "themes", role: "radiogroup", "aria-label": "Theme" });
  const drawThemes = () => {
    document.body.dataset.theme = theme;
    themePicker.replaceChildren(...THEME_CARDS.map(([id, emoji, name, desc]) =>
      h("button", { type: "button", role: "radio", "aria-checked": String(theme === id), class: `themecard${theme === id ? " on" : ""}`, onclick: () => ((theme = id), drawThemes()) },
        h("span", { class: "themeemoji", text: emoji }), h("b", { text: name }), h("small", { text: desc })),
    ));
  };
  drawThemes();

  const addRow = (preset = {}) => {
    const type = h("select", {}, TYPES.map(([v, l]) => h("option", { value: v, text: l, selected: preset.type === v })));
    const label = h("input", { type: "text", maxlength: "60", placeholder: "What players see, e.g. $10 gift card", value: preset.label || "" });
    let ptype = preset.presentType || "normal";
    const typePick = h("div", { class: "typepick", role: "radiogroup", "aria-label": "Present type" });
    const typeHelp = h("small", {});
    const drawType = () => {
      typePick.replaceChildren(...Object.entries(PRESENT_TYPES).map(([id, t]) =>
        h("button", { type: "button", role: "radio", "aria-checked": String(ptype === id), class: ptype === id ? "on" : "", title: t.blurb, onclick: () => ((ptype = id), drawType()) },
          h("span", { text: t.emoji }), id === "normal" ? "Normal" : t.label.split(" ")[0])));
      typeHelp.textContent = PRESENT_TYPES[ptype].blurb;
    };
    drawType();
    const fields = h("div", {});
    const row = h("div", { class: "prizerow" });
    const draw = () => {
      const t = type.value;
      const f = [];
      if (t === "code") f.push(field("Code", h("input", { type: "text", maxlength: "200", "data-k": "code", placeholder: "ABCD-EFGH-1234", value: preset.code || "" })));
      if (t === "giftcard") f.push(h("div", { class: "row2" }, field("Card number / code", h("input", { type: "text", maxlength: "200", "data-k": "code", value: preset.code || "" })), field("PIN (optional)", h("input", { type: "text", maxlength: "40", "data-k": "pin" }))));
      if (t === "link") f.push(field("Redeem link (https)", h("input", { type: "url", maxlength: "500", "data-k": "url", placeholder: "https://…" })));
      if (t === "message") f.push(field("Message", h("textarea", { rows: "2", maxlength: "500", "data-k": "message", placeholder: "DM us this message for a free month" })));
      f.push(field("How to redeem (optional)", h("input", { type: "text", maxlength: "200", "data-k": "note", placeholder: "Redeem at checkout before Jan 31" })));
      fields.replaceChildren(...f);
    };
    type.addEventListener("change", draw);
    draw();
    row.append(
      h("div", { class: "head" }, h("span", { class: "num" }), h("button", { class: "linkish", type: "button", onclick: () => (row.remove(), renumber()) }, "remove")),
      h("div", { class: "row2" }, field("Type", type), field("Prize name", label)),
      fields,
      h("div", { class: "field" }, h("span", { text: "Wrapped as" }), typePick, typeHelp),
    );
    row.read = () => {
      const out = { type: type.value, label: label.value, presentType: ptype };
      for (const el of fields.querySelectorAll("[data-k]")) out[el.dataset.k] = el.value;
      return out;
    };
    rows.append(row);
    renumber();
  };
  const renumber = () => [...rows.children].forEach((r, i) => (r.querySelector(".num").textContent = `🎁 Present ${i + 1}`));

  const bulkLabel = h("input", { type: "text", maxlength: "60", placeholder: "e.g. 1 month premium" });
  const bulkCodes = h("textarea", { rows: "4", placeholder: "One code per line" });
  const addBulk = () => {
    const codes = bulkCodes.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    if (!bulkLabel.value.trim() || !codes.length) return toast("Add a prize name and at least one code.");
    for (const code of codes) addRow({ type: "code", label: bulkLabel.value.trim(), code });
    bulkCodes.value = "";
    toast(`Added ${codes.length} present${codes.length === 1 ? "" : "s"}`);
  };

  const result = h("div", {});
  const create = async (e) => {
    e.preventDefault();
    err.textContent = "";
    const prizes = [...rows.children].map((r) => r.read());
    const btn = e.submitter;
    if (btn) btn.disabled = true;
    try {
      const res = await fetch("/api/drops", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: title.value, host: host.value, elves: elves.checked, powers: powers.checked, theme, prizes }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Something went wrong.");
      const play = `${location.origin}/d/${data.id}`;
      const admin = `${play}#admin=${data.adminKey}`;
      form.hidden = true;
      result.replaceChildren(
        h("div", { class: "card" },
          h("h2", { text: "🎉 Your drop is live" }),
          h("p", { class: "muted", text: "Share the player link anywhere: X, Discord, your newsletter. The first present drops as soon as someone joins." }),
          h("b", { text: "Player link" }),
          h("div", { class: "copyrow" }, h("input", { type: "text", readonly: true, value: play }), h("button", { class: "btn", type: "button", onclick: () => copy(play, "Player link copied") }, "Copy")),
          h("b", { text: "Your host link (keep it secret)" }),
          h("div", { class: "copyrow" }, h("input", { type: "text", readonly: true, value: admin }), h("button", { class: "btn", type: "button", onclick: () => copy(admin, "Host link copied") }, "Copy")),
          h("p", { class: "warnbox", text: "Save the host link now. It's the only way to pause or end your drop, and we can't send it to you again." }),
          h("div", { class: "stats" }, h("a", { class: "cta", href: `/d/${data.id}#admin=${data.adminKey}` }, "Open my drop →")),
        ),
      );
      window.scrollTo(0, 0);
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  const form = h("form", { class: "hostgrid", onsubmit: create },
    h("div", {},
      h("div", { class: "card" },
        h("h2", { text: "Host a drop" }),
        h("p", { class: "muted", text: "Load your prizes, share one link, and watch your community pass presents around the world. Whoever rips the last layer of a present gets the prize inside, privately." }),
        field("Drop title", title),
        field("Hosted by", host),
        h("span", { class: "field" }, h("span", { text: "Theme" }), themePicker),
        h("label", { class: "check" }, elves, h("span", {}, "Bring the bots", h("br"), h("small", { class: "muted", text: "Themed bots that keep the present moving when few people are online. They're labelled as bots and never win a real prize." }))),
        h("label", { class: "check" }, powers, h("span", {}, "Powers on", h("br"), h("small", { class: "muted", text: "Players earn Shield, Speed Rip, Freeze and Second Chance by passing well. Nobody can buy them." }))),
      ),
      h("div", { class: "card" }, h("h3", { text: "Presents" }), rows, h("button", { class: "btn", type: "button", onclick: () => addRow() }, "+ Add a present")),
    ),
    h("div", { class: "panel" },
      h("div", { class: "card" },
        h("h3", { text: "Got a pile of codes?" }),
        field("Prize name", bulkLabel),
        field("Codes", bulkCodes),
        h("button", { class: "btn", type: "button", onclick: addBulk }, "Add them all"),
      ),
      h("div", { class: "card" },
        h("h3", { text: "How prizes stay safe" }),
        h("ul", { class: "small muted", style: "padding-left:18px;margin:0" },
          h("li", { text: "Codes stay on the server until someone wins. Players never see them early." }),
          h("li", { text: "Each prize goes to exactly one winner, once." }),
          h("li", { text: "Links show their domain before anyone opens them." }),
          h("li", { text: "Only you can add prizes. Players can't put anything in." }),
        ),
      ),
      h("div", { class: "card" }, err, h("button", { class: "btn btn-go", type: "submit", style: "width:100%;font-size:20px" }, "🚀 Launch my drop"), h("p", { class: "small muted", text: "Only give away things you own and are allowed to give. Max 50 presents." })),
    ),
  );
  addRow();
  app.replaceChildren(result, form);
}

function field(label, input) {
  return h("label", { class: "field" }, h("span", { text: label }), input);
}

// ---------------------------------------------------------------- how it works

function renderHow() {
  $("#app").replaceChildren(
    h("article", { class: "prose" },
      h("h1", { text: "How DIBS! works" }),
      h("h2", { text: "The game" }),
      h("ol", {},
        h("li", { text: "A present drops onto the map and lands on someone." }),
        h("li", { text: "When it's yours, you have 8 seconds. Each tap of RIP tears off one layer (one rip every 1.3 seconds)." }),
        h("li", { text: "Nobody knows how many layers a present has (5 to 16, depending on the kind of present). Whoever rips the last one calls DIBS and gets the prize inside." }),
        h("li", { text: "Yeet it on before your 8 seconds are up, to anyone on the map or to someone random. You can't pass it straight back." }),
        h("li", { text: "Run out of time and you drop it: you're out until the next present, and your streak resets." }),
      ),
      h("p", { text: "So every catch is a gamble: rip one more layer and maybe win, or yeet it now and stay safe." }),
      h("h2", { text: "Every layer is a surprise" }),
      h("p", { text: "Layers are hidden until you rip them. The server picks them, so nobody can peek." }),
      h("ul", {}, Object.entries(EFFECTS).filter(([id]) => id !== "prize").map(([, e]) => h("li", {}, h("b", { text: `${e.emoji} ${e.label.replace("!", "")}: ` }), e.text))),
      h("p", { text: "Bombs never sit in the first two layers, and every present has a cap on how many it can hide." }),
      h("h2", { text: "Four kinds of present" }),
      h("p", { text: "You can see what kind of present it is before you touch it. Hosts choose one for each prize." }),
      h("ul", {}, Object.values(PRESENT_TYPES).map((t) => h("li", {}, h("b", { text: `${t.emoji} ${t.label}: ` }), t.blurb))),
      h("h2", { text: "Powers" }),
      h("p", { text: "Make 3 clean passes in a row and you earn a random power (you can hold 2). They can't be bought, and the server checks every use." }),
      h("ul", {}, Object.values(POWERS).map((p) => h("li", {}, h("b", { text: `${p.emoji} ${p.label}: ` }), p.text))),
      h("h2", { text: "🌍 Around the World" }),
      h("p", { text: "Every time the present crosses into a new continent, country or city, the meter fills. Fill it and the whole room gets a World Tour: a free power for everyone online and 3 extra seconds on every catch for 30 seconds. In the demo, the next present is Golden. It never decides who wins; it just makes the round better for everyone. It only uses country and city, never exact locations, and hidden players don't count." }),
      h("h2", { text: "Hosting a drop" }),
      h("p", { text: "Anyone can host a drop: a brand giving codes to its community, a creator giving away vouchers, a team doing a holiday swap. Load redeem codes, gift cards (code and PIN), voucher links or messages, then share the link. Prizes stay on the server until someone wins, and each one goes to exactly one person." }),
      h("h2", { text: "Why it runs on Netlify Server" }),
      h("ul", {},
        h("li", { text: "One long-lived Node.js process holds every live drop in memory: who's online, who holds the present, every layer, every timer. That's what makes it one shared world instead of a page that polls." }),
        h("li", { text: "Every catch, rip, yeet and drop is pushed to every player at once over WebSockets." }),
        h("li", { text: "The server decides the timers and the hidden layer count, so nobody can cheat from the browser." }),
        h("li", { text: "Netlify's geo data puts each player on the map at their city, with no location prompt." }),
        h("li", { text: "Drops, prizes and claims are saved in Netlify Blobs, so a server restart doesn't lose anyone's prize." }),
      ),
      h("p", {}, h("a", { class: "cta", href: "/" }, "🎁 Play now")),
    ),
  );
}

// ---------------------------------------------------------------- confetti

function burst(n = 120) {
  const c = $("#confetti");
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const ctx = c.getContext("2d");
  c.width = innerWidth * devicePixelRatio;
  c.height = innerHeight * devicePixelRatio;
  ctx.scale(devicePixelRatio, devicePixelRatio);
  const colors = ["#ff3b5c", "#ffcc33", "#2ee59d", "#5cc8ff", "#ffffff"];
  const parts = Array.from({ length: n }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * 200,
    y: innerHeight / 3,
    vx: (Math.random() - 0.5) * 14,
    vy: -Math.random() * 14 - 4,
    r: Math.random() * 6 + 3,
    c: colors[(Math.random() * colors.length) | 0],
    a: Math.random() * Math.PI,
  }));
  const start = performance.now();
  const frame = (t) => {
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    for (const p of parts) {
      p.vy += 0.45;
      p.x += p.vx;
      p.y += p.vy;
      p.a += 0.2;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.a);
      ctx.fillStyle = p.c;
      ctx.fillRect(-p.r / 2, -p.r / 2, p.r, p.r * 1.6);
      ctx.restore();
    }
    if (t - start < 2200) requestAnimationFrame(frame);
    else ctx.clearRect(0, 0, innerWidth, innerHeight);
  };
  requestAnimationFrame(frame);
}

updatePrizesBtn();
route();
