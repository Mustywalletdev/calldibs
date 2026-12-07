// Cities the elves live in (and the fallback for local runs without geo data).
export const CITIES = [
  { city: "Rovaniemi", cc: "FI", lat: 66.5, lon: 25.73 },
  { city: "Lagos", cc: "NG", lat: 6.52, lon: 3.38 },
  { city: "Tokyo", cc: "JP", lat: 35.68, lon: 139.69 },
  { city: "São Paulo", cc: "BR", lat: -23.55, lon: -46.63 },
  { city: "Toronto", cc: "CA", lat: 43.65, lon: -79.38 },
  { city: "Nairobi", cc: "KE", lat: -1.29, lon: 36.82 },
  { city: "Mumbai", cc: "IN", lat: 19.08, lon: 72.88 },
  { city: "Sydney", cc: "AU", lat: -33.87, lon: 151.21 },
  { city: "Berlin", cc: "DE", lat: 52.52, lon: 13.4 },
  { city: "Mexico City", cc: "MX", lat: 19.43, lon: -99.13 },
  { city: "Seoul", cc: "KR", lat: 37.57, lon: 126.98 },
  { city: "Cape Town", cc: "ZA", lat: -33.92, lon: 18.42 },
  { city: "Reykjavík", cc: "IS", lat: 64.15, lon: -21.94 },
  { city: "San Francisco", cc: "US", lat: 37.77, lon: -122.42 },
  { city: "Buenos Aires", cc: "AR", lat: -34.6, lon: -58.38 },
  { city: "Jakarta", cc: "ID", lat: -6.21, lon: 106.85 },
  { city: "Cairo", cc: "EG", lat: 30.04, lon: 31.24 },
  { city: "London", cc: "GB", lat: 51.51, lon: -0.13 },
  { city: "Accra", cc: "GH", lat: 5.6, lon: -0.19 },
  { city: "Manila", cc: "PH", lat: 14.6, lon: 120.98 },
];

// The bots that keep a quiet map moving. Hosts pick the theme; the demo drop is Holiday.
export const THEMES = {
  holiday: {
    label: "Elf",
    plural: "elves",
    emoji: "🧝",
    names: ["Pip", "Jingle", "Tinsel", "Sprout", "Nutmeg", "Bramble", "Clove", "Holly", "Figgy", "Pudding", "Sleet", "Biscuit", "Twinkle", "Marzipan", "Snickerdoodle", "Gumdrop"],
  },
  classic: {
    label: "Courier",
    plural: "couriers",
    emoji: "📦",
    names: ["Dash", "Parcel", "Swift", "Rocket", "Zip", "Bolt", "Comet", "Scout", "Ace", "Jet", "Nova", "Pixel", "Sprint", "Relay", "Hopper", "Express"],
  },
  party: {
    label: "Party bot",
    plural: "party bots",
    emoji: "🎈",
    names: ["Confetti", "Disco", "Sparkle", "Bubbles", "Glitter", "Boom", "Fizz", "Groove", "Neon", "Popcorn", "Streamer", "Funk", "Bop", "Jelly", "Zappy", "Twirl"],
  },
};

export function defaultTheme(date = new Date()) {
  return date.getUTCMonth() === 11 ? "holiday" : "classic";
}

export function themeOf(name) {
  return THEMES[name] ?? THEMES.holiday;
}
