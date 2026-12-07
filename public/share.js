// "I called DIBS!" share card, drawn on a canvas so it works with no server rendering.

const SITE = "getdibs.netlify.app";

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function fit(g, text, max, size, font, weight = "") {
  let s = size;
  g.font = `${weight} ${s}px ${font}`;
  while (g.measureText(text).width > max && s > 20) {
    s -= 2;
    g.font = `${weight} ${s}px ${font}`;
  }
  return s;
}

export async function drawWinCard({ label, city, layers, hops, theme = "holiday" }) {
  try {
    await Promise.all([document.fonts.load('100px "Lilita One"'), document.fonts.load('800 40px "Nunito"')]);
  } catch {}
  const W = 1200;
  const H = 630;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d");

  const bg = g.createRadialGradient(900, -100, 50, 700, 200, 900);
  bg.addColorStop(0, "#2b3a8f");
  bg.addColorStop(1, "#0b1030");
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);

  // confetti
  const colors = ["#ff3b5c", "#ffcc33", "#2ee59d", "#5cc8ff", "#ffffff"];
  let seed = (label.length * 97 + (layers || 7) * 13) % 1000;
  const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  for (let i = 0; i < 70; i++) {
    g.save();
    g.translate(rnd() * W, rnd() * H);
    g.rotate(rnd() * Math.PI);
    g.fillStyle = colors[(rnd() * colors.length) | 0];
    g.globalAlpha = 0.55;
    g.fillRect(-5, -9, 10, 18);
    g.restore();
  }
  g.globalAlpha = 1;

  roundRect(g, 50, 50, W - 100, H - 100, 36);
  g.fillStyle = "rgba(21, 29, 77, 0.88)";
  g.fill();
  g.lineWidth = 6;
  g.strokeStyle = "#ffcc33";
  g.stroke();

  g.font = "190px serif";
  g.textBaseline = "middle";
  g.fillText(theme === "party" ? "🎈" : "🎁", 110, 300);

  g.textBaseline = "alphabetic";
  g.fillStyle = "#ffcc33";
  fit(g, "I CALLED DIBS!", 700, 104, '"Lilita One", sans-serif');
  g.fillText("I CALLED DIBS!", 360, 230);

  g.fillStyle = "#ffffff";
  fit(g, label, 720, 58, '"Lilita One", sans-serif');
  g.fillText(label, 360, 315);

  g.fillStyle = "#a2abd6";
  const line = `Ripped the last of ${layers ?? "?"} layers in ${city || "somewhere"} after ${hops ?? "?"} catches`;
  fit(g, line, 720, 34, '"Nunito", sans-serif', "800");
  g.fillText(line, 360, 375);

  g.fillStyle = "#ff3b5c";
  roundRect(g, 360, 430, 420, 70, 18);
  g.fill();
  g.fillStyle = "#ffffff";
  g.font = '800 34px "Nunito", sans-serif';
  g.fillText(SITE, 384, 476);

  g.fillStyle = "#a2abd6";
  g.font = '800 26px "Nunito", sans-serif';
  g.fillText("Pass the present. Don't drop it.", 362, 545);

  return new Promise((r) => c.toBlob(r, "image/png"));
}

export async function shareWin(info) {
  const text = `I just called DIBS on "${info.label}" 🎁 Ripped the last of ${info.layers ?? "?"} layers. Catch the present before it drops:`;
  const url = `https://${SITE}`;
  const blob = await drawWinCard(info);
  const file = blob ? new File([blob], "dibs-win.png", { type: "image/png" }) : null;
  if (file && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], text: `${text} ${url}` });
      return "shared";
    } catch (e) {
      if (e?.name === "AbortError") return "cancelled";
    }
  }
  if (blob) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "dibs-win.png";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  window.open(`https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`, "_blank", "noopener");
  return "downloaded";
}
