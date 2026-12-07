// Around the World: every handoff to a new place fills a shared meter for the drop.
// Uses only country codes and city names (already coarse), never coordinates.

const LISTS = {
  AF: "DZ AO BJ BW BF BI CM CV CF TD KM CG CD CI DJ EG GQ ER SZ ET GA GM GH GN GW KE LS LR LY MG MW ML MR MU YT MA MZ NA NE NG RE RW SH ST SN SC SL SO ZA SS SD TZ TG TN UG EH ZM ZW",
  AS: "AF AM AZ BH BD BT BN KH CN CY GE HK IN ID IR IQ IL JP JO KZ KW KG LA LB MO MY MV MN MM NP KP OM PK PS PH QA SA SG KR LK SY TW TJ TH TL TR TM AE UZ VN YE",
  EU: "AL AD AT BY BE BA BG HR CZ DK EE FO FI FR DE GI GR GG HU IS IE IM IT JE XK LV LI LT LU MT MD MC ME NL MK NO PL PT RO RU SM RS SK SI ES SE CH UA GB VA AX",
  NA: "AI AG AW BS BB BZ BM BQ VG CA KY CR CU CW DM DO SV GL GD GP GT HT HN JM MQ MX MS NI PA PR BL KN LC MF PM VC SX TT TC US VI",
  SA: "AR BO BR CL CO EC FK GF GY PY PE SR UY VE",
  OC: "AS AU CK FJ PF GU KI MH FM NR NC NZ NU NF MP PW PG PN WS SB TK TO TV UM VU WF",
};

const CONTINENT = new Map();
for (const [c, list] of Object.entries(LISTS)) for (const cc of list.split(" ")) CONTINENT.set(cc, c);

export const CONTINENTS = ["AF", "AS", "EU", "NA", "SA", "OC"];
export const TOUR_POINTS = 100;
export const BOOST_MS = 30000;
export const BOOST_HOLD_MS = 3000;

export function continentOf(cc) {
  return CONTINENT.get(cc) ?? null;
}

export function newWorld() {
  return { points: 0, continents: [], countries: [], cities: [], tours: 0, boostUntil: 0 };
}

// Score one handoff. Returns points added (before the tour check).
// New continent +20, new country +10, new city +4, any other international hop +1.
// Bots count a third, so a quiet room still sees it move but real people fill it.
export function scoreHandoff(world, from, to) {
  if (!to || to.hidden || !to.cc) return 0;
  const cont = continentOf(to.cc);
  const cityKey = `${to.cc}:${to.city}`;
  let pts = 0;
  if (cont && !world.continents.includes(cont)) {
    world.continents.push(cont);
    pts += 20;
  }
  if (!world.countries.includes(to.cc)) {
    world.countries.push(to.cc);
    pts += 10;
  }
  if (!world.cities.includes(cityKey)) {
    world.cities.push(cityKey);
    if (world.cities.length > 200) world.cities.shift();
    pts += 4;
  }
  if (!pts && from?.cc && from.cc !== to.cc) pts = 1;
  if (to.elf) pts = pts / 3;
  world.points = Math.min(TOUR_POINTS, world.points + pts);
  return pts;
}

export function tourComplete(world) {
  return world.points >= TOUR_POINTS;
}

export function startNextTour(world, now) {
  world.tours++;
  world.points = 0;
  world.continents = [];
  world.countries = [];
  world.cities = [];
  world.boostUntil = now + BOOST_MS;
}

export function publicWorld(world, now) {
  return {
    points: Math.round(world.points),
    goal: TOUR_POINTS,
    continents: world.continents,
    countries: world.countries.length,
    tours: world.tours,
    boostIn: Math.max(0, world.boostUntil - now),
  };
}
