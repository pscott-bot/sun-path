import { getPosition, getTimes, getMoonPosition, getMoonIllumination, getMoonTimes } from './assets/suncalc.js';

/* ---------- Places ---------- */
const DEVICE_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
// TV mode (?tv): a live, hands-off view of the sun right now, for Google TV
const TV = new URLSearchParams(location.search).has('tv');

const PRESETS = [
  { id: 'dublin', name: 'Dublin', lat: 53.35, lon: -6.26, tz: 'Europe/Dublin' },
  { id: 'london', name: 'London', lat: 51.51, lon: -0.13, tz: 'Europe/London' },
  { id: 'reykjavik', name: 'Reykjavík', lat: 64.15, lon: -21.94, tz: 'Atlantic/Reykjavik' },
  { id: 'tromso', name: 'Tromsø', lat: 69.65, lon: 18.96, tz: 'Europe/Oslo' },
  { id: 'svalbard', name: 'Longyearbyen, Svalbard', lat: 78.22, lon: 15.65, tz: 'Arctic/Longyearbyen' },
  { id: 'newyork', name: 'New York', lat: 40.71, lon: -74.01, tz: 'America/New_York' },
  { id: 'losangeles', name: 'Los Angeles', lat: 34.05, lon: -118.24, tz: 'America/Los_Angeles' },
  { id: 'quito', name: 'Quito (equator)', lat: -0.18, lon: -78.47, tz: 'America/Guayaquil' },
  { id: 'singapore', name: 'Singapore', lat: 1.35, lon: 103.82, tz: 'Asia/Singapore' },
  { id: 'capetown', name: 'Cape Town', lat: -33.92, lon: 18.42, tz: 'Africa/Johannesburg' },
  { id: 'sydney', name: 'Sydney', lat: -33.87, lon: 151.21, tz: 'Australia/Sydney' },
];

/* ---------- Time-zone helpers (all maths is in UTC ms) ---------- */
const partsFmts = new Map();
function tzParts(ms, tz) {
  if (!partsFmts.has(tz)) {
    partsFmts.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    }));
  }
  const o = {};
  for (const p of partsFmts.get(tz).formatToParts(ms)) if (p.type !== 'literal') o[p.type] = +p.value;
  return { y: o.year, m: o.month - 1, d: o.day, h: o.hour % 24, min: o.minute, s: o.second };
}
/* Minutes the zone is ahead of UTC at instant ms. */
function tzOffset(ms, tz) {
  const p = tzParts(ms, tz);
  return Math.round((Date.UTC(p.y, p.m, p.d, p.h, p.min, p.s) - Math.floor(ms / 1000) * 1000) / 60000);
}
/* UTC ms for a wall-clock date + minutes-after-midnight in a zone. */
function zonedToUtc(y, m, d, minutes, tz) {
  const guess = Date.UTC(y, m, d, 0, minutes);
  const first = guess - tzOffset(guess, tz) * 60000;
  return guess - tzOffset(first, tz) * 60000;
}

const timeFmts = new Map();
function fmtTime(ms, tz) {
  if (!timeFmts.has(tz)) {
    timeFmts.set(tz, new Intl.DateTimeFormat(undefined, { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
  }
  return timeFmts.get(tz).format(ms);
}
function fmtDate(ms, tz) {
  return new Intl.DateTimeFormat(undefined, { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(ms);
}
function fmtDuration(ms) {
  const mins = Math.round(ms / 60000);
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
}
function fmtDiff(ms) {
  const s = Math.round(ms / 1000);
  if (s === 0) return 'same as yesterday';
  const a = Math.abs(s);
  const txt = a >= 60 ? `${Math.floor(a / 60)}m ${String(a % 60).padStart(2, '0')}s` : `${a}s`;
  return `${s > 0 ? '+' : '−'}${txt} on yesterday`;
}

const COMPASS16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const compass = (az) => COMPASS16[Math.round(az / 22.5) % 16];
const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const daysInYear = (y) => (isLeap(y) ? 366 : 365);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/* ---------- State ---------- */
const $ = (id) => document.getElementById(id);
const canvas = $('sky');
let ctx = canvas.getContext('2d'); // swapped briefly to draw the moon icon

const state = {
  place: null,        // { id, name, lat, lon, tz }
  y: 0, m: 0, d: 0,   // selected civil date in place.tz
  minutes: 0,         // selected minutes after local midnight
  live: true,
  facing: 'auto',
  showRefs: true,
  showAnalemma: false,
  showMoon: true,
  showTides: true,
  playing: null,     // animation frame id while Play year runs
  speed: 3000,        // ms of real time per simulated day
};

let day = null;       // cached data for the selected day
let refs = null;      // cached solstice/equinox curves
let dragging = false;
let moonSpot = null; // where the moon was last drawn, for tapping it
const isPhone = () => matchMedia('(max-width: 860px)').matches;

function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('sun-path') || '{}'); } catch { /* ignore */ }
  const preset = PRESETS.find((p) => p.id === saved.placeId);
  if (preset) state.place = { ...preset };
  else if (saved.place && Number.isFinite(saved.place.lat)) state.place = saved.place;
  else state.place = { ...(PRESETS.find((p) => p.tz === DEVICE_TZ) || PRESETS[0]) };
  if (saved.facing) state.facing = saved.facing;
  if (typeof saved.showRefs === 'boolean') state.showRefs = saved.showRefs;
  if (typeof saved.showAnalemma === 'boolean') state.showAnalemma = saved.showAnalemma;
  if (typeof saved.showMoon === 'boolean') state.showMoon = saved.showMoon;
  if (typeof saved.showTides === 'boolean') state.showTides = saved.showTides;
  if (Number.isFinite(saved.speed)) state.speed = saved.speed;
}
function saveSettings() {
  const { place, facing, showRefs, showAnalemma, showMoon, showTides, speed } = state;
  const data = { facing, showRefs, showAnalemma, showMoon, showTides, speed };
  if (PRESETS.some((p) => p.id === place.id)) data.placeId = place.id;
  else data.place = place;
  try { localStorage.setItem('sun-path', JSON.stringify(data)); } catch { /* ignore */ }
}

/* ---------- Calculations ---------- */
const sunAt = (ms) => getPosition(new Date(ms), state.place.lat, state.place.lon);

function selectedInstant() {
  return state.live ? Date.now() : zonedToUtc(state.y, state.m, state.d, state.minutes, state.place.tz);
}

function syncToNow() {
  const p = tzParts(Date.now(), state.place.tz);
  const dayChanged = p.y !== state.y || p.m !== state.m || p.d !== state.d;
  state.y = p.y; state.m = p.m; state.d = p.d;
  state.minutes = p.h * 60 + p.min + p.s / 60;
  return dayChanged;
}

function dayInfo(y, m, d) {
  const { lat, lon, tz } = state.place;
  const t0 = zonedToUtc(y, m, d, 0, tz);
  const t1 = zonedToUtc(y, m, d + 1, 0, tz);
  const noonish = (t0 + t1) / 2;
  const times = getTimes(new Date(noonish), lat, lon, 0, tzOffset(noonish, tz));
  const rise = times.sunrise ? +times.sunrise : null;
  const set = times.sunset ? +times.sunset : null;
  let length;
  if (times.alwaysUp) length = t1 - t0;
  else if (times.alwaysDown) length = 0;
  else if (rise && set) length = set > rise ? set - rise : (t1 - rise) + (set - t0);
  else if (rise) length = t1 - rise;
  else length = set - t0;
  return { t0, t1, times, rise, set, length };
}

/* ---------- Moon ---------- */
const moonAt = (ms) => getMoonPosition(new Date(ms), state.place.lat, state.place.lon);

function moonPhaseName(p) {
  if (p < 0.03 || p > 0.97) return 'New moon';
  if (p < 0.22) return 'Waxing crescent';
  if (p < 0.28) return 'First quarter';
  if (p < 0.47) return 'Waxing gibbous';
  if (p < 0.53) return 'Full moon';
  if (p < 0.72) return 'Waning gibbous';
  if (p < 0.78) return 'Last quarter';
  return 'Waning crescent';
}

/* First moment after ms when the phase passes `target` (0.5 = full, 0/1 = new). */
function nextPhase(ms, target) {
  const ph = (t) => { const p = getMoonIllumination(new Date(t)).phase; return (p - target + 1) % 1; };
  const step = 6 * 3600000;
  let a = ms, pa = ph(a);
  for (let i = 0; i < 4 * 32; i++) {
    const b = a + step, pb = ph(b);
    if (pb < pa) { // wrapped past the target
      let lo = a, hi = b;
      for (let k = 0; k < 24; k++) {
        const mid = (lo + hi) / 2;
        if (ph(mid) < 0.5) hi = mid; else lo = mid;
      }
      return hi;
    }
    a = b; pa = pb;
  }
  return null;
}

function computeMoonDay(info) {
  const { lat, lon, tz } = state.place;
  const samples = [];
  for (let t = info.t0; t <= info.t1; t += 4 * 60000) {
    const p = moonAt(t);
    samples.push({ t, az: p.azimuth, alt: p.altitude });
  }
  const noonish = (info.t0 + info.t1) / 2;
  const mt = getMoonTimes(new Date(noonish), lat, lon, tzOffset(noonish, tz));
  const rise = mt.rise ? +mt.rise : null;
  const set = mt.set ? +mt.set : null;
  return {
    samples,
    rise, set,
    riseAz: rise ? moonAt(rise).azimuth : null,
    setAz: set ? moonAt(set).azimuth : null,
    alwaysUp: !!mt.alwaysUp, alwaysDown: !!mt.alwaysDown,
    nextFull: nextPhase(info.t0, 0.5),
  };
}

/* ---------- Tides ---------- */
/* Spring tides follow new and full moon by about a day and a half; neaps follow
   the quarters. Split the lunar month into quarters offset by that lag: each
   boundary is a spring (even) or a neap (odd). */
const TIDE_LAG = 1.5 / 29.53;
const tideQuarter = (ms) => {
  const p = getMoonIllumination(new Date(ms)).phase;
  return Math.floor((((p - TIDE_LAG) % 1 + 1) % 1) * 4);
};

/* Spring and neap moments between t0 and t1. */
function tideEvents(t0, t1) {
  const out = [];
  const step = 6 * 3600000;
  let a = t0, qa = tideQuarter(a);
  while (a < t1) {
    const b = a + step, qb = tideQuarter(b);
    if (qb !== qa) {
      let lo = a, hi = b;
      for (let k = 0; k < 20; k++) {
        const mid = (lo + hi) / 2;
        if (tideQuarter(mid) === qa) lo = mid; else hi = mid;
      }
      out.push({ t: hi, kind: qb % 2 === 0 ? 'spring' : 'neap' });
    }
    a = b; qa = qb;
  }
  return out;
}

/* Where we are in the spring–neap cycle at ms. */
function tideCycle(ms) {
  const p = getMoonIllumination(new Date(ms)).phase;
  const x = 4 * Math.PI * (p - TIDE_LAG);
  const f = Math.cos(x); // +1 springs, -1 neaps
  const building = Math.sin(x) < 0;
  const ahead = tideEvents(ms, ms + 17 * 864e5);
  return {
    f, building,
    name: f > 0.7 ? 'Spring tides' : f < -0.7 ? 'Neap tides' : building ? 'Building to springs' : 'Easing to neaps',
    nextSpring: ahead.find((e) => e.kind === 'spring')?.t ?? null,
    nextNeap: ahead.find((e) => e.kind === 'neap')?.t ?? null,
  };
}

let yearTides = null; // spring/neap markers for the date slider
function computeYearTides(y) {
  const t0 = Date.UTC(y, 0, 1), t1 = Date.UTC(y + 1, 0, 1);
  yearTides = { y, events: tideEvents(t0, t1) };
}

/* Tide heights: Marine Institute (Ireland) predictions, open data. */
const TIDE_API = 'https://erddap.marine.ie/erddap/tabledap/imiTidePrediction.csv';
const TIDE_STATIONS = [
  ['Achill_Island_MODELLED', 53.9522, -10.1016], ['Aranmore', 54.9896, -8.49562], ['Arklow', 52.792046, -6.145231],
  ['Ballycotton', 51.82776, -8.0007], ['Ballyglass', 54.253, -9.89], ['Bray_Harbour_MODELLED', 53.2191, -6.0901],
  ['Buncranna', 55.126617, -7.464125], ['Carrigaholt_MODELLED', 52.5965, -9.6812], ['Castletownbere', 51.6496, -9.9034],
  ['Clare_Island_MODELLED', 53.8019, -9.9443], ['Crosshaven_MODELLED', 51.7794, -8.2411], ['Dingle', 52.13924, -10.27732],
  ['Dublin_Port', 53.34574, -6.22166], ['Dungarvan_MODELLED', 52.0672, -7.5521], ['Dunmore', 52.14754, -6.99166],
  ['Fenit', 52.27129, -9.8644], ['Galway', 53.26895, -9.04796], ['Howth', 53.39148, -6.0683],
  ['Inishmore', 53.126, -9.66], ['Killary_Harbour_MODELLED', 53.6316, -9.9016], ['Killybegs', 54.6364, -8.3949],
  ['Kilrush', 52.63191, -9.50208], ['Kinsale_MODELLED', 51.6777, -8.446], ['Lahinch_MODELLED', 52.911, -9.3899],
  ['Letterfrack_MODELLED', 53.582, -10.0388], ['Malin_Head', 55.37168, -7.33432], ['Port_Oriel', 53.79899, -6.221713],
  ['Ringaskiddy', 51.84, -8.304], ['Roonagh', 53.76235, -9.90442], ['Rossaveel', 53.266926, -9.562056],
  ['Rosslare', 52.2546, -6.334861], ['Skerries', 53.585, -6.108117], ['Sligo', 54.3046, -8.5689],
  ['Tory_Island_MODELLED', 55.2508, -8.1962], ['Union_Hall', 51.559, -9.1335],
  ['Wexford', 52.33852, -6.4589], ['Wicklow_MODELLED', 52.9889, -6.0127],
];
const TIDE_RANGE_KM = 30;
const WEEK = 7 * 864e5;
const tideCache = new Map();

function distanceKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}
function nearestTideStation(lat, lon) {
  let best = null;
  for (const [id, la, lo] of TIDE_STATIONS) {
    const d = distanceKm(lat, lon, la, lo);
    if (d <= TIDE_RANGE_KM && (!best || d < best.km)) best = { id, km: d };
  }
  return best && { ...best, name: best.id.replace('_MODELLED', '').replace(/_/g, ' ') };
}

/* One week of 10-minute heights, fetched once and cached. */
function tideWeek(station, week) {
  const key = `${station}|${week}`;
  if (tideCache.has(key)) return tideCache.get(key);
  const entry = { status: 'loading', pts: [] };
  tideCache.set(key, entry);
  const iso = (ms) => new Date(ms).toISOString().slice(0, 19) + 'Z';
  const url = `${TIDE_API}?time,Water_Level&stationID=%22${station}%22` +
    `&time%3E=${iso(week * WEEK - 3600000)}&time%3C=${iso((week + 1) * WEEK + 3600000)}` +
    '&orderByClosest(%22time/10minutes%22)';
  fetch(url)
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((txt) => {
      for (const line of txt.split('\n').slice(2)) {
        const [t, h] = line.split(',');
        const ms = Date.parse(t), v = parseFloat(h);
        if (Number.isFinite(ms) && Number.isFinite(v)) entry.pts.push({ t: ms, h: v });
      }
      entry.status = entry.pts.length ? 'ok' : 'none';
      refresh();
    })
    .catch(() => { entry.status = 'error'; refresh(); });
  return entry;
}

/* Heights from t0 to t1 (plus an hour either side) for a station. */
function tideSeries(station, t0, t1) {
  const w0 = Math.floor((t0 - 3600000) / WEEK), w1 = Math.floor((t1 + 3600000) / WEEK);
  const weeks = [];
  for (let w = w0; w <= w1; w++) weeks.push(tideWeek(station, w));
  tideWeek(station, w1 + 1); // fetch ahead so Play year doesn't stall
  if (weeks.some((w) => w.status === 'loading')) return { status: 'loading' };
  if (weeks.some((w) => w.status !== 'ok')) return { status: 'none' };
  const seen = new Set();
  const pts = weeks.flatMap((w) => w.pts)
    .filter((p) => p.t >= t0 - 3600000 && p.t <= t1 + 3600000 && !seen.has(p.t) && seen.add(p.t))
    .sort((a, b) => a.t - b.t);
  return { status: 'ok', pts };
}

/* The year's highest and lowest predicted tide at a station (server works them out). */
const yearExtremeCache = new Map();
function tideYearExtremes(station, y, tz) {
  const key = `${station}|${y}`;
  if (yearExtremeCache.has(key)) return yearExtremeCache.get(key);
  const entry = { status: 'loading', high: null, low: null };
  yearExtremeCache.set(key, entry);
  const iso = (ms) => new Date(ms).toISOString().slice(0, 19) + 'Z';
  const base = `${TIDE_API}?stationID,time,Water_Level&stationID=%22${station}%22` +
    `&time%3E=${iso(zonedToUtc(y, 0, 1, 0, tz))}&time%3C${iso(zonedToUtc(y + 1, 0, 1, 0, tz))}`;
  const one = (fn) => fetch(`${base}&${fn}(%22stationID,Water_Level%22)`)
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((txt) => {
      const [, t, h] = (txt.trim().split('\n')[2] || '').split(',');
      const ms = Date.parse(t), v = parseFloat(h);
      return Number.isFinite(ms) && Number.isFinite(v) ? { t: ms, h: v } : null;
    });
  Promise.all([one('orderByMax'), one('orderByMin')])
    .then(([high, low]) => { Object.assign(entry, { high, low, status: high && low ? 'ok' : 'none' }); refresh(); })
    .catch(() => { entry.status = 'none'; refresh(); });
  return entry;
}

function tideAt(pts, t) {
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].t >= t) {
      const a = pts[i - 1], b = pts[i];
      return { h: a.h + ((b.h - a.h) * (t - a.t)) / (b.t - a.t), rising: b.h > a.h };
    }
  }
  return null;
}

/* High and low waters within [t0, t1], refined with a parabola through each turning point. */
function tideTurns(pts, t0, t1) {
  const out = [];
  for (let i = 3; i < pts.length - 3; i++) {
    const p = pts[i];
    if (p.t < t0 || p.t > t1) continue;
    const win = pts.slice(i - 3, i + 4).map((q) => q.h);
    const isHigh = p.h === Math.max(...win) && p.h > pts[i - 1].h - 1e-9 && p.h >= pts[i + 1].h && p.h > pts[i - 3].h;
    const isLow = p.h === Math.min(...win) && p.h < pts[i - 1].h + 1e-9 && p.h <= pts[i + 1].h && p.h < pts[i - 3].h;
    if (!isHigh && !isLow) continue;
    const y0 = pts[i - 1].h, y1 = p.h, y2 = pts[i + 1].h;
    const den = y0 - 2 * y1 + y2;
    const dx = den ? (0.5 * (y0 - y2)) / den : 0;
    const step = pts[i + 1].t - p.t;
    const turn = { t: p.t + dx * step, h: y1 - 0.25 * (y0 - y2) * dx, kind: isHigh ? 'high' : 'low' };
    if (!out.length || turn.t - out[out.length - 1].t > 2 * 3600000) out.push(turn);
  }
  return out;
}

function computeDay() {
  const { y, m, d } = state;
  const { tz } = state.place;
  const info = dayInfo(y, m, d);
  const prev = dayInfo(y, m, d - 1);

  const samples = [];
  for (let t = info.t0; t <= info.t1; t += 2 * 60000) {
    const p = sunAt(t);
    samples.push({ t, az: p.azimuth, alt: p.altitude });
  }

  const hours = [];
  for (let h = 0; h < 24; h++) {
    const t = zonedToUtc(y, m, d, h * 60, tz);
    if (tzParts(t, tz).h !== h) continue; // skipped by a DST change
    const p = sunAt(t);
    hours.push({ h, az: p.azimuth, alt: p.altitude });
  }

  const noon = sunAt(+info.times.solarNoon);
  day = {
    ...info,
    samples,
    hours,
    noonAlt: noon.altitude,
    noonAz: noon.azimuth,
    riseAz: info.rise ? sunAt(info.rise).azimuth : null,
    setAz: info.set ? sunAt(info.set).azimuth : null,
    lengthDiff: info.length - prev.length,
    key: `${y}-${m}-${d}`,
    moon: computeMoonDay(info),
    tideCycle: tideCycle((info.t0 + info.t1) / 2),
  };
}

function computeRefs() {
  const { tz } = state.place;
  const y = state.y;
  const list = [
    { label: '21 Jun', m: 5, d: 21 },
    { label: 'Equinox', m: 2, d: 20 },
    { label: '21 Dec', m: 11, d: 21 },
  ];
  refs = {
    key: `${y}|${state.place.lat}|${state.place.lon}`,
    curves: list.map((r) => {
      const t0 = zonedToUtc(y, r.m, r.d, 0, tz);
      const t1 = zonedToUtc(y, r.m, r.d + 1, 0, tz);
      const pts = [];
      let top = null;
      for (let t = t0; t <= t1; t += 4 * 60000) {
        const p = sunAt(t);
        const pt = { az: p.azimuth, alt: p.altitude };
        pts.push(pt);
        if (!top || pt.alt > top.alt) top = pt;
      }
      return { ...r, pts, top };
    }),
  };
}

/* Sun at the selected clock time on every day of the year (fixed UTC offset, so no DST jump). */
function computeAnalemma() {
  const off = tzOffset(selectedInstant(), state.place.tz);
  const mins = state.live ? Math.floor(state.minutes) : state.minutes;
  const pts = [];
  for (let i = 0; i < daysInYear(state.y); i++) {
    const t = Date.UTC(state.y, 0, 1 + i, 0, mins) - off * 60000;
    const p = sunAt(t);
    pts.push({ az: p.azimuth, alt: p.altitude });
  }
  return pts;
}

/* Fixed vertical scale per location so the view doesn't jump between dates. */
function altitudeRange() {
  const maxNoon = Math.min(90, 90 - Math.abs(state.place.lat) + 23.44);
  return Math.min(90, Math.ceil((maxNoon + 8) / 10) * 10);
}

function centreAzimuth() {
  const f = state.facing === 'auto' ? (state.place.lat >= 0 ? 'S' : 'N') : state.facing;
  return { N: 0, E: 90, S: 180, W: 270 }[f];
}

/* ---------- Paper-craft palette ---------- */
/* Each sky phase is a sheet of coloured paper; ground hills darken towards night. */
const PHASES = [
  { name: 'Night', below: -18, sky: [44, 50, 86], dusk: 0.8 },
  { name: 'Astronomical twilight', below: -12, sky: [52, 59, 102], dusk: 0.74 },
  { name: 'Nautical twilight', below: -6, sky: [68, 75, 126], dusk: 0.64 },
  { name: 'Blue hour', below: -0.833, sky: [112, 108, 170], dusk: 0.5 },
  { name: 'Golden hour', below: 6, sky: [243, 172, 114], dusk: 0.22 },
  { name: 'Daylight', below: Infinity, sky: [158, 210, 230], dusk: 0 },
];
const phaseOf = (alt) => PHASES.find((p) => alt < p.below);

const PAPER = [255, 248, 234];
const NIGHT_INK = [28, 32, 58];
const HILLS = [[132, 176, 116], [104, 152, 98], [78, 126, 84]]; // back → front, daytime
const SUN = '#ffc23d';
const SUN_RAYS = '#ff9f43';
const FONT = 'ui-rounded, "SF Pro Rounded", "Nunito", system-ui, sans-serif';

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const isLight = (c) => (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255 > 0.62;

/* Deterministic pseudo-random, so the paper doesn't shimmer between frames */
const rand = (i, n) => { const x = Math.sin(i * 12.9898 + n * 78.233) * 43758.5453; return x - Math.floor(x); };
const STARS = Array.from({ length: 140 }, (_, i) => ({ x: rand(i, 1), y: rand(i, 2), big: rand(i, 3) < 0.12, rot: rand(i, 4) }));
const CLOUDS = [
  { x: 0.12, y: 0.42, s: 1.0 }, { x: 0.36, y: 0.22, s: 0.7 }, { x: 0.63, y: 0.36, s: 1.15 }, { x: 0.88, y: 0.18, s: 0.8 },
];

/* Cut-paper edge: two slow sine waves */
const wave = (x, seed, amp, len) =>
  amp * (0.6 * Math.sin((x / len) * Math.PI * 2 + seed) + 0.4 * Math.sin((x / (len * 0.47)) * Math.PI * 2 + seed * 1.7));

function paperShape(W, top, bottom, seed, amp, len) {
  ctx.beginPath();
  ctx.moveTo(0, bottom);
  for (let x = 0; x <= W + 8; x += 8) ctx.lineTo(x, top + wave(x, seed, amp, len));
  ctx.lineTo(W, bottom);
  ctx.closePath();
}

function withShadow(blur, offY, alpha, fn) {
  ctx.save();
  ctx.shadowColor = `rgba(20,14,8,${alpha})`;
  ctx.shadowBlur = blur;
  ctx.shadowOffsetY = offY;
  fn();
  ctx.restore();
}

/* Paper grain, made once */
let grain = null;
function grainPattern() {
  if (grain) return grain;
  const c = document.createElement('canvas');
  c.width = c.height = 180;
  const g = c.getContext('2d');
  const img = g.createImageData(180, 180);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.random() < 0.5 ? 0 : 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = Math.random() * 22;
  }
  g.putImageData(img, 0, 0);
  // a few fibres
  g.strokeStyle = 'rgba(255,255,255,0.08)';
  for (let i = 0; i < 40; i++) {
    const x = Math.random() * 180, y = Math.random() * 180, a = Math.random() * Math.PI;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * 8, y + Math.sin(a) * 8); g.stroke();
  }
  grain = ctx.createPattern(c, 'repeat');
  return grain;
}

function cloud(cx, cy, s) {
  ctx.beginPath();
  ctx.arc(cx - 34 * s, cy, 16 * s, Math.PI * 0.5, Math.PI * 1.5);
  ctx.arc(cx - 14 * s, cy - 14 * s, 20 * s, Math.PI, Math.PI * 1.85);
  ctx.arc(cx + 16 * s, cy - 10 * s, 24 * s, Math.PI * 1.15, Math.PI * 1.95);
  ctx.arc(cx + 38 * s, cy, 16 * s, Math.PI * 1.5, Math.PI * 0.5);
  ctx.closePath();
}

function star(cx, cy, r, rot) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = rot + (i * Math.PI) / 5 - Math.PI / 2;
    const rr = i % 2 ? r * 0.45 : r;
    ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
  }
  ctx.closePath();
}

function paperSun(x, y, faded) {
  ctx.save();
  if (faded) ctx.globalAlpha = 0.45;
  // rays: a cut-paper burst
  withShadow(6, 2, 0.28, () => {
    ctx.fillStyle = SUN_RAYS;
    ctx.beginPath();
    const n = 12;
    for (let i = 0; i < n * 2; i++) {
      const a = (i * Math.PI) / n;
      const r = i % 2 ? 17 : 26;
      ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();
  });
  withShadow(5, 2, 0.3, () => {
    ctx.fillStyle = SUN;
    ctx.beginPath(); ctx.arc(x, y, 15, 0, Math.PI * 2); ctx.fill();
  });
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.beginPath(); ctx.arc(x - 4, y - 4, 6, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

/* Bearing (screen angle) from point a to point b on the sky sphere, measured
   from straight up towards increasing azimuth (rightwards on screen). */
function skyBearing(a, b) {
  const r = Math.PI / 180;
  const f1 = a.altitude * r, f2 = b.altitude * r, dl = (b.azimuth - a.azimuth) * r;
  return Math.atan2(Math.sin(dl) * Math.cos(f2), Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl));
}

/* A paper moon cut to its phase; litAngle is the screen direction of the lit limb. */
function paperMoon(x, y, r, fraction, litAngle, faded) {
  ctx.save();
  if (faded) ctx.globalAlpha = 0.45;
  withShadow(5, 2, 0.3, () => {
    ctx.fillStyle = 'rgb(78,84,120)';
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  });
  ctx.translate(x, y);
  ctx.rotate(litAngle);
  const rx = r * Math.abs(2 * fraction - 1);
  ctx.fillStyle = 'rgb(246,241,224)';
  ctx.beginPath();
  ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2, false);           // lit half
  if (fraction >= 0.5) ctx.ellipse(0, 0, rx, r, 0, Math.PI / 2, Math.PI * 1.5, false); // gibbous bulge
  else ctx.ellipse(0, 0, rx, r, 0, Math.PI / 2, -Math.PI / 2, true);                     // crescent cut
  ctx.closePath();
  ctx.fill();
  // a couple of paper craters on the lit side
  ctx.fillStyle = 'rgba(170,160,135,0.35)';
  ctx.beginPath(); ctx.arc(r * 0.35, -r * 0.3, r * 0.18, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(r * 0.15, r * 0.4, r * 0.12, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

/* ---------- Drawing ---------- */
let view = null;

function render() {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  // Fit the sky between the top cards and the bottom controls
  const topInset = $('hud-top').getBoundingClientRect().bottom + 34;
  const bottomInset = $('hud-bottom').getBoundingClientRect().top; // the timeline card
  const narrow = W <= 860;
  // Room under the horizon for the time row, the tide row and (phones) the scroll hint
  // Under the horizon: the time row, the tide row, then a clear gap above the timeline card
  const GAP_ABOVE_CARD = narrow ? 48 : TV ? 24 : 80;
  const GROUND_BAND = (state.showTides ? 64 : 36) + GAP_ABOVE_CARD;
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const horizonY = Math.round(Math.max(bottomInset - GROUND_BAND, topInset + 120, H * 0.45));
  const altMax = altitudeRange();
  const scale = Math.max(1, horizonY - topInset) / altMax;
  const centre = centreAzimuth();
  const X = (az) => (((az - centre + 540) % 360) / 360) * W;
  const Y = (alt) => horizonY - alt * scale;
  view = { W, H, X, Y, horizonY };

  const now = selectedInstant();
  const sun = sunAt(now);
  const phase = phaseOf(sun.altitude);
  const sky = phase.sky;
  const ink = isLight(sky) ? [38, 40, 62] : [255, 248, 234];
  const golden = phase.name === 'Golden hour';
  const daytime = phase.name === 'Daylight' || golden;
  const skyH = horizonY;

  // Sky: a back sheet plus three cut bands, lighter towards the horizon
  ctx.fillStyle = rgb(sky);
  ctx.fillRect(0, 0, W, horizonY);

  const starAlpha = clamp((-6 - sun.altitude) / 8, 0, 1);
  if (starAlpha > 0) {
    ctx.fillStyle = rgb(PAPER, 0.85 * starAlpha);
    for (const s of STARS) {
      const x = s.x * W, y = s.y * (horizonY * 0.8);
      if (s.big) { star(x, y, 4.5, s.rot); ctx.fill(); }
      else ctx.fillRect(x, y, 1.6, 1.6);
    }
  }

  [[0.46, 0.1, 1.3], [0.3, 0.2, 2.4], [0.15, 0.3, 4.1]].forEach(([h, tint, seed]) => {
    withShadow(14, 0, 0.18, () => {
      ctx.fillStyle = rgb(mix(sky, PAPER, tint));
      paperShape(W, horizonY - skyH * h, horizonY + 2, seed, 7, 520);
      ctx.fill();
    });
  });

  if (daytime) {
    for (const c of CLOUDS) {
      withShadow(8, 3, 0.18, () => {
        ctx.fillStyle = rgb(PAPER, golden ? 0.9 : 1);
        cloud(c.x * W, topInset + (horizonY - topInset) * c.y, c.s * clamp(W / 1200, 0.6, 1.2));
        ctx.fill();
      });
    }
  }

  // Altitude grid, drawn like pencil lines
  ctx.font = `600 11px ${FONT}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineWidth = 1;
  for (let a = 10; a <= altMax; a += 10) {
    const y = Math.round(Y(a)) + 0.5;
    ctx.strokeStyle = rgb(ink, 0.13);
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    ctx.fillStyle = rgb(ink, 0.55);
    ctx.fillText(`${a}°`, 6, y - 7);
  }
  for (const az of [0, 90, 180, 270]) {
    const x = Math.round(X(az)) + 0.5;
    ctx.strokeStyle = rgb(ink, 0.1);
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, horizonY); ctx.stroke();
  }

  // Reference curves (stitched thread) and analemma
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, W, horizonY); ctx.clip();

  if (state.showRefs && refs) {
    ctx.setLineDash([6, 5]);
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = rgb(ink, 0.45);
    ctx.fillStyle = rgb(ink, 0.75);
    ctx.font = `700 11px ${FONT}`;
    ctx.textAlign = 'center';
    for (const c of refs.curves) {
      strokeLine(c.pts);
      const clash = Math.abs(Y(c.top.alt) - Y(day.noonAlt)) < 70;
      if (c.top.alt > 1 && !clash) ctx.fillText(c.label, X(c.top.az), Y(c.top.alt) - 11);
    }
    ctx.setLineDash([]);
  }

  if (state.showAnalemma) {
    ctx.fillStyle = rgb(ink, 0.6);
    for (const p of computeAnalemma()) {
      ctx.beginPath(); ctx.arc(X(p.az), Y(p.alt), 1.7, 0, Math.PI * 2); ctx.fill();
    }
  }

  // The moon's path for the day: a dotted silver thread
  if (state.showMoon) {
    ctx.save();
    ctx.setLineDash([1, 7]);
    ctx.lineCap = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = rgb(ink, 0.4);
    strokeLine(day.moon.samples);
    ctx.restore();
  }

  // Today's path: a paper ribbon with a shadow
  withShadow(4, 2, 0.3, () => {
    ctx.lineWidth = 5;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = golden ? rgb(PAPER) : SUN;
    strokeLine(day.samples);
  });
  ctx.restore();

  // Ground: three layers of cut-paper hills, the first one is the horizon
  const tide = day && state.showTides ? horizonTide(now) : null;
  const hills = HILLS.map((c) => mix(c, NIGHT_INK, phase.dusk));
  const seaUp = tide && tide.status === 'ok' && tide.at;
  const layers = [[0, 1.2, 0.7, hills[0]], [26, 3.3, 5, hills[1]], [54, 5.1, 7, hills[2]]];
  (seaUp ? layers.slice(0, 1) : layers).forEach(([dy, seed, amp, col]) => {
    withShadow(10, -2, 0.25, () => {
      ctx.fillStyle = rgb(col);
      paperShape(W, horizonY + dy, H + 10, seed, amp, dy ? 340 : 900);
      ctx.fill();
    });
  });
  // The sea: two paper layers whose top follows the tide (year's lowest → highest)
  const seaY = (lv) => horizonY + 3 + (1 - lv) * (GROUND_BAND - 18);
  if (seaUp) {
    const sea = [[92, 152, 196], [64, 122, 170]].map((c) => mix(c, NIGHT_INK, phase.dusk * 0.9));
    const top = seaY(tide.level);
    [[0, 2.1, 2.2, sea[0]], [6, 4.4, 3, sea[1]]].forEach(([dy, seed, amp, col]) => {
      withShadow(8, -2, 0.22, () => {
        ctx.fillStyle = rgb(col);
        paperShape(W, top + dy, H + 10, seed + now / 4e5, amp, 160); // a slow drift in the waves
        ctx.fill();
      });
    });
    // foam line
    ctx.strokeStyle = rgb(PAPER, 0.6);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let x = 0; x <= W + 8; x += 8) ctx.lineTo(x, top + 0.5 + wave(x, 2.1 + now / 4e5, 2.2, 160));
    ctx.stroke();
  }

  // light catching the cut edge of the horizon sheet
  ctx.strokeStyle = rgb(PAPER, 0.45);
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= W + 8; x += 8) ctx.lineTo(x, horizonY + 0.5 + wave(x, 1.2, 0.7, 900));
  ctx.stroke();

  // Paper grain over everything drawn so far
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = grainPattern();
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.restore();

  // Path below the horizon, faint stitches
  ctx.save();
  ctx.beginPath(); ctx.rect(0, horizonY + 2, W, H - horizonY); ctx.clip();
  ctx.setLineDash([3, 6]);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255,194,61,0.4)';
  strokeLine(day.samples);
  ctx.setLineDash([]);
  ctx.restore();

  // Compass, sitting on the horizon
  const names = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  for (let az = 0; az < 360; az += 15) {
    const x = Math.round(X(az));
    const major = az % 45 === 0;
    const cardinal = az % 90 === 0;
    const len = cardinal ? 10 : major ? 7 : 4;
    ctx.fillStyle = rgb(ink, major ? 0.7 : 0.35);
    ctx.fillRect(x - (cardinal ? 1 : 0.5), horizonY - 1 - len, cardinal ? 2 : 1, len);
    if (major) {
      ctx.font = cardinal ? `800 17px ${FONT}` : `700 11px ${FONT}`;
      ctx.fillStyle = rgb(ink, cardinal ? 0.95 : 0.65);
      const xs = az === centre - 180 || az === centre + 180 ? [12, W - 12] : [x];
      for (const lx of xs) ctx.fillText(names[az], lx, horizonY - (cardinal ? 13 : 10));
    }
  }

  // Hour marks along the path: little paper dots
  const every = W < 560 ? 3 : W < 900 ? 2 : 1;
  ctx.font = `700 10px ${FONT}`;
  ctx.textBaseline = 'bottom';
  for (const p of day.hours) {
    if (p.alt < 0 || p.h % every) continue;
    const x = X(p.az), y = Y(p.alt);
    withShadow(3, 1, 0.3, () => {
      ctx.fillStyle = rgb(PAPER);
      ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill();
    });
    ctx.fillStyle = rgb(ink, 0.8);
    ctx.fillText(String(p.h).padStart(2, '0'), x, y - 7);
  }

  // Solar noon above the apex of the day's arc, daylight length beneath it
  {
    const tz = state.place.tz;
    const ax = clamp(X(day.noonAz), 90, W - 90);
    const up = day.noonAlt > 0;
    const ay = up ? Y(day.noonAlt) : horizonY - 40;
    const t = day.times;
    const lenText = t.alwaysUp ? '24h of daylight' : t.alwaysDown ? 'Polar night' : `${fmtDuration(day.length)} of daylight`;
    const diffText = t.alwaysUp || t.alwaysDown ? '' : fmtDiff(day.lengthDiff);
    const noonText = `Solar noon ${fmtTime(+t.solarNoon, tz)} · ${up ? `${day.noonAlt.toFixed(1)}° high` : `sun ${Math.abs(day.noonAlt).toFixed(1)}° below`}`;
    const label = (text, x, y, font, alpha) => {
      ctx.font = font;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 4;
      ctx.strokeStyle = rgb(sky, 0.85);
      ctx.strokeText(text, x, y);
      ctx.fillStyle = rgb(ink, alpha);
      ctx.fillText(text, x, y);
    };
    // Find a line under the apex where the arc is wide enough to hold the daylight text,
    // staying clear of the compass letters; otherwise stack it above the solar noon line.
    ctx.font = `800 16px ${FONT}`;
    const need = ctx.measureText(lenText).width + 36;
    const arc = day.samples.map((p) => ({ x: X(p.az), y: Y(p.alt) })).filter((p) => p.y < horizonY && Math.abs(p.x - ax) < W / 2);
    let below = null;
    if (up) {
      for (let yv = ay + 26; yv + 22 < horizonY - 34; yv += 6) {
        const inside = arc.filter((p) => p.y <= yv - 10);
        if (!inside.length) break;
        const span = Math.max(...inside.map((p) => p.x)) - Math.min(...inside.map((p) => p.x));
        if (span > need) { below = yv; break; }
      }
    }
    const noonY = up ? ay - 32 : ay - 22;
    label(noonText, ax, noonY, `700 12px ${FONT}`, 0.8);
    const dy = below ?? noonY - (diffText ? 40 : 24);
    label(lenText, ax, dy, `800 16px ${FONT}`, 0.95);
    if (diffText) label(diffText, ax, dy + 17, `600 11px ${FONT}`, 0.7);
  }

  // Times along the horizon
  const tz = state.place.tz;
  const rowY = horizonY + 24;
  ctx.fillStyle = 'rgba(255,194,61,0.95)';
  for (const p of day.hours) if (p.alt > -0.833) ctx.fillRect(Math.round(X(p.az)) - 1, horizonY + 1, 2, 7);

  const labels = [];
  const selSun = sun;
  if (day.rise) labels.push({ x: X(day.riseAz), text: `↑ ${fmtTime(day.rise, tz)}`, kind: 'rise' });
  if (day.set) labels.push({ x: X(day.setAz), text: `↓ ${fmtTime(day.set, tz)}`, kind: 'set' });
  if (selSun.altitude > -0.833) labels.push({ x: X(selSun.azimuth), text: fmtTime(now, tz), kind: 'now' });
  if (state.showMoon) {
    if (day.moon.rise) labels.push({ x: X(day.moon.riseAz), text: `☾ ↑ ${fmtTime(day.moon.rise, tz)}`, kind: 'moon' });
    if (day.moon.set) labels.push({ x: X(day.moon.setAz), text: `☾ ↓ ${fmtTime(day.moon.set, tz)}`, kind: 'moon' });
  }
  for (const p of day.hours) {
    if (p.alt > -0.833) labels.push({ x: X(p.az), text: `${String(p.h).padStart(2, '0')}:00`, kind: 'hour' });
  }

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  const placed = [];
  for (const l of labels) {
    ctx.font = l.kind === 'hour' ? `700 11px ${FONT}` : `800 12px ${FONT}`;
    const w = ctx.measureText(l.text).width + (l.kind === 'hour' ? 8 : 18);
    const cx = clamp(l.x, w / 2 + 4, W - w / 2 - 4);
    if (placed.some((p) => Math.abs(p.cx - cx) < (p.w + w) / 2 + 4)) continue;
    placed.push({ cx, w });
    if (rowY + 10 > H) continue;
    if (l.kind === 'hour') {
      ctx.fillStyle = rgb(PAPER, 0.85);
      ctx.fillText(l.text, cx, rowY);
    } else {
      // Paper tags: yellow for the selected time, cream for rise/set
      const ph = 22;
      withShadow(4, 2, 0.3, () => {
        ctx.fillStyle = l.kind === 'now' ? SUN : l.kind === 'moon' ? 'rgb(214,219,234)' : rgb(PAPER);
        ctx.beginPath(); ctx.roundRect(cx - w / 2, rowY - ph / 2, w, ph, 5); ctx.fill();
      });
      ctx.fillStyle = '#3a2f1c';
      ctx.fillText(l.text, cx, rowY + 0.5);
    }
  }

  // Thread from the sun down to its spot on the horizon
  if (selSun.altitude > 0) {
    const sx0 = X(selSun.azimuth);
    ctx.strokeStyle = rgb(ink, 0.45);
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(sx0, Y(selSun.altitude) + 26); ctx.lineTo(sx0, horizonY - 2); ctx.stroke();
    ctx.setLineDash([]);
  }

  // High and low water, marked along the horizon where the sun is at that time
  // (the same scale as the time row above). The day's highest and lowest are
  // white; the year's record is red; the rest pale blue.
  if (tide && tide.status === 'ok' && tide.dayTurns && tide.dayTurns.length) {
    const ty = horizonY + 52;
    const short = W < 700;
    const f = `800 12px ${FONT}`;
    const marks = tide.dayTurns.map((e) => {
      const up = e.kind === 'high';
      const record = (up ? tide.recordHigh : tide.recordLow);
      const isRecord = record && Math.abs(record.t - e.t) < 3600000;
      const isDay = e === (up ? tide.dayHigh : tide.dayLow);
      return {
        e, up,
        x: X(sunAt(e.t).azimuth),
        text: short ? `${up ? '▲' : '▼'}${fmtTime(e.t, tz)} ${e.h.toFixed(1)}` : `${up ? '▲' : '▼'} ${fmtTime(e.t, tz)} · ${e.h.toFixed(1)} m`,
        rank: isRecord ? 0 : isDay ? 1 : 2,
      };
    });
    // A horizontal dotted line at the height the sea reaches at each high and low
    // water, like tide marks on a harbour wall, labelled at that tide's time
    const placedT = [];
    for (const m of [...marks].sort((p, q) => p.rank - q.rank)) {
      const col = m.rank === 0 ? '#ff6b5a' : m.rank === 1 ? '#ffffff' : 'rgba(214,232,240,0.85)';
      const ly = seaY(tide.levelOf(m.e.h));
      ctx.strokeStyle = col;
      ctx.lineWidth = m.rank < 2 ? 1.5 : 1;
      ctx.setLineDash([2, 5]);
      ctx.beginPath(); ctx.moveTo(0, ly); ctx.lineTo(W, ly); ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = m.rank < 2 ? f : `700 11px ${FONT}`;
      const w = ctx.measureText(m.text).width + 10;
      const cx = clamp(m.x, w / 2 + 4, W - w / 2 - 4);
      // Hang the label under its line; if that hits the time row or another label, try above it,
      // then just under the time row
      const hits = (y) =>
        placed.some((p) => Math.abs(p.cx - cx) < (p.w + w) / 2 + 2 && Math.abs(rowY - y) < 18) ||
        placedT.some((p) => Math.abs(p.cx - cx) < (p.w + w) / 2 + 2 && Math.abs(p.cy - y) < 15);
      const cy = [ly + 9, ly - 9, rowY + 20].find((y) => y > horizonY + 6 && !hits(y));
      if (cy === undefined) continue;
      placedT.push({ cx, cy, w });
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(20,40,60,0.85)';
      ctx.strokeText(m.text, cx, cy);
      ctx.fillStyle = col;
      ctx.fillText(m.text, cx, cy);
    }
  } else if (tide && tide.station && tide.status === 'loading') {
    ctx.font = `700 11px ${FONT}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(214,232,240,0.85)'; ctx.fillText('Loading tides…', 12, horizonY + 52);
  }

  // The moon
  const moon = moonAt(now);
  const illum = getMoonIllumination(new Date(now));
  moonSpot = null;
  if (state.showMoon) {
    const my = Y(moon.altitude);
    if (my < H + 14) {
      paperMoon(X(moon.azimuth), my, 13, illum.fraction, skyBearing(moon, sun) - Math.PI / 2, moon.altitude < 0);
      moonSpot = { x: X(moon.azimuth), y: my };
    }
  }
  placeMoonPop();

  // The sun
  const sx = X(sun.azimuth);
  const sy = Y(sun.altitude);
  if (sy < H + 12) {
    paperSun(sx, sy, sun.altitude < -0.5);
  } else {
    ctx.fillStyle = 'rgba(255,194,61,0.8)';
    ctx.beginPath();
    ctx.moveTo(sx, H - 4); ctx.lineTo(sx - 7, H - 14); ctx.lineTo(sx + 7, H - 14);
    ctx.fill();
  }

  canvas.setAttribute('aria-label',
    `Sun path for ${fmtDate(now, state.place.tz)} at ${state.place.name}. ` +
    `Sun at ${sun.altitude.toFixed(1)}° altitude, bearing ${Math.round(sun.azimuth)}° ${compass(sun.azimuth)}.` +
    (state.showMoon ? ` ${moonPhaseName(illum.phase)} moon at ${moon.altitude.toFixed(1)}°, bearing ${Math.round(moon.azimuth)}°.` : ''));
}

function strokeLine(points) {
  const { X, Y, W } = view;
  ctx.beginPath();
  let px = null;
  for (const p of points) {
    const x = X(p.az), y = Y(p.alt);
    if (px === null || Math.abs(x - px) > W / 2) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
    px = x;
  }
  ctx.stroke();
}

/* ---------- UI ---------- */
let tideMarksKey = '';
function updateTideMarks() {
  const box = $('day-ticks');
  const station = state.showTides && nearestTideStation(state.place.lat, state.place.lon);
  const ext = station ? tideYearExtremes(station.id, state.y, state.place.tz) : null;
  const key = state.showTides ? `${state.y}|${station ? station.id : ''}|${ext ? ext.status : ''}` : '';
  if (key === tideMarksKey) return;
  tideMarksKey = key;
  box.replaceChildren();
  if (!state.showTides) return;
  if (!yearTides || yearTides.y !== state.y) computeYearTides(state.y);
  const days = daysInYear(state.y) - 1;
  const tz = state.place.tz;
  for (const e of yearTides.events) {
    if (e.kind !== 'spring') continue;
    const p = tzParts(e.t, tz);
    if (p.y !== state.y) continue;
    const doy = Math.round((Date.UTC(p.y, p.m, p.d) - Date.UTC(p.y, 0, 1)) / 864e5);
    const mark = document.createElement('span');
    mark.className = `tick ${e.kind}`;
    mark.style.setProperty('--pct', String(doy / days));
    mark.title = `Spring tides ${new Intl.DateTimeFormat(undefined, { timeZone: tz, day: 'numeric', month: 'short' }).format(e.t)}`;
    box.append(mark);
  }
  if (ext && ext.status === 'ok') {
    for (const [kind, e] of [['year-high', ext.high], ['year-low', ext.low]]) {
      const p = tzParts(e.t, tz);
      const doy = Math.round((Date.UTC(p.y, p.m, p.d) - Date.UTC(p.y, 0, 1)) / 864e5);
      const mark = document.createElement('span');
      mark.className = `tick ${kind}`;
      mark.style.setProperty('--pct', String(doy / days));
      mark.title = `${kind === 'year-high' ? 'Highest' : 'Lowest'} tide of ${state.y}: ${e.h.toFixed(2)} m, ` +
        `${new Intl.DateTimeFormat(undefined, { timeZone: tz, day: 'numeric', month: 'short' }).format(e.t)} ${fmtTime(e.t, tz)} (click to jump)`;
      mark.dataset.t = String(e.t);
      box.append(mark);
    }
  }
}

/* Calendar days from the selected day to the moment `now + ms`, in the place's zone */
function fmtDays(ms) {
  const tz = state.place.tz;
  const a = tzParts(selectedInstant(), tz), b = tzParts(selectedInstant() + ms, tz);
  const d = Math.round((Date.UTC(b.y, b.m, b.d) - Date.UTC(a.y, a.m, a.d)) / 864e5);
  return d <= 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`;
}

/* Everything the horizon needs to show the tide at `now`. */
function horizonTide(now) {
  const tz = state.place.tz;
  const cyc = day.tideCycle;
  const inSprings = cyc.f > 0.5; // within about 2½ days of the spring peak
  const springText = inSprings ? 'Spring tides now'
    : cyc.nextSpring ? `Spring tides ${fmtDays(cyc.nextSpring - now)} · ${new Intl.DateTimeFormat(undefined, { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).format(cyc.nextSpring)}`
    : '';
  const station = nearestTideStation(state.place.lat, state.place.lon);
  if (!station) return { springText };

  const span = day.t1 + 12 * 3600000; // look past midnight for the next high/low
  const series = tideSeries(station.id, day.t0, span);
  const ext = tideYearExtremes(station.id, state.y, tz);
  if (series.status !== 'ok') return { springText, station, status: series.status };

  const at = tideAt(series.pts, now);
  const turns = tideTurns(series.pts, day.t0, span);
  const nextHigh = turns.find((t) => t.kind === 'high' && t.t > now);
  const nextLow = turns.find((t) => t.kind === 'low' && t.t > now);
  let lo, hi;
  if (ext.status === 'ok') { lo = ext.low.h; hi = ext.high.h; }
  else { const hs = series.pts.map((p) => p.h); lo = Math.min(...hs); hi = Math.max(...hs); }
  const inDay = (e) => e && e.t >= day.t0 && e.t < day.t1;
  // The day's highest high water and lowest low water (falls back to the
  // raw samples if a turn sits right at midnight)
  const dayTurns = turns.filter(inDay);
  const dayPts = series.pts.filter(inDay);
  const pick = (kind, better) => {
    const ts = dayTurns.filter((t) => t.kind === kind);
    const pool = ts.length ? ts : dayPts;
    return pool.length ? pool.reduce((a, b) => (better(b.h, a.h) ? b : a)) : null;
  };
  const dayHigh = pick('high', (x, y) => x > y);
  const dayLow = pick('low', (x, y) => x < y);
  return {
    springText, station, status: 'ok', at, nextHigh, nextLow, dayHigh, dayLow, dayTurns,
    level: at ? clamp((at.h - lo) / (hi - lo || 1), 0, 1) : 0.5,
    levelOf: (h) => clamp((h - lo) / (hi - lo || 1), 0, 1),
    recordHigh: ext.status === 'ok' && inDay(ext.high) ? ext.high : null,
    recordLow: ext.status === 'ok' && inDay(ext.low) ? ext.low : null,
  };
}

/* A flat paper tag; returns its width. */
function paperTag(x, y, text, bg, fg, font) {
  ctx.font = font;
  const w = ctx.measureText(text).width + 18;
  const h = 22;
  withShadow(4, 2, 0.3, () => {
    ctx.fillStyle = bg;
    ctx.beginPath(); ctx.roundRect(x, y - h / 2, w, h, 5); ctx.fill();
  });
  ctx.fillStyle = fg;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 9, y + 0.5);
  return w;
}

/* ---------- Earth, sun & moon card ---------- */
const RAD = Math.PI / 180;
const AU_KM = 149597870.7;

/* The sun's ecliptic longitude (degrees) and the Earth–sun distance (AU), low-precision (Meeus) */
function sunEcliptic(ms) {
  const d = ms / 864e5 - 10957.5; // days since J2000.0
  const g = (357.529 + 0.98560028 * d) * RAD;
  const L = 280.459 + 0.98564736 * d;
  const lambda = (((L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) % 360) + 360) % 360;
  const R = 1.00014 - 0.01671 * Math.cos(g) - 0.00014 * Math.cos(2 * g);
  return { lambda, R };
}

/* The sun's declination and the local solar hour angle (radians; + in the afternoon), NOAA formulas */
function solarAngles(ms, lon) {
  const t = new Date(ms);
  const y0 = Date.UTC(t.getUTCFullYear(), 0, 1);
  const utcMin = t.getUTCHours() * 60 + t.getUTCMinutes() + t.getUTCSeconds() / 60;
  const gamma = (2 * Math.PI / 365) * ((ms - y0) / 864e5 - 0.5);
  const eqTime = 229.18 * (0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma)
    - 0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma));
  const decl = 0.006918 - 0.399912 * Math.cos(gamma) + 0.070257 * Math.sin(gamma)
    - 0.006758 * Math.cos(2 * gamma) + 0.000907 * Math.sin(2 * gamma)
    - 0.002697 * Math.cos(3 * gamma) + 0.00148 * Math.sin(3 * gamma);
  const tst = utcMin + eqTime + 4 * lon;
  return { decl, H: (tst / 4 - 180) * RAD };
}

/* The next equinox or solstice after ms: when the sun's longitude next crosses a multiple of 90° */
const SEASONS = ['March equinox', 'June solstice', 'September equinox', 'December solstice'];
function nextSeason(ms) {
  const q = (t) => Math.floor(sunEcliptic(t).lambda / 90);
  const q0 = q(ms);
  let a = ms, b = ms;
  for (let i = 0; i < 100; i++) { b = a + 864e5; if (q(b) !== q0) break; a = b; }
  for (let i = 0; i < 30; i++) { const m = (a + b) / 2; if (q(m) === q0) a = m; else b = m; }
  return { t: b, name: SEASONS[(q0 + 1) % 4] };
}

let earthSize = { w: 0, h: 0 };
function drawEarthCard(now) {
  const c = $('e-diagram');
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth, h = c.clientHeight;
  if (!w || !h) return;
  if (earthSize.w !== w || earthSize.h !== h || c.width !== Math.round(w * dpr)) {
    c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    earthSize = { w, h };
  }
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);

  const { lambda, R } = sunEcliptic(now);
  const il = getMoonIllumination(new Date(now));
  const small = w < 200;
  const ink = '#3a2f1c', muted = 'rgba(58,47,28,0.55)';
  const sea = '#4f8fc0', land = '#7fb069', night = '#24304f';

  ctxSwap(g, () => {
    /* ----- Orbit seen from above the north pole, tilted a little ----- */
    const ow = w * (small ? 0.6 : 0.58);
    const cx = ow / 2, cy = h / 2;
    const rx = ow / 2 - (small ? 8 : 14), ry = h / 2 - (small ? 8 : 14);
    const at = (deg, k = 1) => ({ x: cx + rx * k * Math.cos(deg * RAD), y: cy - ry * k * Math.sin(deg * RAD) });

    // orbit thread
    ctx.strokeStyle = muted;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);

    // equinox and solstice points (the Earth's position, opposite the sun's longitude)
    ctx.font = `700 ${small ? 7 : 9}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    [['Mar', 180], ['Jun', 270], ['Sep', 0], ['Dec', 90]].forEach(([lab, deg]) => {
      const p = at(deg);
      ctx.fillStyle = muted;
      ctx.beginPath(); ctx.arc(p.x, p.y, 1.8, 0, Math.PI * 2); ctx.fill();
      if (!small) {
        // Mar and Sep sit just inside the orbit, Dec and Jun just outside it
        const o = at(deg, deg === 90 || deg === 270 ? 1 : 0.72);
        const dy = deg === 90 ? -9 : deg === 270 ? 9 : 0;
        ctx.fillText(lab, o.x, o.y + dy);
      }
    });

    // the sun
    const sr = small ? 7 : 10;
    withShadow(4, 1, 0.25, () => {
      ctx.fillStyle = SUN_RAYS;
      ctx.beginPath();
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2, r = i % 2 ? sr * 1.05 : sr * 1.5;
        ctx.lineTo(cx + r * Math.cos(a), cy + r * Math.sin(a));
      }
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = SUN;
      ctx.beginPath(); ctx.arc(cx, cy, sr, 0, Math.PI * 2); ctx.fill();
    });

    // the Earth, lit on the side facing the sun
    const eLon = (lambda + 180) % 360;
    const E = at(eLon);
    const er = small ? 4.5 : 6;
    const toSun = Math.atan2(cy - E.y, cx - E.x);
    withShadow(3, 1, 0.3, () => {
      ctx.fillStyle = night;
      ctx.beginPath(); ctx.arc(E.x, E.y, er, 0, Math.PI * 2); ctx.fill();
    });
    ctx.fillStyle = sea;
    ctx.beginPath(); ctx.arc(E.x, E.y, er, toSun - Math.PI / 2, toSun + Math.PI / 2); ctx.fill();

    // the moon on a (much enlarged) orbit around the Earth, at its real phase angle
    const mr = er * 2.4;
    ctx.strokeStyle = 'rgba(76,84,112,0.45)';
    ctx.lineWidth = 0.8;
    ctx.beginPath(); ctx.ellipse(E.x, E.y, mr, mr * (ry / rx), 0, 0, Math.PI * 2); ctx.stroke();
    const mLon = lambda + il.phase * 360; // new moon (phase 0) sits towards the sun
    const M = { x: E.x + mr * Math.cos(mLon * RAD), y: E.y - mr * (ry / rx) * Math.sin(mLon * RAD) };
    const mSun = Math.atan2(cy - M.y, cx - M.x);
    const mrad = small ? 2.2 : 2.8;
    ctx.fillStyle = '#5b6078';
    ctx.beginPath(); ctx.arc(M.x, M.y, mrad, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#eef0f6';
    ctx.beginPath(); ctx.arc(M.x, M.y, mrad, mSun - Math.PI / 2, mSun + Math.PI / 2); ctx.fill();

    /* ----- Close-up of the Earth, sunlight from the left ----- */
    const ex = ow + (w - ow) / 2 + (small ? 2 : 4), ey = h / 2;
    const Rr = Math.min((w - ow) / 2 - (small ? 4 : 8), h / 2 - (small ? 6 : 12));
    const { decl, H } = solarAngles(now, state.place.lon);
    const phi = state.place.lat * RAD;
    // screen x (right = away from the sun), y (up), depth (towards us)
    const proj = (lat, l) => {
      const cl = Math.cos(lat);
      return {
        x: -(cl * Math.cos(l) * Math.cos(decl) + Math.sin(lat) * Math.sin(decl)),
        y: -Math.sin(decl) * cl * Math.cos(l) + Math.cos(decl) * Math.sin(lat),
        z: cl * Math.sin(l),
      };
    };
    const P = (p) => ({ x: ex + p.x * Rr, y: ey - p.y * Rr });

    // sunlight arrows
    if (!small) {
      ctx.strokeStyle = 'rgba(255,159,67,0.8)';
      ctx.lineWidth = 1.2;
      for (const dy of [-0.55, 0, 0.55]) {
        const y = ey + dy * Rr, x0 = ex - Rr - 16, x1 = ex - Rr - 5;
        ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.lineTo(x1 - 3, y - 2.5); ctx.moveTo(x1, y); ctx.lineTo(x1 - 3, y + 2.5); ctx.stroke();
      }
    }

    // globe: night side, then the lit half
    withShadow(5, 2, 0.3, () => {
      ctx.fillStyle = night;
      ctx.beginPath(); ctx.arc(ex, ey, Rr, 0, Math.PI * 2); ctx.fill();
    });
    ctx.fillStyle = sea;
    ctx.beginPath(); ctx.arc(ex, ey, Rr, Math.PI / 2, Math.PI * 1.5); ctx.fill();

    // a latitude line through the chosen place: solid where it faces us
    const ring = (lat, style, width) => {
      ctx.strokeStyle = style; ctx.lineWidth = width;
      for (const front of [false, true]) {
        ctx.setLineDash(front ? [] : [1.5, 2.5]);
        ctx.globalAlpha = front ? 1 : 0.5;
        ctx.beginPath();
        let pen = false;
        for (let i = 0; i <= 96; i++) {
          const p = proj(lat, (i / 96) * Math.PI * 2);
          if ((p.z >= 0) !== front) { pen = false; continue; }
          const q = P(p);
          pen ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y);
          pen = true;
        }
        ctx.stroke();
      }
      ctx.setLineDash([]); ctx.globalAlpha = 1;
    };
    ring(0, 'rgba(255,248,234,0.35)', 0.8);           // equator
    ring(phi, 'rgba(255,248,234,0.85)', 1.1);         // the place's latitude

    // axis, tilted 23.4° from the orbit; it leans towards the sun by the sun's declination
    const ax = { x: -Math.sin(decl), y: Math.cos(decl) };
    ctx.strokeStyle = ink; ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(ex - ax.x * Rr * 1.3, ey + ax.y * Rr * 1.3);
    ctx.lineTo(ex + ax.x * Rr * 1.3, ey - ax.y * Rr * 1.3);
    ctx.stroke();
    if (!small) {
      ctx.fillStyle = ink;
      ctx.font = `800 9px ${FONT}`;
      ctx.fillText('N', ex + ax.x * Rr * 1.3 + ax.x * 7, ey - ax.y * Rr * 1.3 - 6);
    }

    // the place itself, turning with the time of day
    const here = proj(phi, H);
    const hp = P(here);
    ctx.fillStyle = SUN;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1.2;
    ctx.globalAlpha = here.z >= 0 ? 1 : 0.45;
    ctx.beginPath(); ctx.arc(hp.x, hp.y, small ? 2.6 : 3.4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.globalAlpha = 1;
  });

  // caption
  // An equinox or solstice falling on the selected local day counts as "today"
  const first = nextSeason(day.t0);
  const ns = first.t < day.t1 ? first : nextSeason(now);
  const days = fmtDays(ns.t - now);
  const season = ns.t < day.t1 ? `${ns.name} today` : `${ns.name} ${days}`;
  const near = R < 0.9837 ? ' · nearest the sun' : R > 1.0165 ? ' · farthest from the sun' : '';
  $('e-text').textContent = `${(R * AU_KM / 1e6).toFixed(1)} million km from the sun${near} · ${season}`;
  c.setAttribute('aria-label', `Diagram of the Earth on its orbit, ${(R * AU_KM / 1e6).toFixed(1)} million km from the sun, with the moon ${moonPhaseName(il.phase).toLowerCase()}; ${season}.`);
}

/* Phones: the moon card pops up above the moon when it is tapped */
function placeMoonPop() {
  const card = $('moon-card');
  if (!card.classList.contains('pop')) return;
  if (!isPhone() || !state.showMoon) { closeMoonPop(); return; }
  const w = card.offsetWidth, h = card.offsetHeight;
  const vw = window.innerWidth, vh = window.innerHeight;
  const m = moonSpot || { x: vw / 2, y: vh / 2 };
  const left = clamp(m.x - w / 2, 8, vw - w - 8);
  let top = m.y - 24 - h;                      // above the moon
  if (top < 8) top = m.y + 24;                 // no room: hang it below
  top = clamp(top, 8, vh - h - 8);
  card.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px) rotate(-0.5deg)`;
}
function openMoonPop() {
  $('moon-card').classList.add('pop');
  placeMoonPop();
}
/* Welcome card: goes when dismissed or as soon as the page is used */
function dismissIntro() {
  const el = $('intro');
  if (!el || el.hidden || el.classList.contains('gone')) return;
  el.classList.add('gone');
  setTimeout(() => { el.hidden = true; }, 260);
}
function closeMoonPop() {
  const card = $('moon-card');
  card.classList.remove('pop');
  card.style.transform = '';
}

function drawMoonIcon(fraction, phase) {
  const c = $('m-icon');
  const dpr = window.devicePixelRatio || 1;
  const size = 40;
  if (c.width !== size * dpr) { c.width = c.height = size * dpr; }
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, size, size);
  // Waxing is lit on the right in the northern hemisphere, on the left in the southern
  const right = (phase < 0.5) !== (state.place.lat < 0);
  ctxSwap(g, () => paperMoon(size / 2, size / 2, 14, fraction, right ? 0 : Math.PI, false));
}
function ctxSwap(g, fn) { const keep = ctx; ctx = g; try { fn(); } finally { ctx = keep; } }
const bubbleTimers = {};
function placeBubble(id, text) {
  const input = $(id);
  const b = $(`${id}-bubble`);
  b.textContent = text;
  const pct = (input.value - input.min) / (input.max - input.min || 1);
  const thumb = 20;
  b.style.left = `${thumb / 2 + pct * (input.clientWidth - thumb)}px`;
}
/* Show a slider's tag; unless kept, it fades out shortly after the last call */
function showBubble(id, autoHide = true) {
  const b = $(`${id}-bubble`);
  b.classList.add('show');
  clearTimeout(bubbleTimers[id]);
  if (autoHide) bubbleTimers[id] = setTimeout(() => b.classList.remove('show'), 1200);
}
function holdBubble(id) { showBubble(id, false); }
function releaseBubble(id) { showBubble(id, true); }
function updateUI() {
  const { tz } = state.place;
  const now = selectedInstant();
  const sun = sunAt(now);
  const dateStr = `${state.y}-${String(state.m + 1).padStart(2, '0')}-${String(state.d).padStart(2, '0')}`;

  $('date').value = dateStr;
  const doy = Math.round((Date.UTC(state.y, state.m, state.d) - Date.UTC(state.y, 0, 1)) / 864e5);
  $('day').max = daysInYear(state.y) - 1;
  $('day').value = doy;
  $('time').value = Math.floor(state.minutes);
  $('time-out').textContent = fmtTime(now, tz);
  placeBubble('day', new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })
    .format(Date.UTC(state.y, state.m, state.d)));
  placeBubble('time', fmtTime(now, tz));
  if (state.playing) { showBubble('day', false); showBubble('time', false); }

  const lat = state.place.lat, lon = state.place.lon;
  $('place-name').textContent = state.place.name;
  $('place-coords').textContent =
    `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(2)}° ${lon >= 0 ? 'E' : 'W'}`;
  $('mode-label').innerHTML = '';
  const tag = document.createElement('span');
  tag.className = `tag${state.live ? ' live' : ''}`;
  tag.textContent = state.live ? 'Live' : state.playing ? 'Playing' : 'Selected';
  $('mode-label').append(tag, `${fmtDate(now, tz)}, ${fmtTime(now, tz)}`);

  $('now').setAttribute('aria-pressed', String(state.live));
  const playIcon = $('play').querySelector('.ico'), playLabel = $('play').querySelector('.lbl');
  playIcon.textContent = state.playing ? '❚❚' : '▶';
  playLabel.textContent = state.playing ? 'Pause' : 'Play year';
  $('play').setAttribute('aria-label', state.playing ? 'Pause' : 'Play year');
  $('play').setAttribute('aria-pressed', String(!!state.playing));

  // Phone summary line
  $('mini-live').hidden = !state.live;
  $('mini-time').textContent = fmtTime(now, tz);
  $('mini-date').textContent = new Intl.DateTimeFormat(undefined, { timeZone: tz, day: 'numeric', month: 'short' }).format(now);
  $('mini-play').querySelector('.ico').textContent = state.playing ? '❚❚' : '▶';
  $('mini-play').setAttribute('aria-label', state.playing ? 'Pause' : 'Play year');

  // Spring-tide and year-record marks on the date slider
  updateTideMarks();

  // Moon card
  $('moon-card').hidden = !state.showMoon;
  if (state.showMoon) {
    const mp = moonAt(now);
    const il = getMoonIllumination(new Date(now));
    const mo = day.moon;
    $('m-phase').textContent = moonPhaseName(il.phase);
    $('m-lit').textContent = `${Math.round(il.fraction * 100)}% lit`;
    $('m-pos').textContent = `${mp.altitude.toFixed(1)}° · bearing ${Math.round(mp.azimuth)}° ${compass(mp.azimuth)}`;
    const rs = [];
    rs.push(mo.rise ? `↑ ${fmtTime(mo.rise, tz)}` : mo.alwaysUp ? 'Up all day' : mo.alwaysDown ? 'Down all day' : '↑ —');
    if (!mo.alwaysUp && !mo.alwaysDown) rs.push(mo.set ? `↓ ${fmtTime(mo.set, tz)}` : '↓ —');
    $('m-times').textContent = rs.join('  ');
    const full = mo.nextFull;
    const fullDay = full && tzParts(full, tz);
    const isToday = fullDay && fullDay.y === state.y && fullDay.m === state.m && fullDay.d === state.d;
    $('m-next').textContent = !full ? '' : isToday ? 'Full moon today'
      : `Next full ${new Intl.DateTimeFormat(undefined, { timeZone: tz, day: 'numeric', month: 'short' }).format(full)}`;
    drawMoonIcon(il.fraction, il.phase);
  }

  // Earth, sun & moon card
  drawEarthCard(now);

  // Settings
  const isPreset = PRESETS.some((p) => p.id === state.place.id);
  for (const b of $('presets').querySelectorAll('button')) {
    b.setAttribute('aria-selected', String(b.dataset.id === state.place.id));
  }
  if (document.activeElement !== $('lat')) $('lat').value = lat.toFixed(2);
  if (document.activeElement !== $('lon')) $('lon').value = lon.toFixed(2);
  $('facing').value = state.facing;
  $('show-refs').checked = state.showRefs;
  $('show-analemma').checked = state.showAnalemma;
  $('show-moon').checked = state.showMoon;
  $('show-tides').checked = state.showTides;
  $('speed').value = String(state.speed);

  let note = `Times shown in ${tz.replace(/_/g, ' ')}.`;
  if (!isPreset) {
    const guessed = lon / 15;
    const actual = tzOffset(now, tz) / 60;
    if (Math.abs(guessed - actual) > 2) note += ' That may not be the local time zone for these coordinates.';
  }
  $('tz-note').textContent = note;
}

function refresh() {
  const key = `${state.y}-${state.m}-${state.d}`;
  if (!day || day.key !== key || day.place !== state.place) {
    computeDay();
    day.place = state.place;
  }
  const refKey = `${state.y}|${state.place.lat}|${state.place.lon}`;
  if (!refs || refs.key !== refKey) computeRefs();
  updateUI();
  render();
}

function leaveLive() { state.live = false; }

/* Minutes of the selected day to play through: from 45 min before sunrise to
   45 min after sunset, or the whole day when the sun doesn't rise and set. */
function playWindow() {
  // Play the whole day, midnight to midnight, night included
  const len = day ? (day.t1 - day.t0) / 60000 : 1440;
  return { start: 0, end: Math.min(len, 1439) };
}

function stopPlay() {
  if (state.playing) { cancelAnimationFrame(state.playing); state.playing = null; releaseBubble('day'); releaseBubble('time'); }
}

function setDate(y, m, d) {
  const dt = new Date(Date.UTC(y, m, d));
  state.y = dt.getUTCFullYear(); state.m = dt.getUTCMonth(); state.d = dt.getUTCDate();
}

function setPlace(place) {
  const wasLive = state.live;
  state.place = place;
  day = null; refs = null;
  if (wasLive) syncToNow();
  saveSettings();
  refresh();
}

function bind() {
  const btn = $('place-btn');
  const card = $('place-card');
  const openCard = (open) => {
    card.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
  };
  btn.addEventListener('click', () => openCard(card.hidden));
  document.addEventListener('pointerdown', (e) => {
    if (!card.hidden && !$('place-wrap').contains(e.target)) openCard(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !card.hidden) { openCard(false); btn.focus(); }
  });
  const list = $('presets');
  for (const p of PRESETS) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.role = 'option';
    b.dataset.id = p.id;
    b.textContent = p.name;
    b.addEventListener('click', () => { setPlace({ ...p }); openCard(false); $('place-btn').focus(); });
    li.append(b);
    list.append(li);
  }


  const onCoords = () => {
    const lat = parseFloat($('lat').value);
    const lon = parseFloat($('lon').value);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
    setPlace({ id: 'custom', name: 'Custom location', lat, lon, tz: DEVICE_TZ });
  };
  $('lat').addEventListener('change', onCoords);
  $('lon').addEventListener('change', onCoords);

  $('locate').addEventListener('click', () => {
    if (!navigator.geolocation) { $('tz-note').textContent = 'Location is not available in this browser.'; return; }
    $('locate').textContent = 'Locating…';
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        $('locate').textContent = 'Use my location';
        openCard(false);
        setPlace({
          id: 'here', name: 'My location',
          lat: +pos.coords.latitude.toFixed(4), lon: +pos.coords.longitude.toFixed(4), tz: DEVICE_TZ,
        });
      },
      () => {
        $('locate').textContent = 'Use my location';
        $('tz-note').textContent = 'Couldn’t get your location. Pick a place or type coordinates.';
      },
      { timeout: 10000, maximumAge: 600000 }
    );
  });

  $('date').addEventListener('change', () => {
    const v = $('date').value;
    if (!v) return;
    const [y, m, d] = v.split('-').map(Number);
    stopPlay(); leaveLive();
    setDate(y, m - 1, d);
    refresh();
  });

  $('day').addEventListener('input', () => {
    stopPlay(); leaveLive();
    setDate(state.y, 0, 1 + Number($('day').value));
    refresh();
  });

  for (const id of ['day', 'time']) {
    $(id).addEventListener('pointerdown', () => holdBubble(id));
    $(id).addEventListener('pointerup', () => releaseBubble(id));
    $(id).addEventListener('input', () => (dragging || document.activeElement === $(id)) && holdBubble(id));
    $(id).addEventListener('change', () => releaseBubble(id));
    $(id).addEventListener('blur', () => releaseBubble(id));
  }

  $('time').addEventListener('input', () => {
    stopPlay();
    leaveLive();
    state.minutes = Number($('time').value);
    refresh();
  });

  $('now').addEventListener('click', () => {
    stopPlay();
    state.live = true;
    syncToNow();
    refresh();
  });

  $('play').addEventListener('click', () => {
    if (state.playing) { stopPlay(); refresh(); return; }
    leaveLive();
    const w = playWindow();
    if (state.minutes < w.start || state.minutes >= w.end) state.minutes = w.start;
    let last = performance.now();
    const step = (t) => {
      const dt = Math.min(t - last, 100); // don't leap after a background tab pause
      last = t;
      const win = playWindow();
      state.minutes += ((win.end - win.start) * dt) / state.speed;
      if (state.minutes >= win.end) {
        // On to the next day, carrying on from just after midnight
        const over = state.minutes - win.end;
        const doy = Math.round((Date.UTC(state.y, state.m, state.d) - Date.UTC(state.y, 0, 1)) / 864e5);
        setDate(state.y, 0, 1 + ((doy + 1) % daysInYear(state.y)));
        computeDay();
        day.place = state.place;
        state.minutes = playWindow().start + Math.min(over, 30);
      }
      refresh();
      state.playing = requestAnimationFrame(step);
    };
    state.playing = requestAnimationFrame(step);
    refresh();
  });

  $('speed').addEventListener('change', () => { state.speed = Number($('speed').value); saveSettings(); });

  $('facing').addEventListener('change', () => { state.facing = $('facing').value; saveSettings(); refresh(); });
  $('show-refs').addEventListener('change', () => { state.showRefs = $('show-refs').checked; saveSettings(); refresh(); });
  $('show-analemma').addEventListener('change', () => { state.showAnalemma = $('show-analemma').checked; saveSettings(); refresh(); });
  $('show-moon').addEventListener('change', () => { state.showMoon = $('show-moon').checked; saveSettings(); refresh(); });
  // Click a red ▲/▼ on the date slider to jump to the year's highest / lowest tide
  $('day-ticks').addEventListener('pointerdown', (e) => {
    const t = Number(e.target.dataset?.t);
    if (!t) return;
    e.preventDefault();
    e.stopPropagation();
    stopPlay(); leaveLive();
    const p = tzParts(t, state.place.tz);
    setDate(p.y, p.m, p.d);
    state.minutes = p.h * 60 + p.min;
    refresh();
  });
  $('show-tides').addEventListener('change', () => { state.showTides = $('show-tides').checked; saveSettings(); refresh(); });

  // Drag along the path to set the time
  const pick = (e) => {
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    let best = null, bestD = Infinity;
    for (const s of day.samples) {
      const dx = view.X(s.az) - mx, dy = view.Y(s.alt) - my;
      const dist = dx * dx + dy * dy;
      if (dist < bestD) { bestD = dist; best = s; }
    }
    if (!best) return;
    const p = tzParts(best.t, state.place.tz);
    leaveLive();
    state.minutes = p.h * 60 + p.min;
    refresh();
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (isPhone() && moonSpot) {
      const r = canvas.getBoundingClientRect();
      if (Math.hypot(e.clientX - r.left - moonSpot.x, e.clientY - r.top - moonSpot.y) < 28) { openMoonPop(); return; }
    }
    dismissIntro();
    stopPlay(); dragging = true; canvas.setPointerCapture(e.pointerId); holdBubble('time'); pick(e);
  });
  $('intro-ok').addEventListener('click', dismissIntro);
  for (const id of ['date', 'day', 'time', 'play', 'now', 'mini-sum', 'mini-play', 'place-btn']) {
    $(id).addEventListener(id === 'day' || id === 'time' ? 'input' : 'click', dismissIntro);
  }
  $('date').addEventListener('change', dismissIntro);
  $('m-close').addEventListener('click', closeMoonPop);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeMoonPop(); dismissIntro(); } });

  // Phones: the timeline card opens from its one-line summary
  const setControlsOpen = (open) => {
    $('controls').classList.toggle('open', open);
    $('mini-sum').setAttribute('aria-expanded', String(open));
    refresh(); // the sliders' tags need placing now that they have a width
  };
  $('mini-sum').addEventListener('click', () => setControlsOpen(true));
  // Back / next day (phones), keeping the time of day
  for (const b of document.querySelectorAll('.btn-step')) {
    b.addEventListener('click', () => {
      stopPlay(); leaveLive();
      setDate(state.y, state.m, state.d + Number(b.dataset.step));
      refresh();
      dismissIntro();
    });
  }
  $('ctl-close').addEventListener('click', () => setControlsOpen(false));
  $('mini-play').addEventListener('click', () => $('play').click());
  $('mini-now').addEventListener('click', () => $('now').click());
  canvas.addEventListener('pointermove', (e) => { if (dragging) pick(e); });
  canvas.addEventListener('pointerup', () => { dragging = false; releaseBubble('time'); });
  canvas.addEventListener('pointercancel', () => { dragging = false; releaseBubble('time'); });

  const ro = new ResizeObserver(() => { if (day) render(); });
  for (const el of [canvas, $('hud-top'), $('hud-bottom')]) ro.observe(el);
  new ResizeObserver(() => { if (day) drawEarthCard(selectedInstant()); }).observe($('e-diagram'));

  // Keep live mode ticking
  setInterval(() => {
    if (!state.live) return;
    syncToNow();
    refresh();
  }, 20000);
}

loadSettings();
if (TV) {
  document.documentElement.classList.add('tv');
  $('intro').hidden = true;
  state.live = true;
}
syncToNow();
bind();
refresh();
