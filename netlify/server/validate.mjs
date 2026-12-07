// Input checks for everything people type: names, drops and prizes.
// The browser always renders these as text (never HTML), so this is about junk and size.

const BLOCKED = ["fuck", "shit", "cunt", "nigg", "fag", "rape", "porn", "nazi", "hitler", "kys"];

export function cleanText(value, max) {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function isRude(value) {
  const v = String(value || "").toLowerCase().replace(/[^a-z]/g, "");
  return BLOCKED.some((w) => v.includes(w));
}

export function cleanName(value) {
  const name = cleanText(value, 16).replace(/[^\p{L}\p{N} ._-]/gu, "").trim();
  if (!name || isRude(name)) return "";
  return name;
}

const PRIZE_TYPES = new Set(["code", "giftcard", "link", "message"]);

// Returns { prize } or { error }.
export function cleanPrize(input, index) {
  const where = `Prize ${index + 1}`;
  if (!input || typeof input !== "object") return { error: `${where}: missing.` };
  const type = PRIZE_TYPES.has(input.type) ? input.type : null;
  if (!type) return { error: `${where}: pick a prize type.` };

  const label = cleanText(input.label, 60);
  if (!label) return { error: `${where}: give it a name people will see, like "$10 gift card".` };
  if (isRude(label)) return { error: `${where}: that name isn't allowed.` };

  const presentType = ["normal", "mystery", "cursed", "golden"].includes(input.presentType) ? input.presentType : "normal";
  const prize = { type, label, note: cleanText(input.note, 200), presentType };

  if (type === "code") {
    prize.code = cleanText(input.code, 200);
    if (!prize.code) return { error: `${where}: add the code.` };
  } else if (type === "giftcard") {
    prize.code = cleanText(input.code, 200);
    prize.pin = cleanText(input.pin, 40);
    if (!prize.code) return { error: `${where}: add the card number or code.` };
  } else if (type === "link") {
    const raw = cleanText(input.url, 500);
    let url;
    try {
      url = new URL(raw);
    } catch {
      return { error: `${where}: that link isn't a valid URL.` };
    }
    if (url.protocol !== "https:") return { error: `${where}: links must start with https://` };
    if (url.username || url.password) return { error: `${where}: links can't contain a username or password.` };
    prize.url = url.toString();
    prize.domain = url.hostname;
  } else if (type === "message") {
    prize.message = cleanText(input.message, 500);
    if (!prize.message) return { error: `${where}: write the message.` };
    if (isRude(prize.message)) return { error: `${where}: that message isn't allowed.` };
  }
  return { prize };
}

export function cleanDrop(body) {
  const title = cleanText(body?.title, 60);
  const host = cleanName(body?.host) || cleanText(body?.host, 24);
  if (!title) return { error: "Give your drop a title." };
  if (isRude(title) || isRude(host)) return { error: "That title or host name isn't allowed." };
  if (!host) return { error: "Add a host name so players know who the prizes are from." };
  const list = Array.isArray(body?.prizes) ? body.prizes : [];
  if (list.length < 1) return { error: "Add at least one prize." };
  if (list.length > 50) return { error: "50 prizes max per drop." };
  const prizes = [];
  for (let i = 0; i < list.length; i++) {
    const { prize, error } = cleanPrize(list[i], i);
    if (error) return { error };
    prizes.push(prize);
  }
  const theme = ["holiday", "classic", "party"].includes(body?.theme) ? body.theme : null;
  return { drop: { title, host, elves: body?.elves !== false, powers: body?.powers !== false, theme, prizes } };
}
