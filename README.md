# DIBS! 🎁

**Pass the present. Don't drop it. Call DIBS on the last layer.**

DIBS! is a live, worldwide gift drop. One present travels the map between everyone who's online. When it lands on you, you have 8 seconds: rip layers off it, then yeet it to someone else before your timer runs out. Nobody knows how many layers a present has. Whoever rips the last one calls DIBS and gets the prize inside.

Anyone can **host a drop**: load redeem codes, gift cards (code + PIN), voucher links or messages, share one link, and watch your community pass presents around the world. Prizes stay on the server until someone wins, and each goes to exactly one person.

Built for **Netlify Unwrapped 2026, Week 1 (Gifting or games)**, on **Netlify Server**.

## What makes each catch a gamble

- **Hidden layers.** Every layer is secretly Plain 🎀, Sticky 🍯 (−2s), Slippery 🧈 (flies to someone else), Heavy 🪨 (next rip is twice as slow), Golden ✨ (+3s) or Explosive 💥 (you're out). The server picks them; bombs never sit in the first two layers and each present has a cap.
- **Present types.** Normal 🎁, Mystery ❓, Golden 🌟 and Cursed 💀, each with its own layer mix and size. Players see the type before they touch it; hosts pick one per prize.
- **Powers.** 3 clean passes in a row earn a random power (hold up to 2): Shield 🛡️, Speed Rip ⚡, Time Freeze ⏸️, Second Chance 💖. Not for sale; every use is checked on the server. Hosts can turn them off.
- **Around the World.** Passing the present into new continents, countries and cities fills a meter for the whole room. A full meter is a World Tour: a free power for everyone online and +3s holds for 30 seconds. It uses country and city only, bots count a third, and hidden players count for nothing.

## How it uses Netlify Server

- **One shared world in memory.** A single long-lived Node.js process holds every live drop: who's online, who holds the present, the hidden layer count, every timer.
- **WebSockets.** Every catch, rip, yeet and drop is pushed to every player at once.
- **Server-authoritative.** The 8-second timer, the rip cooldown and the hidden layer count live on the server, so the browser can't cheat.
- **Geo.** Netlify's geo data places each player at their city on the map, with no location prompt (coordinates are jittered; we never store exact location).
- **Netlify Blobs.** Drops, prizes and claims are persisted, so a restart doesn't lose anyone's prize. Prize codes never leave the server until they're won.
- **Lifecycle.** On shutdown the server saves every drop and the round in play (present, layers, meter, powers) and tells clients to reconnect (close code 1012). After a restart the present comes back where it was.

Elves (clearly labelled bots) keep the present moving when the map is quiet. In hosted drops, elves never win a real prize.

## Run it

Requires Node 24+.

```bash
npm install
npm run dev      # netlify dev (Netlify CLI 27.17+)
npm run local    # quick local run without the Netlify CLI, on :8888
npm test         # 44 tests: every layer, power, present type, the meter, races, reconnects, restarts
```

## Layout

- `netlify/server/index.mjs`: the Netlify Server entry (HTTP + WebSocket upgrade, shutdown hook)
- `netlify/server/room.mjs`: the game: presents, rips, passes, drops, powers, elves, wins, restart recovery
- `netlify/server/layers.mjs`, `presents.mjs`, `powers.mjs`, `world.mjs`: layer effects, present types, powers, the Around the World meter
- `netlify/server/hub.mjs`: rooms and WebSocket players
- `netlify/server/http.mjs`: API: create drop, host controls, claims, reports
- `netlify/server/store.mjs`: Netlify Blobs
- `public/`: the app (no build step)
