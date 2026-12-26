import { getPosition, getTimes, getMoonPosition, getMoonIllumination, getMoonTimes } from './assets/suncalc.js';

/* ---------- Places ---------- */
const DEVICE_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
// TV mode (?tv): a live, hands-off view of the sun right now, for Google TV
const TV = new URLSearchParams(location.search).has('tv');
// Screensaver mode (?screensaver, or the button in the Place card): no UI, the globe slowly
// zooms in to the place and back out, with everything drifting so nothing burns in
const SAVER_URL = new URLSearchParams(location.search).has('screensaver');
let saver = null; // { start, manual, prevView, raf, last, startX, startY }

const PRESETS = [
  // The first is where everyone starts until they choose somewhere else
  { id: 'skerries', name: 'Skerries', lat: 53.58, lon: -6.11, tz: 'Europe/Dublin' },
  { id: 'dublin', name: 'Dublin', lat: 53.35, lon: -6.26, tz: 'Europe/Dublin' },
  { id: 'london', name: 'London', lat: 51.51, lon: -0.13, tz: 'Europe/London' },
  // 'Europe/Kiev' rather than 'Europe/Kyiv': older browsers and TV WebViews only know the old name
  { id: 'kyiv', name: 'Kyiv', lat: 50.45, lon: 30.52, tz: 'Europe/Kiev' },
  { id: 'reykjavik', name: 'Reykjavík', lat: 64.15, lon: -21.94, tz: 'Atlantic/Reykjavik' },
  { id: 'tromso', name: 'Tromsø', lat: 69.65, lon: 18.96, tz: 'Europe/Oslo' },
  { id: 'svalbard', name: 'Svalbard', lat: 78.22, lon: 15.65, tz: 'Arctic/Longyearbyen' },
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
  showSats: true,
  showAurora: true,
  showQuakes: true,
  showEvents: true,
  playing: null,     // animation frame id while Play year runs
  speed: 3000,        // ms of real time per simulated day
  view: 'sky',        // 'sky' panorama or 'earth' globe
};

let day = null;       // cached data for the selected day
let refs = null;      // cached solstice/equinox curves
let dragging = false;
let moonSpot = null; // where the moon was last drawn, for tapping it
let globeDrag = null; // Earth view: a drag turning the globe
const touches = new Map(); // Earth view: pointers down, for pinch zoom
let pinch = null;
const isPhone = () => matchMedia('(max-width: 860px)').matches;

function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('sun-path') || '{}'); } catch { /* ignore */ }
  // Dublin used to be the default, so a Dublin saved back then moves to the new one (once: a
  // Dublin chosen since is saved with a start of 'skerries', and stays)
  if (saved.placeId === 'dublin' && saved.start !== PRESETS[0].id) saved.placeId = PRESETS[0].id;
  const preset = PRESETS.find((p) => p.id === saved.placeId);
  if (preset) state.place = { ...preset };
  else if (saved.place && Number.isFinite(saved.place.lat)) state.place = saved.place;
  else state.place = { ...PRESETS[0] };
  if (saved.facing) state.facing = saved.facing;
  if (typeof saved.showRefs === 'boolean') state.showRefs = saved.showRefs;
  if (typeof saved.showAnalemma === 'boolean') state.showAnalemma = saved.showAnalemma;
  if (typeof saved.showMoon === 'boolean') state.showMoon = saved.showMoon;
  if (typeof saved.showTides === 'boolean') state.showTides = saved.showTides;
  for (const k of ['showSats', 'showAurora', 'showQuakes', 'showEvents']) if (typeof saved[k] === 'boolean') state[k] = saved[k];
  if (Number.isFinite(saved.speed)) state.speed = saved.speed;
  if (saved.view === 'earth' || saved.view === 'sky') state.view = saved.view;
  // A shared link (?place=kyiv, or ?lat=…&lon=…&name=…&tz=…) wins over what was saved
  const q = new URLSearchParams(location.search);
  const linked = PRESETS.find((p) => p.id === q.get('place'));
  const lat = parseFloat(q.get('lat')), lon = parseFloat(q.get('lon'));
  if (linked) state.place = { ...linked };
  else if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
    let tz = q.get('tz') || DEVICE_TZ;
    try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { tz = DEVICE_TZ; }
    state.place = { id: 'custom', name: (q.get('name') || 'Shared place').slice(0, 60), lat, lon, tz };
  }
  if (q.get('view') === 'earth' || q.get('view') === 'sky') state.view = q.get('view');
}

/* The address always names the current place, so it can be copied or shared as it stands */
function placeLink() {
  const url = new URL(location.href);
  for (const k of ['place', 'lat', 'lon', 'name', 'tz', 'view', 'v']) url.searchParams.delete(k);
  const pl = state.place;
  if (PRESETS.some((p) => p.id === pl.id)) url.searchParams.set('place', pl.id);
  else {
    url.searchParams.set('lat', pl.lat.toFixed(2));
    url.searchParams.set('lon', pl.lon.toFixed(2));
    url.searchParams.set('name', pl.name);
    url.searchParams.set('tz', pl.tz);
  }
  if (state.view === 'earth') url.searchParams.set('view', 'earth');
  return url;
}
function syncAddress() {
  if (TV) return;
  const url = placeLink();
  if (url.href !== location.href) history.replaceState(null, '', url);
}
function saveSettings() {
  const { place, facing, showRefs, showAnalemma, showMoon, showTides, showSats, showAurora, showQuakes, showEvents, speed, view } = state;
  const data = { facing, showRefs, showAnalemma, showMoon, showTides, showSats, showAurora, showQuakes, showEvents, speed, view, start: PRESETS[0].id };
  if (PRESETS.some((p) => p.id === place.id)) data.placeId = place.id;
  else data.place = place;
  try { localStorage.setItem('sun-path', JSON.stringify(data)); } catch { /* ignore */ }
  syncAddress();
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

/* The screensaver and TV mode run on slow TV chips: no blurred shadows, no paper grain,
   and a lower canvas resolution, so they stay smooth */
const lowPower = () => !!saver || TV;
function withShadow(blur, offY, alpha, fn) {
  if (lowPower()) { fn(); return; }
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
  const dpr = lowPower() ? Math.min(window.devicePixelRatio || 1, 1.25) : window.devicePixelRatio || 1;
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
  if (saver || (state.view === 'earth' && !TV)) { renderEarth(W, H, topInset, bottomInset); return; }
  $('globe-ctl').hidden = true;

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

  drawSkyFireworks(now, W, horizonY, topInset);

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
  if (!lowPower()) {
    ctx.fillStyle = grainPattern();
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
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

  drawSatsInSky(now, sun, ink, !isLight(sky));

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
  const nyText = state.playing ? '' : newYearText(now, state.place.tz);
  if (nyText) skyNewYearTag(nyText, W, topInset);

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
    (state.showMoon ? ` ${moonPhaseName(illum.phase)} moon at ${moon.altitude.toFixed(1)}°, bearing ${Math.round(moon.azimuth)}°.` : '') +
    (nyText ? ` ${nyText}` : ''));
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

/* ---------- Earth view: a paper globe centred on the chosen place ---------- */
/* Land and city data: Natural Earth (public domain), packed into assets/earth.json */
let earthData = null, earthLoading = false;
let earthDetail = null, detailLoading = false; // finer coastlines (Natural Earth 1:50m), for zooming in
/* Give each outline a centre and angular radius, so ones round the back can be skipped quickly */
function prepRings(rings) {
  return rings.map((pts) => {
    let x = 0, y = 0, z = 0, sum = 0;
    const vs = pts.map(([lon, lat]) => {
      const p = lat * RAD, l = lon * RAD;
      const v = [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
      x += v[0]; y += v[1]; z += v[2]; sum += lat;
      return v;
    });
    const n = Math.hypot(x, y, z) || 1;
    const c = [x / n, y / n, z / n];
    let rad = 0;
    for (const v of vs) rad = Math.max(rad, Math.acos(clamp(v[0] * c[0] + v[1] * c[1] + v[2] * c[2], -1, 1)));
    const mean = sum / pts.length;
    // each point as a unit vector, so drawing a frame needs no trig per point
    const v = new Float32Array(vs.length * 3);
    vs.forEach((u, i) => { v[i * 3] = u[0]; v[i * 3 + 1] = u[1]; v[i * 3 + 2] = u[2]; });
    // The outline flattened onto a plane (stereographic, from the point opposite its centre),
    // so ringContains() can tell whether a point lies inside it
    const e1 = Math.abs(c[2]) < 0.9 ? [-c[1], c[0], 0] : [0, -c[2], c[1]];
    const k1 = Math.hypot(...e1); e1[0] /= k1; e1[1] /= k1; e1[2] /= k1;
    const e2 = [c[1] * e1[2] - c[2] * e1[1], c[2] * e1[0] - c[0] * e1[2], c[0] * e1[1] - c[1] * e1[0]];
    const flat = new Float32Array(vs.length * 2);
    vs.forEach((u, i) => {
      const s = 1 / (1 + u[0] * c[0] + u[1] * c[1] + u[2] * c[2]);
      flat[i * 2] = (u[0] * e1[0] + u[1] * e1[1] + u[2] * e1[2]) * s;
      flat[i * 2 + 1] = (u[0] * e2[0] + u[1] * e2[1] + u[2] * e2[2]) * s;
    });
    return { pts, v, c, rad, e1, e2, flat, icy: mean < -60 || (mean > 70 && pts.length > 20) };
  });
}
/* Does an outline (from prepRings) enclose the point at unit vector u? */
function ringContains(rg, u) {
  const { c, e1, e2, flat } = rg;
  const s = 1 / (1 + u[0] * c[0] + u[1] * c[1] + u[2] * c[2]);
  if (!isFinite(s) || s > 1e6) return false;
  const x = (u[0] * e1[0] + u[1] * e1[1] + u[2] * e1[2]) * s;
  const y = (u[0] * e2[0] + u[1] * e2[1] + u[2] * e2[2]) * s;
  let inside = false;
  for (let i = 0, n = flat.length, j = n - 2; i < n; j = i, i += 2) {
    const xi = flat[i], yi = flat[i + 1], xj = flat[j], yj = flat[j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function loadEarthData() {
  if (earthData || earthLoading) return;
  earthLoading = true;
  fetch('assets/earth.json?v=20261222a')
    .then((r) => r.json())
    .then((d) => { earthData = { land: prepRings(d.land), cities: d.cities, countries: d.countries || [], zones: d.zones || [] }; if (state.view === 'earth') render(); })
    .catch(() => { earthLoading = false; });
}
function loadEarthDetail() {
  if (earthDetail || detailLoading) return;
  detailLoading = true;
  fetch('assets/earth-detail.json')
    .then((r) => r.json())
    .then((d) => { earthDetail = prepRings(d.land); if (state.view === 'earth') render(); })
    .catch(() => { detailLoading = false; });
}
// Where the globe is turned to (null = centred on the place), and how far it is zoomed in
let globeTurn = null;
let globeZoom = 1;
const ZOOM_MAX = 12;
let picked = null;   // Earth view: the city whose card is open { name, country, lat, lon, tz }
let cardBox = null;  // where that card was last drawn, for its close button
let cityLabels = []; // names on the globe, for tapping: { x, y, w, city }
/* Towns always named once zoomed in, however small: [name, country, lat, lon, tz, name on the left?] */
const HOME_TOWNS = [
  ['Skerries', 'Ireland', 53.58, -6.11, 'Europe/Dublin', false], // named in place of Dublin, which is too close to fit both
  ['Cork', 'Ireland', 51.90, -8.48, 'Europe/Dublin', true],
  ['Galway', 'Ireland', 53.27, -9.06, 'Europe/Dublin', true],
  ['Letterkenny', 'Ireland', 54.95, -7.73, 'Europe/Dublin', true],
];
/* A row of earthData.cities as a card's city */
const rowCity = ([lon, lat, , name, ci, zi]) => ({ name, country: earthData.countries[ci] || '', lat, lon, tz: earthData.zones[zi] || 'UTC' });
const tourCity = ([name, country, lat, lon, tz]) => ({ name, country, lat, lon, tz });
const sameSpot = (a, b) => Math.abs(a.lat - b.lat) < 0.4 && Math.abs(a.lon - b.lon) < 0.6;
/* The chosen place as a card's city, with its country where we know it */
function placeCity() {
  const { name, lat, lon, tz } = state.place;
  const [short, ...rest] = name.split(',').map((x) => x.trim());
  const tour = [...SAVER_TOUR, ...HOME_TOWNS].find((c) => c[0] === short);
  const near = earthData && earthData.cities.find((c) => sameSpot({ lat, lon }, { lat: c[1], lon: c[0] }));
  let country = rest.join(', ') || (tour ? tour[1] : near ? rowCity(near).country : '');
  if (country.startsWith(`${short}, `)) country = country.slice(short.length + 2); // "Svalbard, Norway"
  return { name: short, country, lat, lon, tz, here: true };
}
/* The city at a point on the canvas: a name first, then the nearest dot, bigger cities favoured */
function cityAt(x, y, reach) {
  if (!earthView || !earthData) return null;
  const pin = earthView.project(state.place.lon, state.place.lat);
  if (pin.front && Math.hypot(pin.x - x, pin.y - y) < 7) return placeCity();
  for (const l of cityLabels) if (x > l.x - 6 && x < l.x + l.w + 6 && Math.abs(y - l.y) < 12) return l.city;
  let best = null, bestScore = Infinity;
  const consider = (lat, lon, pop, make) => {
    const q = earthView.project(lon, lat);
    if (!q.front) return;
    const d = Math.hypot(q.x - x, q.y - y);
    const score = d - 4 * Math.log10(pop / 1e4);
    if (d <= reach && score < bestScore) { bestScore = score; best = make; }
  };
  consider(state.place.lat, state.place.lon, 1e8, placeCity);
  for (const c of SAVER_TOUR) consider(c[2], c[3], 2e7, () => tourCity(c));
  if (globeZoom >= 2) for (const c of HOME_TOWNS) consider(c[2], c[3], 2e5, () => tourCity(c));
  const minPop = cityMinPop();
  for (const c of earthData.cities) {
    if (c[2] < minPop) break; // sorted by size
    consider(c[1], c[0], c[2], () => rowCity(c));
  }
  return best && best();
}
const cityMinPop = () => Math.max(15000, 150000 / Math.pow(globeZoom, 1.5));
function pickCity(city) {
  pickedSat = pickedFeed = null;
  picked = city;
  render();
}
function setGlobeZoom(z) {
  globeZoom = clamp(z, 1, ZOOM_MAX);
  if (state.view === 'earth') render();
}

/* The point where the sun is overhead (degrees) */
function subsolarPoint(ms) {
  const { decl, H } = solarAngles(ms, 0);
  let lon = -H / RAD;
  lon = ((lon + 540) % 360) - 180;
  return { lat: decl / RAD, lon };
}
/* How high the sun is (degrees) at any lon, lat, given where it is overhead */
function sunAltAt(ss) {
  const sd = Math.sin(ss.lat * RAD), cd = Math.cos(ss.lat * RAD);
  return (lon, lat) => {
    const p = lat * RAD;
    return Math.asin(clamp(Math.sin(p) * sd + Math.cos(p) * cd * Math.cos((lon - ss.lon) * RAD), -1, 1)) / RAD;
  };
}
/* A point a given angular distance (deg) along a bearing (rad) from a centre point (deg) */
function destination(lat, lon, dist, bearing) {
  const p1 = lat * RAD, l1 = lon * RAD, d = dist * RAD;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(bearing));
  const l2 = l1 + Math.atan2(Math.sin(bearing) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [l2 / RAD, p2 / RAD];
}

function renderEarth(W, H, topInset, bottomInset) {
  const now = selectedInstant();
  const tz = state.place.tz;
  moonSpot = null;
  loadEarthData();
  loadFeeds();

  // Screensaver: the whole scene wanders slowly so no edge sits in one place
  const st = saver ? (performance.now() - saver.start) / 1000 : 0;
  const shift = saver ? { x: W * 0.08 * Math.sin(st / 37), y: H * 0.05 * Math.sin(st / 29 + 1) } : { x: 0, y: 0 };
  // in the screensaver the stars pan as the globe turns, plus a slow steady drift
  const starPan = saver ? {
    x: shift.x * 0.4 - ((globeTurn ? globeTurn.lon : 0) * W) / 360 - st * 3,
    y: shift.y * 0.4 + ((globeTurn ? globeTurn.lat : 0) * H) / 360,
  } : { x: 0, y: 0 };
  // Space: dark paper with a scatter of stars
  ctx.fillStyle = '#1b2040';
  ctx.fillRect(0, 0, W, H);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 140; i++) {
    const x = (((rnd() * W + starPan.x) % W) + W) % W, y = (((rnd() * H + starPan.y) % H) + H) % H;
    const r = rnd() < 0.12 ? 1.6 : 0.9;
    ctx.fillStyle = `rgba(255,248,234,${0.35 + rnd() * 0.5})`;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }

  const santa = santaAt(now);
  // Globe size and position: between the top bar and the timeline card, leaving room for Santa's caption on phones
  const top = saver ? H * 0.06 : topInset - 10;
  const bottom = saver ? H * 0.94 - 64 : bottomInset - (santa && isPhone() ? 56 : 20);
  const R = Math.max(60, Math.min(W * 0.44, (bottom - top) / 2 - 6)) * globeZoom;
  if (globeZoom >= 2) loadEarthDetail();
  const cx = W / 2 + shift.x, cy = top + (bottom - top) / 2 + shift.y;

  if (!santa) santaFollow = false;
  if (santaFollow && santa && !saver) globeTurn = { lat: clamp(santa.pos[0], -85, 85), lon: santa.pos[1] };
  const c0 = globeTurn || { lat: state.place.lat, lon: state.place.lon };
  const p0 = c0.lat * RAD, l0 = c0.lon * RAD;
  const sp0 = Math.sin(p0), cp0 = Math.cos(p0);
  // Orthographic projection; points round the back are pushed out to the rim
  const project = (lon, lat) => {
    const p = lat * RAD, dl = lon * RAD - l0;
    const cp = Math.cos(p), sp = Math.sin(p), cdl = Math.cos(dl);
    let x = cp * Math.sin(dl);
    let y = cp0 * sp - sp0 * cp * cdl;
    const z = sp0 * sp + cp0 * cp * cdl;
    if (z < 0) { const k = 1 / (Math.hypot(x, y) || 1); x *= k; y *= k; }
    return { x: cx + x * R, y: cy - y * R, front: z >= 0 };
  };
  const ring = (pts) => {
    ctx.beginPath();
    pts.forEach(([lon, lat], i) => { const q = project(lon, lat); i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y); });
    ctx.closePath();
  };

  // The sea: a paper disc lifted off the page
  withShadow(24, 10, 0.5, () => {
    ctx.fillStyle = rgb([84, 140, 186]);
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();
  });

  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.clip();

  // Faint lines of latitude: equator, tropics and polar circles
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 4]);
  for (const lat of [0, 23.44, -23.44, 66.56, -66.56]) {
    ctx.strokeStyle = lat === 0 ? 'rgba(255,248,234,0.45)' : 'rgba(255,248,234,0.25)';
    ctx.beginPath();
    let pen = false;
    for (let lon = -180; lon <= 180; lon += 3) {
      const q = project(lon, lat);
      if (!q.front) { pen = false; continue; }
      pen ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y);
      pen = true;
    }
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Land: cut-paper shapes; the icy ones (Antarctica, Greenland) in white paper
  if (earthData) {
    const rings = globeZoom >= (lowPower() ? 3 : 2) && earthDetail ? earthDetail : earthData.land;
    // the point at the middle of the view, as a unit vector
    const vc = [cp0 * Math.cos(l0), cp0 * Math.sin(l0), sp0];
    const cl0 = Math.cos(l0), sl0 = Math.sin(l0);
    // how far from the middle (radians) is still on screen
    const reach = Math.min(Math.PI / 2, Math.asin(clamp(Math.hypot(W, H) / 2 / R, 0, 1)) + 0.05);
    for (const icy of [false, true]) {
      ctx.beginPath();
      for (const rg of rings) {
        if (rg.icy !== icy) continue;
        const d = Math.acos(clamp(rg.c[0] * vc[0] + rg.c[1] * vc[1] + rg.c[2] * vc[2], -1, 1));
        if (d - rg.rad > reach) continue;
        // rotate each point's unit vector into view (same result as project(), without trig)
        // Points round the back are pushed out to the rim, and runs of them follow the rim
        // (a straight line between two rim points could cut right across the globe)
        const v = rg.v, n = v.length;
        const wrap = (t) => t - Math.round(t / (2 * Math.PI)) * 2 * Math.PI;
        let px = 0, py = 0, back = false, ba = 0, pa = 0, a0 = 0, back0 = false, sweep = 0;
        const rimTo = (a) => { // along the rim from angle ba to a, the short way
          const dA = wrap(a - ba);
          ctx.arc(cx, cy, R, -ba, -(ba + dA), dA > 0);
          sweep += dA; ba = pa = ba + dA;
          px = cx + Math.cos(ba) * R; py = cy - Math.sin(ba) * R;
        };
        for (let i = 0; i < n; i += 3) {
          const u = v[i] * cl0 + v[i + 1] * sl0;
          let x = v[i + 1] * cl0 - v[i] * sl0;
          let y = cp0 * v[i + 2] - sp0 * u;
          const behind = sp0 * v[i + 2] + cp0 * u < 0;
          if (behind) { const k = 1 / (Math.hypot(x, y) || 1); x *= k; y *= k; }
          const a = Math.atan2(y, x);
          const qx = cx + x * R, qy = cy - y * R;
          if (!i) { ctx.moveTo(qx, qy); px = qx; py = qy; back = back0 = behind; ba = pa = a0 = a; continue; }
          if (behind && back) {
            if (Math.abs(wrap(a - ba)) * R >= 1.2) rimTo(a); // under a pixel: not worth a point
            continue;
          }
          if (Math.abs(qx - px) + Math.abs(qy - py) < 1.2) continue;
          ctx.lineTo(qx, qy);
          sweep += wrap(a - pa); pa = a; px = qx; py = qy;
          back = behind; if (behind) ba = a;
        }
        if (back && back0) rimTo(a0); else sweep += wrap(a0 - pa);
        ctx.closePath();
        // If the land also covers the point straight behind the globe, its outline wraps right
        // round the rim and would fill the sea instead of the land: a whole-rim circle the
        // other way round puts it right
        if (Math.PI - d < rg.rad && Math.abs(sweep) > Math.PI && ringContains(rg, [-vc[0], -vc[1], -vc[2]])) {
          ctx.moveTo(cx + R, cy);
          ctx.arc(cx, cy, R, 0, Math.PI * 2, sweep < 0);
          ctx.closePath();
        }
      }
      withShadow(5, 2, 0.3, () => {
        ctx.fillStyle = icy ? rgb([238, 240, 236]) : rgb([126, 172, 104]);
        ctx.fill();
      });
    }
  }

  // Night: stacked sheets of dark paper for each stage of twilight, each a cap
  // round the point opposite the sun, clipped properly at the globe's rim
  const ss = subsolarPoint(now);
  const anti = { lat: -ss.lat, lon: ss.lon + 180 };
  const toView = (lon, lat) => {
    const p = lat * RAD, dl = lon * RAD - l0, cp = Math.cos(p), sp = Math.sin(p);
    return { x: cp * Math.sin(dl), y: cp0 * sp - sp0 * cp * Math.cos(dl), z: sp0 * sp + cp0 * cp * Math.cos(dl) };
  };
  const scr = (v) => [cx + v.x * R, cy - v.y * R];
  // Build the visible part of a cap (centre lat/lon, angular radius r) as a path.
  // Returns false when none of it faces us.
  const capPath = (lat, lon, r) => {
    const cv = toView(lon, lat), cosr = Math.cos(r * RAD);
    const inCap = (u) => u.x * cv.x + u.y * cv.y + u.z * cv.z > cosr;
    const N = 240;
    const vs = [];
    for (let i = 0; i < N; i++) { const [lo, la] = destination(lat, lon, r, (i / N) * Math.PI * 2); vs.push(toView(lo, la)); }
    const front = vs.map((v) => v.z >= 0);
    ctx.beginPath();
    if (front.every((f) => !f)) {
      // The whole rim lies behind: the visible face is either all inside the cap or all outside
      if (cv.z > cosr) { ctx.arc(cx, cy, R, 0, Math.PI * 2); return true; }
      return false;
    }
    if (front.every(Boolean)) {
      vs.forEach((v, i) => { const [x, y] = scr(v); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.closePath();
      return true;
    }
    // Start just after a point where the boundary comes round to the front
    let s0 = 0;
    while (!(front[s0] && !front[(s0 - 1 + N) % N])) s0++;
    const limbAngle = (a, b) => { const t = a.z / (a.z - b.z); return Math.atan2(a.y + (b.y - a.y) * t, a.x + (b.x - a.x) * t); };
    const limbTo = (a0, a1) => {
      // walk round the rim from a0 to a1, whichever way stays inside the cap
      let d = a1 - a0;
      d = ((d % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI); // anticlockwise sweep (view coords)
      const mid = a0 + d / 2;
      if (!inCap({ x: Math.cos(mid), y: Math.sin(mid), z: 0 })) d -= 2 * Math.PI; // go the other way
      const steps = Math.max(2, Math.ceil(Math.abs(d) / (2 * RAD)));
      for (let k = 1; k <= steps; k++) { const a = a0 + (d * k) / steps; ctx.lineTo(cx + Math.cos(a) * R, cy - Math.sin(a) * R); }
    };
    let started = false, exitA = null;
    for (let k = 0; k < N; k++) {
      const i = (s0 + k) % N, prev = (i - 1 + N) % N;
      if (front[i] && !front[prev]) {
        const a = limbAngle(vs[prev], vs[i]);
        if (!started) { ctx.moveTo(cx + Math.cos(a) * R, cy - Math.sin(a) * R); started = true; }
        else limbTo(exitA, a);
      }
      if (front[i]) { const [x, y] = scr(vs[i]); ctx.lineTo(x, y); }
      const next = (i + 1) % N;
      if (front[i] && !front[next]) exitA = limbAngle(vs[i], vs[next]);
    }
    // close round the rim back to the start
    const first = limbAngle(vs[(s0 - 1 + N) % N], vs[s0]);
    limbTo(exitA, first);
    ctx.closePath();
    return true;
  };
  for (const h of [-0.833, -6, -12, -18]) {
    withShadow(10, 0, 0.45, () => {
      ctx.fillStyle = 'rgba(16,20,46,0.26)';
      if (capPath(anti.lat, anti.lon, 90 + h)) ctx.fill();
    });
  }

  drawAurora(now, project, sunAltAt(ss), R);

  // City lights on the dark side
  const sunAlt = sunAltAt(ss);
  const named = [];
  const cardCity = saver ? saver.city : picked; // the card names it, so its label steps aside
  if (earthData) {
    if (globeZoom >= 3 && !santa) { // (Santa's own towns and presents cover Ireland while he is out)
      for (const t of HOME_TOWNS) {
        const [cname, , lat, lon, , left] = t;
        if (Math.hypot(state.place.lat - lat, state.place.lon - lon) < 0.1 || (cardCity && cardCity.name === cname)) continue;
        const q = project(lon, lat);
        if (q.front && q.x > 20 && q.x < W - 20 && q.y > top && q.y < bottom) named.push({ q, cname, city: tourCity(t), left, lit: sunAlt(lon, lat) > -0.833 });
      }
    }
    const homeCount = named.length;
    const minPop = cityMinPop();
    const lights = [[], [], []];
    for (const row of earthData.cities) {
      const [lon, lat, pop, cname] = row;
      if (pop < minPop) break; // sorted by size
      const isHere = Math.abs(lat - state.place.lat) < 0.4 && Math.abs(lon - state.place.lon) < 0.6;
      const onIsland = santa && lat > 51.3 && lat < 55.5 && lon > -10.7 && lon < -5.4;
      const isTour = cardCity && cardCity.name === cname && sameSpot(cardCity, { lat, lon });
      if (globeZoom >= 3 && named.length < 12 + homeCount && !isHere && !onIsland && !isTour && cname !== 'Dublin' && !HOME_TOWNS.some((t) => t[0] === cname)) {
        const q = project(lon, lat);
        if (q.front && q.x > 20 && q.x < W - 20 && q.y > top && q.y < bottom) named.push({ q, cname, city: rowCity(row), lit: sunAlt(lon, lat) > -0.833 });
      }
      const a = sunAlt(lon, lat);
      if (a > -4) continue;
      const q = project(lon, lat);
      if (!q.front) continue;
      const k = clamp((-a - 4) / 8, 0, 1);
      const r = clamp(Math.log10(pop) - 4.6, 0.7, 2.6);
      lights[Math.min(2, Math.floor(k * 3))].push(q.x, q.y, r);
    }
    // drawn in three batches by brightness rather than one fill per city
    lights.forEach((pts, b) => {
      if (!pts.length) return;
      ctx.fillStyle = `rgba(255,214,110,${0.45 + 0.25 * b})`;
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 3) { ctx.moveTo(pts[i] + pts[i + 2], pts[i + 1]); ctx.arc(pts[i], pts[i + 1], pts[i + 2], 0, Math.PI * 2); }
      ctx.fill();
    });
  }
  ctx.restore();

  // Rim catching the light
  ctx.strokeStyle = 'rgba(255,248,234,0.55)';
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();

  // Dots for cities to tap: the tour's at any zoom, and every one that is named
  cityLabels = [];
  if (!saver && !TV) {
    ctx.fillStyle = rgb(PAPER);
    ctx.strokeStyle = '#3a2f1c';
    ctx.lineWidth = 1;
    const dots = SAVER_TOUR.filter((c) => !sameSpot(state.place, { lat: c[2], lon: c[3] })).map((c) => project(c[3], c[2])).filter((q) => q.front);
    for (const q of [...dots, ...named.map((n) => n.q)]) { ctx.beginPath(); ctx.arc(q.x, q.y, 2.4, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
  }

  // City names when zoomed in close
  for (const { q, cname, city, left, lit } of named) {
    if (Math.hypot(q.x - cx, q.y - cy) > R) continue;
    ctx.font = `700 11px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = lit ? 'rgba(255,248,234,0.8)' : 'rgba(16,20,46,0.8)';
    const tw = ctx.measureText(cname).width, tx = left ? q.x - 5 - tw : q.x + 5;
    ctx.strokeText(cname, tx, q.y);
    ctx.fillStyle = lit ? '#3a2f1c' : 'rgba(255,230,170,0.95)';
    ctx.fillText(cname, tx, q.y);
    cityLabels.push({ x: left ? tx : q.x, y: q.y, w: tw + 5, city });
  }

  // The moon: where it is overhead, and a silver thread round the half of the world where it is up
  const mpos = moonAt(now);
  const sublunar = (() => {
    const [lo, la] = destination(state.place.lat, state.place.lon, 90 - mpos.altitude, mpos.azimuth * RAD);
    return { lat: la, lon: ((lo + 540) % 360) - 180 };
  })();
  if (state.showMoon) {
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.clip();
    ctx.strokeStyle = 'rgba(214,219,234,0.8)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    let pen = false;
    for (let i = 0; i <= 360; i++) {
      const [lo, la] = destination(sublunar.lat, sublunar.lon, 90, (i / 360) * Math.PI * 2);
      const q = project(lo, la);
      if (!q.front) { pen = false; continue; }
      pen ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y);
      pen = true;
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // Sun and moon markers. When one is round the back, a faded marker sits at the rim
  // (or the screen's edge) in its direction.
  const marker = (lat, lon) => {
    const v = toView(lon, lat);
    if (v.z >= 0) return { x: cx + v.x * R, y: cy - v.y * R, front: true };
    const a = Math.atan2(-v.y, v.x);
    let d = R + 22;
    // keep it on screen
    const lim = (lo, hi, c, dir) => (dir > 0 ? (hi - c) / dir : dir < 0 ? (lo - c) / dir : Infinity);
    d = Math.min(d, lim(24, W - 24, cx, Math.cos(a)), lim(top + 10, bottom - 10, cy, Math.sin(a)));
    return { x: cx + Math.cos(a) * d, y: cy + Math.sin(a) * d, front: false };
  };

  drawFeeds(now, project, sunAlt, W, H);
  drawFireworks(now, project, W, H);
  drawSatsOnGlobe(now, project, marker, R, W, H);

  // Santa: a gold trail of where he has been, presents in the towns he has visited, and his sleigh
  if (santa) {
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.clip();
    ctx.strokeStyle = 'rgba(255,214,110,0.9)';
    ctx.lineWidth = 2;
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    let pen = false;
    for (let i = 1; i < santa.trail.length; i++) {
      const a = santa.trail[i - 1], b = santa.trail[i];
      const n = Math.max(2, Math.ceil(Math.hypot(b[0] - a[0], (b[1] - a[1]) * Math.cos(a[0] * RAD)) / 0.5));
      for (let k = 0; k <= n; k++) {
        const [la, lo] = slerp(a, b, k / n);
        const q = project(lo, la);
        if (!q.front) { pen = false; continue; }
        pen ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y);
        pen = true;
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);
    const gs = clamp(R * 0.012, 4, 10);
    santa.towns.forEach((t, i) => {
      if (i >= santa.visited) return;
      const q = project(t.pos[1], t.pos[0]);
      if (q.front) paperGift(q.x, q.y, gs);
    });
    // the town he's in (or heading for), in bold beside its present
    if (santa.town && globeZoom >= 3) {
      const q = project(santa.town.pos[1], santa.town.pos[0]);
      if (q.front) {
        ctx.font = `800 13px ${FONT}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round'; ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(16,20,46,0.85)';
        ctx.strokeText(santa.town.name, q.x + gs + 6, q.y + gs * 1.6);
        ctx.fillStyle = '#ffd98a';
        ctx.fillText(santa.town.name, q.x + gs + 6, q.y + gs * 1.6);
      }
    }
    ctx.restore();
    const sq0 = project(santa.pos[1], santa.pos[0]);
    if (sq0.front) {
      const ahead = project(santa.next[1], santa.next[0]);
      const flip = ahead.front && Math.abs(ahead.x - sq0.x) > 0.5 ? ahead.x < sq0.x : false;
      const ss0 = clamp(R * 0.022, 8, 18);
      paperSleigh(sq0.x, sq0.y - ss0 * 0.6, ss0, flip);
    }
  }

  // A paper card beside a city with its name, country, local time and weather: used by the
  // screensaver tour, and for a city picked on the globe (which also gets a close button)
  const cityCard = (c, show, closable) => {
    const q = project(c.lon, c.lat);
    if (!q.front || q.x < 0 || q.x > W || q.y < 0 || q.y > H) return null;
    ctx.save();
    ctx.globalAlpha = show;
    const time = fmtTime(now, c.tz);
    const day = new Intl.DateTimeFormat(undefined, { timeZone: c.tz, weekday: 'long' }).format(now);
    // the weather is for right now, so it is left off when another time is being shown
    const wx = saver || state.live ? weatherText(cityWeather(c.lat, c.lon)) : '';
    const ny = newYearText(now, c.tz); // on 31 December, how long to midnight
    const f1 = `800 30px ${FONT}`, f2 = `800 46px ${FONT}`, f3 = `600 15px ${FONT}`, f4 = `700 19px ${FONT}`;
    ctx.font = f1; let w = ctx.measureText(c.name).width + (closable ? 26 : 0);
    ctx.font = f2; const tw = ctx.measureText(time).width;
    ctx.font = f3; w = Math.max(w, tw + 10 + ctx.measureText(day).width, c.country ? ctx.measureText(c.country).width : 0);
    ctx.font = f4; w = Math.max(w, ctx.measureText(wx).width, ctx.measureText(ny).width);
    // lines: name, country, time (with the weekday beside it), New Year, weather
    let y = 42;
    const yCountry = c.country ? (y += 24) : 0;
    const yTime = (y += 50);
    const yNy = ny ? (y += 30) : 0;
    const yWx = wx ? (y += ny ? 26 : 30) : 0;
    const k = closable ? Math.min(isPhone() ? 0.78 : 0.85, (W - 24) / (w + 44)) : Math.min(1, (W - 24) / (w + 44)); // smaller while browsing
    const cw = (w + 44) * k, ch = (y + 22) * k;
    // card to the right of the city, or the left if that runs off screen
    // (lower down while there are fireworks over it, to leave them in view)
    const party = (newYearAt(now, c.tz) || {}).since >= 0;
    const beside = party ? q.y - 16 : q.y - ch / 2;
    let x0 = q.x + 26, y0 = clamp(beside, 20, H - ch - 20);
    if (x0 + cw > W - 20) x0 = q.x - 26 - cw;
    if (closable || W < 700) {
      // whichever side is clear of the screen's edges and of the cards and buttons over the globe
      const origin = canvas.getBoundingClientRect();
      const blocks = ['moon-card', 'earth-card', 'side-ctl'].map((id) => $(id).getBoundingClientRect()).filter((b) => b.width)
        .map((b) => ({ l: b.left - origin.left - 6, r: b.right - origin.left + 6, t: b.top - origin.top - 6, b: b.bottom - origin.top + 6 }));
      const lo = topInset, hi = Math.max(lo, (saver ? H - 20 : bottomInset - 10) - ch); // (the screensaver has no controls)
      const midX = clamp(q.x - cw / 2, 12, W - 12 - cw), midY = clamp(beside, lo, hi);
      const spots = [[q.x + 22, midY], [q.x - 22 - cw, midY], [midX, q.y - 20 - ch], [midX, q.y + 20]];
      if (party) spots.splice(2, 2, spots[3], spots[2]);
      const overlap = ([x, yy]) => blocks.reduce((sum, b) => sum
        + Math.max(0, Math.min(x + cw, b.r) - Math.max(x, b.l)) * Math.max(0, Math.min(yy + ch, b.b) - Math.max(yy, b.t)), 0);
      const fits = ([x, yy]) => x >= 12 && x + cw <= W - 12 && yy >= lo && yy <= hi;
      [x0, y0] = spots.find((p) => fits(p) && !overlap(p)) || spots.find(fits) || [clamp(q.x + 22, 12, W - 12 - cw), midY];
    }
    ctx.save();
    ctx.translate(x0, y0);
    ctx.scale(k, k);
    withShadow(10, 4, 0.45, () => { ctx.fillStyle = rgb(PAPER); ctx.beginPath(); ctx.roundRect(0, 0, cw / k, ch / k, 10); ctx.fill(); });
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#3a2f1c'; ctx.font = f1; ctx.fillText(c.name, 22, 42);
    if (c.country) { ctx.fillStyle = '#6b5d4c'; ctx.font = f3; ctx.fillText(c.country, 22, yCountry); }
    ctx.fillStyle = '#c0582a'; ctx.font = f2; ctx.fillText(time, 20, yTime);
    ctx.fillStyle = '#6b5d4c'; ctx.font = f3; ctx.fillText(day, 20 + tw + 10, yTime);
    if (ny) { ctx.fillStyle = '#7a3b8f'; ctx.font = f4; ctx.fillText(ny, 22, yNy); }
    if (wx) { ctx.fillStyle = '#3a2f1c'; ctx.font = f4; ctx.fillText(wx, 22, yWx); }
    if (closable) {
      const xx = cw / k - 20;
      ctx.strokeStyle = '#6b5d4c'; ctx.lineWidth = 2.5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(xx - 5, 15); ctx.lineTo(xx + 5, 25); ctx.moveTo(xx + 5, 15); ctx.lineTo(xx - 5, 25); ctx.stroke();
    }
    ctx.restore();
    // pin on the city
    withShadow(3, 1, 0.4, () => { ctx.fillStyle = SUN; ctx.beginPath(); ctx.arc(q.x, q.y, 7, 0, Math.PI * 2); ctx.fill(); });
    ctx.strokeStyle = rgb(PAPER); ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(q.x, q.y, 7, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    return { x: x0, y: y0, w: cw, h: ch, text: [c.name, c.country, `${time} ${day}`, ny, wx].filter(Boolean).join(', ') };
  };
  const tourCard = saver && saver.city && saver.city.show > 0.01 ? cityCard(saver.city, saver.city.show, false) : null;

  const body = Math.max(6, Math.min(14, R * 0.035));
  if (state.showMoon) {
    const mm = marker(sublunar.lat, sublunar.lon);
    const sv = toView(ss.lon, ss.lat), mv = toView(sublunar.lon, sublunar.lat);
    const litAngle = Math.atan2(-(sv.y - mv.y), sv.x - mv.x);
    const il = getMoonIllumination(new Date(now));
    // (in the screensaver, off-screen markers are left out when zoomed in: they'd sit at a screen edge)
    if (mm.front || !(saver && globeZoom > 1.3)) {
      const mr = body * (saver ? 1.6 : 1.1); // bigger from across the room, so its shape shows
      paperMoon(mm.x, mm.y, mr, il.fraction, litAngle, !mm.front);
      if (mm.x > 0 && mm.x < W && mm.y > topInset - 34 && mm.y < bottomInset) moonSpot = { x: mm.x, y: mm.y };
      // its phase underneath, or above if the tour's city card is in the way (or not at all)
      const size = saver ? 14 : 11, text = `${moonPhaseName(il.phase)} · ${Math.round(il.fraction * 100)}%`;
      ctx.save();
      ctx.font = `800 ${size}px ${FONT}`;
      const half = ctx.measureText(text).width / 2 + 4;
      const clear = (y) => !tourCard || mm.x + half < tourCard.x || mm.x - half > tourCard.x + tourCard.w
        || y + size < tourCard.y || y - size > tourCard.y + tourCard.h;
      const ly = [mm.y + mr + size, mm.y - mr - size].find(clear);
      if (!mm.front) ctx.globalAlpha = 0.7;
      if (ly !== undefined) satLabel(text, mm.x, ly, true, size);
      ctx.restore();
    }
  }

  // The sun, where it is overhead
  const sq = marker(ss.lat, ss.lon);
  ctx.save();
  if (!sq.front) ctx.globalAlpha = saver && globeZoom > 1.3 ? 0 : 0.55;
  if (ctx.globalAlpha > 0) {
    const sr = body;
    withShadow(6, 2, 0.35, () => {
      ctx.fillStyle = SUN_RAYS;
      ctx.beginPath();
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2, rr = i % 2 ? sr * 1.05 : sr * 1.6;
        ctx.lineTo(sq.x + rr * Math.cos(a), sq.y + rr * Math.sin(a));
      }
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = SUN;
      ctx.beginPath(); ctx.arc(sq.x, sq.y, sr, 0, Math.PI * 2); ctx.fill();
    });
  }
  ctx.restore();

  // The chosen place: a pin with its name
  const pq = project(state.place.lon, state.place.lat);
  // in the screensaver tour the city cards carry the pins, so the place's own pin steps aside
  if (pq.front && !(saver && saver.city)) {
    withShadow(4, 2, 0.4, () => {
      ctx.fillStyle = SUN;
      ctx.strokeStyle = '#3a2f1c';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(pq.x, pq.y, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    });
    const f = `800 12px ${FONT}`;
    ctx.font = f;
    const tw = ctx.measureText(state.place.name).width + 18;
    // (the tour's own card names it when the screensaver is stopped here)
    const tourHere = saver && saver.city && saver.city.name === state.place.name && saver.city.show > 0.2;
    if (!tourHere && !(picked && picked.here)) {
      // above the pin, or shifted to one side if that would cover another city's name
      const spots = [[pq.x - tw / 2, pq.y - 22], [pq.x - 2, pq.y - 22], [pq.x + 2 - tw, pq.y - 22], [pq.x - tw / 2, pq.y + 22], [pq.x - 2, pq.y + 22]];
      const clear = ([x, y]) => !cityLabels.some((l) => x < l.x + l.w + 4 && x + tw > l.x - 4 && Math.abs(y - l.y) < 17);
      const [tx, ty] = spots.find(clear) || spots[0];
      paperTag(tx, ty, state.place.name, rgb(PAPER), '#3a2f1c', f);
      cityLabels.unshift({ x: tx, y: ty, w: tw, city: placeCity() });
    }
  }

  // Day or night where you are, and what comes next: captioned in the screensaver, and read out by screen readers
  const alt = sunAt(now).altitude;
  const name = state.place.name;
  let text;
  if (day.times.alwaysUp || (!day.rise && !day.set && alt > 0)) text = `Midnight sun in ${name}`;
  else if (!day.rise && !day.set && alt <= 0) text = `Polar night in ${name}`;
  else if (alt > -0.833) text = `Daylight in ${name}${day.set && day.set > now ? ` · sunset ${fmtTime(day.set, tz)}` : ''}`;
  else if (alt > -6) text = `Twilight in ${name}`;
  else {
    // the next sunrise: today's if it is still to come, otherwise tomorrow's
    const next = day.rise && day.rise > now ? day.rise
      : +getTimes(new Date(now + 864e5), state.place.lat, state.place.lon).sunrise || null;
    text = `Night in ${name}${next && next > now ? ` · sunrise ${fmtTime(next, tz)}` : ''}`;
  }
  const sub = `Sun overhead at ${Math.abs(ss.lat).toFixed(1)}° ${ss.lat >= 0 ? 'N' : 'S'}, ${Math.abs(ss.lon).toFixed(0)}° ${ss.lon >= 0 ? 'E' : 'W'}`;
  const moonUp = mpos.altitude > 0;
  const sub2 = state.showMoon ? `Moon ${moonUp ? 'up' : 'down'} in ${name} · overhead at ${Math.abs(sublunar.lat).toFixed(1)}° ${sublunar.lat >= 0 ? 'N' : 'S'}, ${Math.abs(sublunar.lon).toFixed(0)}° ${sublunar.lon >= 0 ? 'E' : 'W'}` : '';
  // One paper card under the globe; outside the screensaver, only Santa's progress on phones (wider screens have it in the Earth card)
  const f1 = `800 13px ${FONT}`, f2 = `600 11px ${FONT}`;
  const lines = saver ? [[text, f1, '#3a2f1c'], [sub, f2, '#6b5d4c']] : [];
  if (saver && sub2) lines.push([sub2, f2, '#4c5470']);
  if (santa && (saver || isPhone())) lines.push([santaText(santa, tz), `800 12px ${FONT}`, '#b03a2e']);
  let cw = 0;
  for (const [t, f] of lines) { ctx.font = f; cw = Math.max(cw, ctx.measureText(t).width); }
  cw = Math.min(cw + 24, W - 16);
  const ch = 12 + 18 + (lines.length - 1) * 15;
  const capTop = saver ? cy + R + 14 : Math.min(cy + R + 12, bottomInset - 14 - ch);
  const capAlpha = saver ? clamp(1 - (globeZoom - 1.1) / 0.4, 0, 1) : lines.length ? 1 : 0;
  ctx.save();
  ctx.globalAlpha = capAlpha;
  if (capAlpha > 0) withShadow(6, 2, 0.35, () => {
    ctx.fillStyle = rgb(PAPER);
    ctx.beginPath(); ctx.roundRect(cx - cw / 2, capTop, cw, ch, 8); ctx.fill();
  });
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach(([t, f, col], i) => {
    ctx.font = f;
    ctx.fillStyle = col;
    if (capAlpha > 0) ctx.fillText(t, cx, capTop + 15 + (i ? 18 + (i - 1) * 15 : 0), cw - 12);
  });
  ctx.restore();

  // The picked city's card, on top of everything else on the globe
  cardBox = saver ? null : pickedSat ? drawSatCard(now, W, topInset, bottomInset - 10)
    : pickedFeed ? drawFeedCard(now, W, topInset, bottomInset - 10) : picked ? cityCard(picked, 1, true) : null;

  // Paper grain over everything
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (!lowPower()) {
    ctx.fillStyle = grainPattern();
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.restore();

  placeMoonPop();

  // Zoom and recentre buttons
  $('globe-ctl').hidden = !!saver;
  $('zoom-in').disabled = globeZoom >= ZOOM_MAX;
  $('zoom-out').disabled = globeZoom <= 1;
  $('recentre').disabled = !globeTurn && globeZoom === 1;
  $('recentre').setAttribute('aria-label', `Back to the whole globe, centred on ${name}`);

  earthView = { cx, cy, R, project };
  canvas.setAttribute('aria-label', `Globe centred on ${name}: ${text}. ${sub}. ${sub2}${cardBox ? `. Card: ${cardBox.text}` : ''}`);
}
let earthView = null;

/* The moon card pops up above the moon when it is clicked or tapped */
function placeMoonPop() {
  const card = $('moon-card');
  if (!card.classList.contains('pop')) return;
  if (TV || saver || !state.showMoon || (state.view === 'earth' && !moonSpot)) { closeMoonPop(); return; }
  const w = card.offsetWidth, h = card.offsetHeight;
  const vw = window.innerWidth, vh = window.innerHeight;
  const m = moonSpot || { x: vw / 2, y: vh / 2 };
  const left = clamp(m.x - w / 2, 8, vw - w - 8);
  let top = m.y - 24 - h;                      // above the moon
  if (top < 8) top = m.y + 24;                 // no room: hang it below
  top = clamp(top, 8, vh - h - 8);
  card.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px) rotate(-0.5deg)`;
}
/* Whether a pointer is on the moon, with more reach for fingers */
function moonNear(e) {
  if (!moonSpot || TV || saver) return false;
  const r = canvas.getBoundingClientRect();
  return Math.hypot(e.clientX - r.left - moonSpot.x, e.clientY - r.top - moonSpot.y) < (e.pointerType === 'mouse' ? 18 : 28);
}
function toggleMoonPop() {
  if ($('moon-card').classList.contains('pop')) closeMoonPop(); else openMoonPop();
}
function openMoonPop() {
  $('moon-card').classList.add('pop');
  placeMoonPop();
}
/* ---------- Santa (24–25 December, Irish time) ---------- */
/* His round of the island of Ireland: down the east coast, along the south, up the west,
   back through the midlands, and out over Donegal. [name, lat, lon] */
const SANTA_TOWNS = [
  ['Derry', 55.00, -7.31], ['Coleraine', 55.13, -6.67], ['Ballymena', 54.86, -6.28], ['Belfast', 54.60, -5.93],
  ['Lisburn', 54.52, -6.06], ['Armagh', 54.35, -6.65], ['Newry', 54.18, -6.34], ['Dundalk', 54.00, -6.41],
  ['Drogheda', 53.72, -6.35], ['Swords', 53.46, -6.22], ['Dublin', 53.35, -6.26], ['Bray', 53.20, -6.10],
  ['Wicklow', 52.98, -6.05], ['Gorey', 52.68, -6.29], ['Wexford', 52.34, -6.46], ['Waterford', 52.26, -7.11],
  ['Clonmel', 52.36, -7.70], ['Cork', 51.90, -8.48], ['Kinsale', 51.71, -8.52], ['Bantry', 51.68, -9.45],
  ['Killarney', 52.06, -9.50], ['Tralee', 52.27, -9.70], ['Limerick', 52.66, -8.63], ['Ennis', 52.84, -8.99],
  ['Galway', 53.27, -9.06], ['Athlone', 53.42, -7.94], ['Tullamore', 53.27, -7.49], ['Portlaoise', 53.03, -7.30],
  ['Kilkenny', 52.65, -7.24], ['Carlow', 52.84, -6.93], ['Naas', 53.22, -6.67], ['Navan', 53.65, -6.68],
  ['Mullingar', 53.53, -7.34], ['Longford', 53.73, -7.80], ['Castlebar', 53.86, -9.29], ['Westport', 53.80, -9.52],
  ['Ballina', 54.12, -9.16], ['Sligo', 54.28, -8.48], ['Enniskillen', 54.34, -7.63], ['Omagh', 54.60, -7.30],
  ['Donegal', 54.65, -8.11], ['Letterkenny', 54.95, -7.73],
];
// Hours after midnight at the start of 24 December, Irish time
const SANTA_LEAVES = 18, SANTA_REACHES_IRELAND = 22, SANTA_FINISHES = 30, SANTA_HOME = 33;
const NORTH_POLE = [90, -7.31];

/* Great-circle interpolation between two [lat, lon] points */
function slerp(a, b, t) {
  const v = ([la, lo]) => [Math.cos(la * RAD) * Math.cos(lo * RAD), Math.cos(la * RAD) * Math.sin(lo * RAD), Math.sin(la * RAD)];
  const p = v(a), q = v(b);
  const d = Math.acos(clamp(p[0] * q[0] + p[1] * q[1] + p[2] * q[2], -1, 1));
  if (d < 1e-9) return [a[0], a[1]];
  const s1 = Math.sin((1 - t) * d) / Math.sin(d), s2 = Math.sin(t * d) / Math.sin(d);
  const x = s1 * p[0] + s2 * q[0], y = s1 * p[1] + s2 * q[1], z = s1 * p[2] + s2 * q[2];
  return [Math.asin(clamp(z, -1, 1)) / RAD, Math.atan2(y, x) / RAD];
}
const easeInOut = (t) => t * t * (3 - 2 * t);

/* Where Santa is at a moment: null outside 24–25 December (Irish time) */
function santaAt(ms) {
  const tz = 'Europe/Dublin';
  const p = tzParts(ms, tz);
  if (p.m !== 11 || (p.d !== 24 && p.d !== 25)) return null;
  const base = zonedToUtc(p.y, 11, 24, 0, tz);
  const h = (ms - base) / 36e5;
  const at = (hours) => base + hours * 36e5;
  const towns = SANTA_TOWNS.map(([name, lat, lon]) => ({ name, pos: [lat, lon] }));
  const N = towns.length;
  const slot = (SANTA_FINISHES - SANTA_REACHES_IRELAND) / N; // hours per town: half flying, half delivering
  const info = {
    towns, N, base,
    leaves: at(SANTA_LEAVES), reaches: at(SANTA_REACHES_IRELAND), finishes: at(SANTA_FINISHES), home: at(SANTA_HOME),
    arrivalAt: (i) => at(SANTA_REACHES_IRELAND + i * slot + (i ? slot / 2 : 0)),
  };
  const trail = [NORTH_POLE];
  if (h < SANTA_LEAVES) return { ...info, phase: 'ready', pos: NORTH_POLE, visited: 0, trail: [], next: towns[0].pos };
  if (h < SANTA_REACHES_IRELAND) {
    const f = easeInOut((h - SANTA_LEAVES) / (SANTA_REACHES_IRELAND - SANTA_LEAVES));
    const pos = slerp(NORTH_POLE, towns[0].pos, f);
    return { ...info, phase: 'flying', pos, visited: 0, trail: [...trail, pos], next: towns[0].pos };
  }
  if (h < SANTA_FINISHES) {
    const k = (h - SANTA_REACHES_IRELAND) / slot;
    const i = Math.min(N - 1, Math.floor(k));
    const frac = k - i;
    for (let j = 0; j < i; j++) trail.push(towns[j].pos);
    // the first town has no flight before it: he lands straight from the North Pole
    const flying = i > 0 && frac < 0.5;
    const pos = flying ? slerp(towns[i - 1].pos, towns[i].pos, easeInOut(frac / 0.5)) : towns[i].pos;
    if (i > 0 && flying) trail.push(towns[i - 1].pos);
    trail.push(pos);
    const visited = flying ? i : i + 1;
    return { ...info, phase: flying ? 'between' : 'delivering', pos, town: towns[i], visited, trail, next: towns[i].pos };
  }
  for (const t of towns) trail.push(t.pos);
  if (h < SANTA_HOME) {
    const f = easeInOut((h - SANTA_FINISHES) / (SANTA_HOME - SANTA_FINISHES));
    const pos = slerp(towns[N - 1].pos, NORTH_POLE, f);
    return { ...info, phase: 'returning', pos, visited: N, trail: [...trail, pos], next: NORTH_POLE };
  }
  return { ...info, phase: 'home', pos: NORTH_POLE, visited: N, trail: [...trail, NORTH_POLE], next: NORTH_POLE };
}

/* One line of news about Santa, in the chosen place's time zone */
function santaText(s, tz) {
  switch (s.phase) {
    case 'ready': return `🎅 Santa is getting ready at the North Pole · leaves at ${fmtTime(s.leaves, tz)} on Christmas Eve`;
    case 'flying': return `🎅 Santa is flying south from the North Pole · reaches Ireland about ${fmtTime(s.reaches, tz)}`;
    case 'between': return `🎅 Santa is on his way to ${s.town.name} · ${s.visited} of ${s.N} towns done`;
    case 'delivering': return `🎅 Santa is delivering presents in ${s.town.name} · ${s.visited} of ${s.N} towns`;
    case 'returning': return `🎅 All ${s.N} towns done! Santa is flying home to the North Pole`;
    default: return `🎅 Santa is home at the North Pole · Happy Christmas!`;
  }
}

/* A small paper sleigh with two reindeer, facing right (flip for left) */
function paperSleigh(x, y, s, flip) {
  ctx.save();
  ctx.translate(x, y);
  if (flip) ctx.scale(-1, 1);
  withShadow(4, 2, 0.4, () => {
    // harness
    ctx.strokeStyle = '#8a6a3a';
    ctx.lineWidth = Math.max(1, s * 0.08);
    ctx.beginPath(); ctx.moveTo(s * 0.35, -s * 0.05); ctx.lineTo(s * 2.6, -s * 0.25); ctx.stroke();
    // two reindeer
    for (const rx of [s * 1.45, s * 2.45]) {
      ctx.fillStyle = '#9a6b3f';
      ctx.beginPath(); ctx.ellipse(rx, -s * 0.15, s * 0.42, s * 0.2, -0.1, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(rx + s * 0.45, -s * 0.42, s * 0.15, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#9a6b3f';
      ctx.lineWidth = Math.max(1, s * 0.07);
      ctx.beginPath();
      ctx.moveTo(rx + s * 0.35, -s * 0.3); ctx.lineTo(rx + s * 0.42, -s * 0.38); // neck
      ctx.moveTo(rx - s * 0.25, -s * 0.05); ctx.lineTo(rx - s * 0.4, s * 0.25);   // legs, mid-leap
      ctx.moveTo(rx + s * 0.25, -s * 0.05); ctx.lineTo(rx + s * 0.45, s * 0.2);
      ctx.stroke();
      ctx.strokeStyle = '#e8d9b5';
      ctx.beginPath(); // antlers
      ctx.moveTo(rx + s * 0.42, -s * 0.55); ctx.lineTo(rx + s * 0.32, -s * 0.85); ctx.lineTo(rx + s * 0.2, -s * 0.9);
      ctx.moveTo(rx + s * 0.36, -s * 0.74); ctx.lineTo(rx + s * 0.5, -s * 0.86);
      ctx.stroke();
    }
    // sack of presents
    ctx.fillStyle = '#a8865a';
    ctx.beginPath(); ctx.ellipse(-s * 0.75, -s * 0.38, s * 0.32, s * 0.36, 0.2, 0, Math.PI * 2); ctx.fill();
    // Santa
    ctx.fillStyle = '#c8372d';
    ctx.beginPath(); ctx.arc(-s * 0.15, -s * 0.42, s * 0.3, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#f4e9d8';
    ctx.beginPath(); ctx.arc(-s * 0.08, -s * 0.72, s * 0.17, 0, Math.PI * 2); ctx.fill(); // face and beard
    ctx.fillStyle = '#c8372d';
    ctx.beginPath(); ctx.moveTo(-s * 0.25, -s * 0.8); ctx.lineTo(s * 0.1, -s * 0.84); ctx.lineTo(-s * 0.2, -s * 1.08); ctx.fill(); // hat
    // sleigh body and runner
    ctx.fillStyle = '#b8282a';
    ctx.beginPath(); ctx.roundRect(-s, -s * 0.3, s * 1.35, s * 0.55, s * 0.18); ctx.fill();
    ctx.strokeStyle = '#e0b040';
    ctx.lineWidth = Math.max(1.2, s * 0.1);
    ctx.beginPath(); ctx.moveTo(-s * 1.05, s * 0.4); ctx.lineTo(s * 0.35, s * 0.4); ctx.quadraticCurveTo(s * 0.65, s * 0.4, s * 0.6, s * 0.05); ctx.stroke();
  });
  ctx.restore();
}

/* A little wrapped present */
function paperGift(x, y, s) {
  withShadow(2, 1, 0.35, () => {
    ctx.fillStyle = '#c8372d';
    ctx.fillRect(x - s / 2, y - s / 2, s, s);
  });
  ctx.fillStyle = '#e8c04a';
  ctx.fillRect(x - s * 0.1, y - s / 2, s * 0.2, s);
  ctx.fillRect(x - s / 2, y - s * 0.1, s, s * 0.2);
}
let santaFollow = false;

/* ---------- Weather for the screensaver's city cards: Open-Meteo (free, no key) ---------- */
const WEATHER_API = 'https://api.open-meteo.com/v1/forecast';
const WEATHER_FRESH = 20 * 60e3; // refetch after 20 minutes
const weatherCache = new Map();  // 'lat,lon' -> { temp, code, at } or { pending: true }
const WMO = [
  [[0], 'Clear'], [[1], 'Mostly clear'], [[2], 'Partly cloudy'], [[3], 'Cloudy'], [[45, 48], 'Fog'],
  [[51, 53, 55], 'Drizzle'], [[56, 57], 'Freezing drizzle'], [[61], 'Light rain'], [[63], 'Rain'], [[65], 'Heavy rain'],
  [[66, 67], 'Freezing rain'], [[71], 'Light snow'], [[73], 'Snow'], [[75], 'Heavy snow'], [[77], 'Snow grains'],
  [[80, 81], 'Showers'], [[82], 'Heavy showers'], [[85, 86], 'Snow showers'], [[95], 'Thunderstorm'], [[96, 99], 'Thunderstorm, hail'],
];
const weatherName = (code) => (WMO.find(([cs]) => cs.includes(code)) || [0, ''])[1];
const useF = /^en-(US|LR|LIB)$|^en-(BS|BZ|KY|PW)$/i.test(navigator.language || '');
/* Fetch now if missing or stale; returns what we have (or null) */
function cityWeather(lat, lon) {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const w = weatherCache.get(key);
  if (w && (w.pending || Date.now() - w.at < WEATHER_FRESH)) return w.pending ? w.last || null : w;
  weatherCache.set(key, { pending: true, last: w && !w.pending ? w : null, at: Date.now() });
  const url = `${WEATHER_API}?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}&current=temperature_2m,weather_code`;
  fetch(url)
    .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
    .then((d) => weatherCache.set(key, { temp: d.current.temperature_2m, code: d.current.weather_code, at: Date.now() }))
    .then(() => { if (picked && !saver && state.view === 'earth') render(); })
    .catch(() => {
      // try again in a couple of minutes, keeping any older reading meanwhile
      const old = weatherCache.get(key);
      weatherCache.set(key, { pending: true, last: old && old.last, at: Date.now() });
      setTimeout(() => { if (weatherCache.get(key)?.pending) weatherCache.delete(key); }, 120e3);
    });
  return w && !w.pending ? w : null;
}
function weatherText(w) {
  if (!w) return '';
  const t = useF ? `${Math.round(w.temp * 9 / 5 + 32)}°F` : `${Math.round(w.temp)}°C`;
  return [t, weatherName(w.code)].filter(Boolean).join(' · ');
}

/* ---------- Satellites ---------- */
/* Orbits come from CelesTrak and drift, so they are only used within a week of when they
   were measured. satellite.js (assets/) turns them into positions. */
const SATS = [
  { id: 'iss', num: 25544, name: 'ISS', full: 'International Space Station' },
  { id: 'css', num: 48274, name: 'Tiangong', full: 'Tiangong, China’s space station' },
  { id: 'hst', num: 20580, name: 'Hubble', full: 'Hubble Space Telescope' },
];
const SAT_API = 'https://celestrak.org/NORAD/elements/gp.php?FORMAT=tle&CATNR=';
const SAT_FRESH = 8 * 36e5;    // refetch orbits after 8 hours
const SAT_VALID = 7 * 864e5;   // and trust them for a week either side
const EARTH_KM = 6371;
const PASS_MIN_ALT = 10;       // degrees: lower than this, a pass is lost in the haze
let satLib = null, satLoading = false, satTried = 0;
let satRecs = {};              // id → { rec, epoch }
let pickedFeed = null;         // or the earthquake, storm… whose card is open
let pickedSat = null;          // Earth view: the satellite whose card is open
let satSpots = [];             // where they were last drawn, for tapping
let satTracks = {};            // id → { key, pts }, the next orbit's ground track

const validTle = (l) => Array.isArray(l) && /^1 /.test(l[0]) && /^2 /.test(l[1]);
function useTles(tles) {
  const recs = {};
  for (const s of SATS) {
    if (!validTle(tles[s.id])) continue;
    const rec = satLib.twoline2satrec(...tles[s.id]);
    if (!rec.error) recs[s.id] = { rec, epoch: (rec.jdsatepoch - 2440587.5) * 864e5 };
  }
  satRecs = recs;
  satTracks = {};
  passCache.clear();
}
/* Load the library once and the orbits a few times a day; the last ones are kept in the browser */
async function loadSats() {
  if (!state.showSats || satLoading || Date.now() - satTried < 15 * 60e3) return;
  satLoading = true;
  satTried = Date.now();
  try {
    satLib = satLib || await import('./assets/satellite.js');
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('sun-path-orbits') || '{}') || {}; } catch { /* ignore */ }
    const tles = { ...saved.tles };
    if (!Object.keys(satRecs).length) useTles(tles);
    if (!(Date.now() - saved.t < SAT_FRESH)) {
      const got = await Promise.all(SATS.map((s) => fetch(SAT_API + s.num)
        .then((r) => (r.ok ? r.text() : ''))
        .then((x) => x.split(/\r?\n/).filter((l) => /^[12] /.test(l)).map((l) => l.trimEnd()))
        .catch(() => null)));
      SATS.forEach((s, i) => { if (validTle(got[i])) tles[s.id] = got[i]; });
      if (got.every(validTle)) try { localStorage.setItem('sun-path-orbits', JSON.stringify({ t: Date.now(), tles })); } catch { /* ignore */ }
      useTles(tles);
    }
  } catch { /* offline: try again later */ }
  satLoading = false;
  if (day) refresh();
}
/* Whether satellites can be shown at this moment */
const satsOn = (ms) => state.showSats && !state.playing && SATS.some((s) => satUsable(s.id, ms));
const satUsable = (id, ms) => !!satRecs[id] && Math.abs(ms - satRecs[id].epoch) < SAT_VALID;

/* Where a satellite is: the point beneath it, height, speed, and whether the sun reaches it */
function satPos(id, ms) {
  const when = new Date(ms);
  const pv = satLib.propagate(satRecs[id].rec, when);
  if (!pv || !pv.position) return null;
  const gmst = satLib.gstime(when);
  const g = satLib.eciToGeodetic(pv.position, gmst);
  const ecf = satLib.eciToEcf(pv.position, gmst);
  const { decl, H } = solarAngles(ms, 0);
  // the sun's direction, turning with the Earth; in shadow when behind the Earth and within its width
  const s = [Math.cos(decl) * Math.cos(-H), Math.cos(decl) * Math.sin(-H), Math.sin(decl)];
  const along = ecf.x * s[0] + ecf.y * s[1] + ecf.z * s[2];
  const off = Math.sqrt(Math.max(0, ecf.x ** 2 + ecf.y ** 2 + ecf.z ** 2 - along ** 2));
  return {
    lat: g.latitude / RAD, lon: g.longitude / RAD, height: g.height, ecf,
    speed: Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z) * 3600,
    lit: along > 0 || off > EARTH_KM,
  };
}
/* Its direction in the sky from the chosen place */
function satLook(pos) {
  const { lat, lon } = state.place;
  const a = satLib.ecfToLookAngles({ latitude: lat * RAD, longitude: lon * RAD, height: 0 }, pos.ecf);
  return { az: ((a.azimuth / RAD) + 360) % 360, alt: a.elevation / RAD };
}
/* You can see it when it is up and sunlit and your own sky is dark */
function satSeen(id, ms) {
  if (sunAt(ms).altitude > -6) return null;
  const pos = satPos(id, ms);
  if (!pos || !pos.lit) return null;
  const look = satLook(pos);
  return look.alt >= PASS_MIN_ALT ? look : null;
}

/* Visible ISS passes that begin within one UTC day, worked out once per day and place */
const passCache = new Map();
function passesOn(dayNo) {
  const key = `${dayNo}|${state.place.lat}|${state.place.lon}`;
  if (passCache.has(key)) return passCache.get(key);
  const t0 = dayNo * 864e5, out = [], STEP = 30e3, FINE = 5e3;
  let was = satSeen('iss', t0 - STEP);
  for (let t = t0; t < t0 + 864e5; t += STEP) {
    const seen = satSeen('iss', t);
    if (seen && !was) {
      let a = t, b = t;
      while (satSeen('iss', a - FINE)) a -= FINE;
      while (satSeen('iss', b + FINE)) b += FINE;
      let top = { alt: -1 }, topT = a;
      for (let u = a; u <= b; u += FINE) { const l = satSeen('iss', u); if (l && l.alt > top.alt) { top = l; topT = u; } }
      if (b - a >= 60e3 && top.alt >= 15) out.push({ start: a, end: b, from: satSeen('iss', a).az, to: satSeen('iss', b).az, top: top.alt, topT });
    }
    was = seen;
    // nothing to see in daylight: skip ahead in bigger steps
    if (!seen && sunAt(t).altitude > 0) t += 9 * STEP;
  }
  if (passCache.size > 60) passCache.clear();
  passCache.set(key, out);
  return out;
}
/* The pass under way or the next one, as far ahead as the orbit can be trusted */
function nextPass(ms) {
  if (!satUsable('iss', ms)) return null;
  const last = satRecs.iss.epoch + SAT_VALID;
  for (let d = Math.floor(ms / 864e5) - (ms % 864e5 < 36e5 ? 1 : 0); d * 864e5 < last; d++) {
    const p = passesOn(d).find((q) => q.end > ms);
    if (p) return p;
  }
  return null;
}
/* "ISS visible tonight 18:42 · 4 min · look W" */
function passText(p, ms) {
  const tz = state.place.tz;
  if (p.start <= ms) return `ISS visible now · look ${compass(satLook(satPos('iss', ms)).az)}`;
  const a = tzParts(ms, tz), b = tzParts(p.start, tz);
  const days = Math.round((Date.UTC(b.y, b.m, b.d) - Date.UTC(a.y, a.m, a.d)) / 864e5);
  const wd = new Intl.DateTimeFormat(undefined, { timeZone: tz, weekday: 'short' }).format(p.start);
  const when = days === 0 ? (b.h >= 17 ? 'tonight ' : 'today ') : days === 1 ? 'tomorrow ' : `${wd} `;
  return `ISS visible ${when}${fmtTime(p.start, tz)} · ${Math.max(1, Math.round((p.end - p.start) / 60e3))} min · look ${compass(p.from)}`;
}
function updatePassTag(now) {
  const btn = $('iss-pass');
  const p = state.view === 'sky' && !saver && satsOn(now) ? nextPass(now) : null;
  btn.hidden = !p;
  if (!p) return;
  btn.textContent = passText(p, now);
  btn.setAttribute('aria-label', `${btn.textContent}, up to ${Math.round(p.top)}° high. Show it in the sky`);
  btn.classList.toggle('now', p.start <= now);
}

/* Paper cut-outs: a body with solar wings */
function paperSat(id, x, y, s, faded) {
  ctx.save();
  if (faded) ctx.globalAlpha *= 0.6;
  ctx.translate(x, y);
  ctx.rotate(-0.35);
  const box = (l, t, w, h, col) => { ctx.fillStyle = col; ctx.fillRect(l * s, t * s, w * s, h * s); };
  const GOLD = '#f0b04a', BODY = '#fff8ea', BLUE = '#8fb4e8';
  withShadow(4, 2, 0.45, () => {
    if (id === 'iss') {
      box(-1.5, -0.08, 3, 0.16, BODY);
      for (const l of [-1.5, -1.02, 0.66, 1.14]) { box(l, -0.85, 0.36, 0.7, GOLD); box(l, 0.15, 0.36, 0.7, GOLD); }
      box(-0.2, -0.5, 0.4, 1, BODY);
    } else if (id === 'css') {
      box(-1.3, -0.24, 0.85, 0.48, BLUE); box(0.45, -0.24, 0.85, 0.48, BLUE);
      box(-0.5, -0.12, 1, 0.24, BODY); box(-0.16, -0.75, 0.32, 1.3, BODY);
    } else {
      box(-0.9, -0.55, 0.5, 1.1, BLUE); box(0.4, -0.55, 0.5, 1.1, BLUE);
      box(-0.45, -0.06, 0.9, 0.12, BODY); box(-0.26, -0.8, 0.52, 1.6, BODY);
    }
  });
  ctx.restore();
}
function satLabel(text, x, y, dark, size = 11) {
  ctx.font = `800 ${size}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3;
  ctx.strokeStyle = dark ? 'rgba(16,20,46,0.8)' : 'rgba(255,248,234,0.8)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = dark ? '#fff8ea' : '#26283e';
  ctx.fillText(text, x, y);
}

/* Earth view: each satellite over the point beneath it, with the ISS's (or the picked one's) next orbit */
function drawSatsOnGlobe(now, project, marker, R, W, H) {
  satSpots = [];
  if (!satsOn(now)) return;
  const track = saver || !pickedSat ? 'iss' : pickedSat;
  if (satUsable(track, now)) {
    const key = Math.floor(now / 60e3);
    if (!satTracks[track] || satTracks[track].key !== key) {
      const period = (2 * Math.PI) / satRecs[track].rec.no; // minutes
      const pts = [];
      for (let m = 1; m <= period; m++) { const q = satPos(track, (key + m) * 60e3); if (q) pts.push(q); }
      satTracks[track] = { key, pts };
    }
    ctx.save();
    ctx.strokeStyle = 'rgba(255,248,234,0.85)';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.setLineDash([1, 6]);
    ctx.beginPath();
    let pen = false;
    for (const p of [satPos(track, now), ...satTracks[track].pts]) {
      const q = p && project(p.lon, p.lat);
      if (!q || !q.front) { pen = false; continue; }
      pen ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y);
      pen = true;
    }
    ctx.stroke();
    ctx.restore();
  }
  const s = clamp(R * 0.03, 8, 15);
  for (const sat of SATS) {
    if (!satUsable(sat.id, now)) continue;
    const pos = satPos(sat.id, now);
    if (!pos) continue;
    let q = project(pos.lon, pos.lat);
    // round the back, the ISS (or the one picked) keeps a faded marker at the rim, like the sun
    const back = !q.front;
    if (back && (saver || (sat.id !== 'iss' && sat.id !== pickedSat))) continue;
    if (back) q = marker(pos.lat, pos.lon);
    if (q.x < -20 || q.x > W + 20 || q.y < -20 || q.y > H + 20) continue;
    paperSat(sat.id, q.x, q.y, s, back || !pos.lit);
    satLabel(sat.name, q.x, q.y + s + 9, true);
    satSpots.push({ id: sat.id, x: q.x, y: q.y, pos });
  }
}
/* The card for a tapped satellite; returns its box, like the city card */
function drawSatCard(now, W, lo, hi) {
  const spot = satSpots.find((p) => p.id === pickedSat);
  if (!spot || spot.x < 0 || spot.x > W) return null;
  const { pos } = spot;
  const sat = SATS.find((p) => p.id === pickedSat);
  const num = (v) => Math.round(v).toLocaleString();
  const lines = [
    [sat.full, `800 17px ${FONT}`, '#3a2f1c'],
    [`${num(pos.height)} km up · ${num(Math.round(pos.speed / 100) * 100)} km/h`, `800 14px ${FONT}`, '#c0582a'],
    [`Over ${Math.abs(pos.lat).toFixed(1)}° ${pos.lat >= 0 ? 'N' : 'S'}, ${Math.abs(pos.lon).toFixed(1)}° ${pos.lon >= 0 ? 'E' : 'W'}`, `600 13px ${FONT}`, '#6b5d4c'],
    [pos.lit ? 'In sunlight' : 'In the Earth’s shadow', `600 13px ${FONT}`, '#6b5d4c'],
  ];
  const p = sat.id === 'iss' ? nextPass(now) : null;
  if (p) lines.push([`From ${state.place.name.split(',')[0]}: ${passText(p, now).replace(/^ISS /, '')}`, `700 12px ${FONT}`, '#4c5470']);
  return spotCard(spot, lines, W, lo, hi);
}
/* A paper card of text lines beside a point on the globe, with a close button; returns its box */
function spotCard(spot, lines, W, lo, hi) {
  let w = 0;
  lines.forEach(([t, f], i) => { ctx.font = f; w = Math.max(w, ctx.measureText(t).width + (i ? 0 : 26)); });
  const cw = Math.min(w + 32, W - 24), ch = lines.length * 21 + 20;
  let x = spot.x + 24;
  if (x + cw > W - 12) x = spot.x - 24 - cw;
  let y = spot.y - ch / 2;
  if (x < 12) { x = clamp(spot.x - cw / 2, 12, W - 12 - cw); y = spot.y + 34 + ch < hi ? spot.y + 34 : spot.y - 24 - ch; }
  y = clamp(y, lo, Math.max(lo, hi - ch));
  withShadow(10, 4, 0.45, () => { ctx.fillStyle = rgb(PAPER); ctx.beginPath(); ctx.roundRect(x, y, cw, ch, 10); ctx.fill(); });
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  lines.forEach(([t, f, col], i) => { ctx.font = f; ctx.fillStyle = col; ctx.fillText(t, x + 16, y + 21 + i * 21, cw - (i ? 32 : 58)); });
  const xx = x + cw - 20, yy = y + 20;
  ctx.strokeStyle = '#6b5d4c'; ctx.lineWidth = 2.2; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(xx - 5, yy - 5); ctx.lineTo(xx + 5, yy + 5); ctx.moveTo(xx + 5, yy - 5); ctx.lineTo(xx - 5, yy + 5); ctx.stroke();
  return { x, y, w: cw, h: ch, text: lines.map(([t]) => t).join(', ') };
}

/* Sky view: any satellite above the horizon, on its path across the sky */
function drawSatsInSky(now, sun, ink, dark) {
  if (!satsOn(now)) return;
  const { X, Y } = view;
  for (const sat of SATS) {
    if (!satUsable(sat.id, now)) continue;
    const pos = satPos(sat.id, now);
    if (!pos) continue;
    const look = satLook(pos);
    if (look.alt < 0) continue;
    // its path from rising to setting
    const path = [];
    const at = (t) => { const q = satPos(sat.id, t); return q && satLook(q); };
    for (let t = now; t > now - 20 * 60e3; t -= 15e3) { const l = at(t); if (!l || l.alt < 0) break; path.unshift(l); }
    for (let t = now + 15e3; t < now + 20 * 60e3; t += 15e3) { const l = at(t); if (!l || l.alt < 0) break; path.push(l); }
    ctx.save();
    ctx.setLineDash([1, 6]);
    ctx.lineCap = 'round';
    ctx.lineWidth = 2;
    ctx.strokeStyle = rgb(ink, 0.6);
    strokeLine(path);
    ctx.restore();
    const seen = pos.lit && sun.altitude < -6;
    const x = X(look.az), y = Y(look.alt);
    paperSat(sat.id, x, y, 13, !seen);
    satLabel(seen ? `${sat.name} · visible` : sat.name, x, y + 23, dark);
  }
}

/* ---------- Live Earth: aurora, earthquakes, storms, fires and volcanoes ---------- */
/* Public feeds, no keys. All are about now, so they are only drawn when the chosen time is close to it. */
const FEED_BOXES = [['show-aurora', 'showAurora'], ['show-quakes', 'showQuakes'], ['show-events', 'showEvents']];
const HOUR = 36e5;
let aurora = null;   // { at, bands, peaks }
let quakes = [];     // { key, lon, lat, mag, place, depth, t }
let events = [];     // { key, kind, lon, lat, name, label, t, wind }
let feedSpots = [];  // where they were last drawn, for tapping: { key, x, y, lines }
const feedTried = {};
const FEEDS = [
  { id: 'showAurora', every: 0.5 * HOUR, url: 'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json', use: useAurora },
  { id: 'showQuakes', every: 0.2 * HOUR, url: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson', use: useQuakes },
  { id: 'showEvents', every: HOUR, url: 'https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=45&category=severeStorms,volcanoes,wildfires', use: useEvents },
];
function loadFeeds() {
  for (const f of FEEDS) {
    if (!state[f.id] || Date.now() < (feedTried[f.id] || 0)) continue;
    feedTried[f.id] = Date.now() + f.every;
    fetch(f.url)
      .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then((d) => { f.use(d); if (state.view === 'earth' && !saver) render(); })
      .catch(() => { feedTried[f.id] = Date.now() + 5 * 60e3; }); // offline or busy: keep what we have, try again soon
  }
}
const goodPoint = (c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]);

/* NOAA gives the chance (%) of aurora overhead for every degree of the globe. Turn it into
   bands: for each level, the edge nearest the equator and the one nearest the pole, all the way round. */
const AURORA_LEVELS = [[5, '110,235,160', 0.2], [10, '110,235,160', 0.24], [20, '130,245,170', 0.28], [40, '175,255,195', 0.32], [65, '255,95,185', 0.6]];
const AURORA_STEP = 4;
function useAurora(d) {
  const at = Date.parse(d['Forecast Time']);
  if (!Number.isFinite(at) || !Array.isArray(d.coordinates)) return;
  const g = new Float32Array(360 * 181);
  for (const [lo, la, v] of d.coordinates) if (lo >= 0 && lo < 360 && la >= -90 && la <= 90) g[lo * 181 + la + 90] = v;
  const bands = [], peaks = [];
  const n = 360 / AURORA_STEP;
  for (const hemi of [1, -1]) {
    const cols = [];
    for (let i = 0; i < n; i++) {
      const col = new Float32Array(90); // smoothed over its neighbours
      for (let la = 40; la < 89; la++) {
        let sum = 0;
        for (let a = -AURORA_STEP; a <= AURORA_STEP; a++) for (let b = -1; b <= 1; b++) sum += g[((i * AURORA_STEP + a + 360) % 360) * 181 + hemi * (la + b) + 90];
        col[la] = sum / (3 * (2 * AURORA_STEP + 1));
      }
      cols.push(col);
      let best = 40;
      for (let la = 41; la < 89; la++) if (col[la] > col[best]) best = la;
      peaks.push({ hemi, lon: i * AURORA_STEP, lat: hemi * best, v: col[best] });
    }
    for (const [T, rgbs, alpha] of AURORA_LEVELS) {
      let any = false;
      const edges = cols.map((c) => {
        let lo = 40, hi = 88;
        while (lo < 89 && c[lo] < T) lo++;
        if (lo > 88) return null;
        while (c[hi] < T) hi--;
        any = true;
        const cross = (la, out) => (Math.abs(c[la] - c[out]) > 1e-6 ? la + (out - la) * clamp((c[la] - T) / (c[la] - c[out]), 0, 1) : la);
        return [hemi * (lo > 40 ? cross(lo, lo - 1) : lo), hemi * (hi < 88 ? cross(hi, hi + 1) : hi)];
      });
      if (any) bands.push({ edges, rgbs, alpha });
    }
  }
  aurora = { at, bands, peaks };
}
const auroraOn = (now) => state.showAurora && !state.playing && !!aurora && Math.abs(now - aurora.at) < 2 * HOUR;
/* Sheets of green light, only where the sky is dark enough to see them */
function drawAurora(now, project, sunAlt, R) {
  if (!auroraOn(now)) return;
  const n = 360 / AURORA_STEP;
  const shimmer = saver ? 0.88 + 0.12 * Math.sin(performance.now() / 1700) : 1;
  ctx.save();
  if (!lowPower()) { ctx.shadowColor = 'rgba(110,235,160,0.7)'; ctx.shadowBlur = clamp(R * 0.05, 6, 24); }
  for (const { edges, rgbs, alpha } of aurora.bands) {
    for (const dark of [true, false]) { // full strength at night, fainter in twilight
      ctx.beginPath();
      let any = false;
      for (let i = 0; i < n; i++) {
        let a = edges[i], b = edges[(i + 1) % n];
        if (!a && !b) continue;
        if (!a) { const m = (b[0] + b[1]) / 2; a = [m, m]; } // taper off at the ends
        if (!b) { const m = (a[0] + a[1]) / 2; b = [m, m]; }
        const l0 = i * AURORA_STEP, l1 = l0 + AURORA_STEP;
        const alt = sunAlt(l0 + AURORA_STEP / 2, (a[0] + a[1] + b[0] + b[1]) / 4);
        if (alt > -5 || (alt < -11) !== dark) continue;
        const q = [project(l0, a[0]), project(l1, b[0]), project(l1, b[1]), project(l0, a[1])];
        if (!q.some((p) => p.front)) continue;
        ctx.moveTo(q[0].x, q[0].y);
        for (let k = 1; k < 4; k++) ctx.lineTo(q[k].x, q[k].y);
        ctx.closePath();
        any = true;
      }
      if (!any) continue;
      ctx.fillStyle = `rgba(${rgbs},${(alpha * shimmer * (dark ? 1 : 0.45)).toFixed(3)})`;
      ctx.fill();
    }
  }
  ctx.restore();
}

function useQuakes(d) {
  quakes = d.features.filter((f) => goodPoint(f.geometry && f.geometry.coordinates) && Number.isFinite(f.properties.mag)).map((f) => ({
    key: `quake-${f.id}`, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], depth: f.geometry.coordinates[2],
    mag: f.properties.mag, place: String(f.properties.place || 'Somewhere at sea'), t: f.properties.time,
  })).sort((a, b) => b.mag - a.mag);
}

/* NASA keeps events open for a long time, so only recent reports count, and planned burns don't */
const EVENT_DAYS = { severeStorms: 3, wildfires: 14, volcanoes: 45 };
function useEvents(d) {
  events = [];
  for (const e of d.events) {
    const kind = e.categories[0].id, g = e.geometry[e.geometry.length - 1];
    const t = g && Date.parse(g.date);
    if (!g || g.type !== 'Point' || !goodPoint(g.coordinates) || !(Date.now() - t < EVENT_DAYS[kind] * 864e5)) continue;
    const name = String(e.title).replace(/&amp;/g, '&');
    if (/prescribed|\bRX\b/i.test(name)) continue;
    const short = name.split(',')[0];
    events.push({
      key: `event-${e.id}`, kind, name, t, lon: g.coordinates[0], lat: g.coordinates[1],
      label: kind === 'wildfires' ? `${short.replace(/^Wildfire /, '')} fire` : short.replace(/ Volcano$/, ''),
      wind: g.magnitudeUnit === 'kts' ? g.magnitudeValue * 1.852 : 0,
      acres: g.magnitudeUnit === 'acres' ? g.magnitudeValue : 0,
    });
  }
}

/* Cut-paper markers */
function paperEvent(kind, x, y, s, south) {
  ctx.save();
  ctx.translate(x, y);
  if (kind === 'severeStorms' && south) ctx.scale(-1, 1); // storms turn the other way down there
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  withShadow(4, 2, 0.45, () => {
    if (kind === 'severeStorms') {
      ctx.fillStyle = rgb(PAPER);
      ctx.beginPath(); ctx.arc(0, 0, s * 0.62, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = rgb(PAPER); ctx.lineWidth = s * 0.34;
      for (const a of [0, Math.PI]) {
        ctx.save(); ctx.rotate(a);
        ctx.beginPath(); ctx.arc(s * 0.42, 0, s * 0.82, -Math.PI * 0.95, -Math.PI * 0.35); ctx.stroke();
        ctx.restore();
      }
    } else if (kind === 'wildfires') {
      const flame = (k, col) => {
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(0, s - 2 * s * k);
        ctx.bezierCurveTo(s * 0.9 * k, s - 1.2 * s * k, s * 0.95 * k, s, 0, s);
        ctx.bezierCurveTo(-s * 0.95 * k, s, -s * 0.8 * k, s - 1.1 * s * k, 0, s - 2 * s * k);
        ctx.fill();
      };
      flame(1, '#e2582c'); flame(0.55, '#ffc23d');
    } else {
      ctx.fillStyle = '#6b5140'; ctx.strokeStyle = rgb(PAPER); ctx.lineWidth = 2.5; // edged, to show up at night
      ctx.beginPath(); ctx.moveTo(-s, s * 0.8); ctx.lineTo(-s * 0.3, -s * 0.45); ctx.lineTo(s * 0.3, -s * 0.45); ctx.lineTo(s, s * 0.8); ctx.closePath(); ctx.stroke(); ctx.fill();
      ctx.fillStyle = '#e2582c';
      ctx.beginPath(); ctx.moveTo(-s * 0.32, -s * 0.45); ctx.lineTo(s * 0.32, -s * 0.45); ctx.lineTo(s * 0.12, s * 0.15); ctx.lineTo(-s * 0.05, -s * 0.05); ctx.lineTo(-s * 0.2, s * 0.3); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.arc(0, -s * 0.8, s * 0.2, 0, Math.PI * 2); ctx.fill();
    }
  });
  if (kind === 'severeStorms') { ctx.fillStyle = '#4c5470'; ctx.beginPath(); ctx.arc(0, 0, s * 0.22, 0, Math.PI * 2); ctx.fill(); }
  ctx.restore();
}

function agoText(ms) {
  const m = Math.round(ms / 60e3);
  if (m < 2) return 'just now';
  if (m < 60) return `${m} minutes ago`;
  const h = Math.round(m / 60);
  return h === 1 ? '1 hour ago' : h < 36 ? `${h} hours ago` : `${Math.round(h / 24)} days ago`;
}
const FEED_FONT = { title: `800 17px ${FONT}`, big: `800 14px ${FONT}`, small: `600 13px ${FONT}` };
const feedCard = (title, big, ...small) => [[title, FEED_FONT.title, '#3a2f1c'], [big, FEED_FONT.big, '#c0582a'],
  ...small.filter(Boolean).map((t) => [t, FEED_FONT.small, '#6b5d4c'])];

/* Markers and names for everything but the aurora's glow, which goes under the city lights */
function drawFeeds(now, project, sunAlt, W, H) {
  feedSpots = [];
  if (state.playing) return;
  const seen = (q) => q.front && q.x > -10 && q.x < W + 10 && q.y > -10 && q.y < H + 10;
  // names keep clear of the cities' and each other's
  const taken = cityLabels.map((l) => [l.x - 2, l.y - 8, l.x + l.w + 2, l.y + 8]);
  const size = saver ? 12 : 11;
  const label = (text, x, y) => {
    ctx.font = `800 ${size}px ${FONT}`;
    const h = ctx.measureText(text).width / 2 + 3;
    const b = [x - h, y - 8, x + h, y + 8];
    if (taken.some((t) => b[0] < t[2] && b[2] > t[0] && b[1] < t[3] && b[3] > t[1])) return false;
    taken.push(b);
    satLabel(text, x, y, true, size);
    return true;
  };
  const late = []; // names go on after every marker

  if (auroraOn(now)) {
    for (const hemi of [1, -1]) {
      let best = null;
      for (const p of aurora.peaks) {
        if (p.hemi !== hemi || p.v < 8 || (best && p.v <= best.v) || sunAlt(p.lon, p.lat) > -8) continue;
        const q = project(p.lon, p.lat);
        if (q.front && q.x > 60 && q.x < W - 60 && q.y > 20 && q.y < H - 20) best = { ...p, q };
      }
      if (!best) continue;
      const name = hemi > 0 ? 'Northern lights' : 'Southern lights';
      late.push(() => {
        if (!label(name, best.q.x, best.q.y)) return;
        feedSpots.push({ key: `aurora${hemi}`, x: best.q.x, y: best.q.y,
          lines: feedCard(name, `Up to a ${Math.round(best.v)}% chance overhead here`, `Forecast for ${fmtTime(aurora.at, state.place.tz)} in ${state.place.name.split(',')[0]}`) });
      });
    }
  }

  if (state.showEvents && Math.abs(now - Date.now()) < 12 * HOUR) {
    const s = clamp(6 + globeZoom, 7, saver ? 12 : 10);
    for (const e of events) {
      const q = project(e.lon, e.lat);
      if (!seen(q)) continue;
      paperEvent(e.kind, q.x, q.y, s, e.lat < 0);
      if (saver || globeZoom >= 1.6 || e.kind === 'severeStorms') late.push(() => label(e.label, q.x, q.y + s + 10));
      const when = `Reported ${agoText(now - e.t)}`;
      feedSpots.push({ key: e.key, x: q.x, y: q.y, lines: e.kind === 'severeStorms'
        ? feedCard(e.name, e.wind ? `Winds ${Math.round(e.wind / 5) * 5} km/h` : 'Severe storm', when)
        : e.kind === 'wildfires' ? feedCard(e.name.replace(/^Wildfire /, '').split(',')[0], e.acres ? `Wildfire · ${(e.acres * 0.00404686).toFixed(1)} km²` : 'Wildfire', e.name.split(',').slice(1).join(',').trim(), when)
          : feedCard(e.name, 'Active volcano', when) });
    }
  }

  if (state.showQuakes) {
    quakes.forEach((k, i) => {
      const age = now - k.t;
      if (age < 0 || age > 24 * HOUR || (k.mag < 4.5 && (saver || globeZoom < 3))) return;
      const q = project(k.lon, k.lat);
      if (!seen(q)) return;
      const r = 1.5 + Math.pow(Math.max(0, k.mag - 2), 1.35) * 0.7;
      const pulse = saver ? (performance.now() / 2600 + i * 0.37) % 1 : 0;
      ctx.strokeStyle = 'rgb(255,120,84)';
      ctx.lineWidth = 2;
      ctx.save();
      for (const f of saver ? [pulse, (pulse + 0.5) % 1] : [0.35, 0.75]) { // ripples spreading out
        ctx.globalAlpha = 1 - f;
        ctx.beginPath(); ctx.arc(q.x, q.y, r * (1 + 2.2 * f), 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();
      ctx.fillStyle = '#e2492b';
      ctx.beginPath(); ctx.arc(q.x, q.y, Math.max(2, r * 0.55), 0, Math.PI * 2); ctx.fill();
      if (saver || globeZoom >= 1.6 || k.mag >= 6) late.push(() => label(`M${k.mag.toFixed(1)}`, q.x, q.y + r * 2 + 10));
      feedSpots.push({ key: k.key, x: q.x, y: q.y,
        lines: feedCard(`Magnitude ${k.mag.toFixed(1)} earthquake`, agoText(age), k.place, Number.isFinite(k.depth) ? `${Math.max(0, Math.round(k.depth))} km deep` : '') });
    });
  }
  late.forEach((f) => f());
}
function drawFeedCard(now, W, lo, hi) {
  const spot = feedSpots.find((p) => p.key === pickedFeed);
  return spot && spot.x > 0 && spot.x < W ? spotCard(spot, spot.lines, W, lo, hi) : null;
}

/* ---------- New Year ---------- */
/* Each city's own midnight: a countdown on its card through 31 December, then fireworks for the first hour of the year */
function newYearAt(ms, tz) {
  const u = new Date(ms), md = u.getUTCMonth() * 100 + u.getUTCDate();
  if (md !== 1130 && md !== 1131 && md !== 1) return null; // too far off, wherever it is
  const p = tzParts(ms, tz);
  const into = ((p.h * 60 + p.min) * 60 + p.s) * 1000 + (ms % 1000);
  if (p.m === 11 && p.d === 31) return { left: 864e5 - into };
  if (p.m === 0 && p.d === 1 && into < 36e5) return { since: into };
  return null;
}
function newYearText(ms, tz) {
  const ny = newYearAt(ms, tz);
  if (!ny) return '';
  if (ny.since >= 0) return 'Happy New Year!';
  if (ny.left <= 60e3) { const s = Math.ceil(ny.left / 1000); return `${s} second${s === 1 ? '' : 's'} to midnight`; }
  const m = Math.ceil(ny.left / 60e3), h = Math.floor(m / 60);
  return `${[h && `${h} hr`, m % 60 && `${m % 60} min`].filter(Boolean).join(' ')} to midnight`;
}
/* The cities where it has just turned midnight: the tour's, the named towns and the chosen place, then the rest by size */
let partyCache = { key: '', list: [] };
function partyCities(ms) {
  const u = new Date(ms), md = u.getUTCMonth() * 100 + u.getUTCDate();
  if (md !== 1131 && md !== 1) return []; // no zone reaches midnight outside these UTC days
  const key = `${Math.floor(ms / 60e3)}|${state.place.lat},${state.place.lon}|${!!earthData}`;
  if (partyCache.key === key) return partyCache.list;
  const zones = new Map();
  const on = (tz) => { if (!zones.has(tz)) zones.set(tz, (newYearAt(ms, tz) || {}).since >= 0); return zones.get(tz); };
  const list = [];
  if (on(state.place.tz)) list.push({ lat: state.place.lat, lon: state.place.lon, pop: 1e9 });
  for (const c of [...HOME_TOWNS, ...SAVER_TOUR]) if (on(c[4])) list.push({ lat: c[2], lon: c[3], pop: typeof c[5] === 'boolean' ? 2e5 : 1e8 });
  if (earthData) {
    const zi = earthData.zones.map(on);
    for (const c of earthData.cities) if (zi[c[5]]) list.push({ lat: c[1], lon: c[0], pop: c[2] });
  }
  partyCache = { key, list };
  return list;
}
const FIREWORK_COLOURS = ['255,206,92', '255,120,150', '120,220,255', '150,240,150', '255,250,235', '205,150,255'];
const stillness = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
/* One rocket: up from the city, then a burst that spreads, droops and fades. p runs 0 to 1. */
function firework(x, y, r, seed, p, lift = r) {
  let n = (seed % 2147483646) + 1;
  const rnd = () => ((n = (n * 16807) % 2147483647) / 2147483647);
  rnd(); rnd();
  const bx = x + (rnd() - 0.5) * r * 1.5, by = y - lift * (1.1 + 0.7 * rnd());
  const col = FIREWORK_COLOURS[Math.floor(rnd() * FIREWORK_COLOURS.length)], col2 = FIREWORK_COLOURS[Math.floor(rnd() * FIREWORK_COLOURS.length)];
  if (p < 0.22) {
    const q = p / 0.22, at = (k) => [x + (bx - x) * k, y + (by - y) * k];
    const [x1, y1] = at(Math.max(0, q - 0.3)), [x2, y2] = at(q);
    ctx.strokeStyle = 'rgba(255,226,160,0.9)';
    ctx.lineWidth = Math.max(1, r * 0.04);
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    return;
  }
  const q = (p - 0.22) / 0.78, spread = 1 - Math.pow(1 - q, 3), alpha = 1 - q * q * q, droop = r * 0.3 * q * q;
  if (q < 0.18) {
    ctx.fillStyle = `rgba(255,250,235,${(0.8 * (1 - q / 0.18)).toFixed(3)})`;
    ctx.beginPath(); ctx.arc(bx, by, r * 0.3, 0, Math.PI * 2); ctx.fill();
  }
  // a soft glow, so it carries when the globe is small
  ctx.fillStyle = `rgba(${col},${(0.22 * alpha).toFixed(3)})`;
  ctx.beginPath(); ctx.arc(bx, by + droop, r * spread * 0.9, 0, Math.PI * 2); ctx.fill();
  const count = r < 18 ? 9 : 16, turn = rnd() * Math.PI;
  for (const [k, c] of [[1, col], [0.55, col2]]) {
    ctx.strokeStyle = `rgba(${c},${alpha.toFixed(3)})`;
    ctx.lineWidth = Math.max(1.7, r * 0.06);
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const a = turn + (i / count) * Math.PI * 2 + k, d = r * k * spread * (0.85 + 0.15 * rnd());
      const cx = Math.cos(a), sy = Math.sin(a), tail = 0.62 + 0.25 * q;
      ctx.moveTo(bx + cx * d * tail, by + sy * d * tail + droop * tail);
      ctx.lineTo(bx + cx * d, by + sy * d + droop);
    }
    ctx.stroke();
  }
}
let partyTimer = 0;
/* Keep the globe moving on the website while there are fireworks, or a last minute, to see */
function keepPartying() {
  if (saver || partyTimer || stillness.matches) return;
  partyTimer = setTimeout(() => requestAnimationFrame(() => {
    partyTimer = 0;
    if (!saver) render();
  }), TV ? 60 : 30);
}
/* Sky view: the chosen place's own display, sent up from along the horizon */
function drawSkyFireworks(now, W, horizonY, topInset) {
  const ny = state.playing ? null : newYearAt(now, state.place.tz);
  if (!ny) return;
  if (!(ny.since >= 0)) { if (state.live && ny.left <= 61e3) keepPartying(); return; }
  const t = stillness.matches ? 1.2 : performance.now() / 1000;
  const sites = W < 560 ? 4 : W < 900 ? 6 : 9;
  const tall = horizonY - topInset;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.beginPath(); ctx.rect(0, 0, W, horizonY); ctx.clip();
  for (let i = 0; i < sites; i++) {
    const at = t / (2.6 + 0.23 * (i % 4)) + ((i * 0.618) % 1);
    const seed = (i + 1) * 7919 + Math.floor(at) * 104729;
    const r = clamp(tall * 0.13, 34, 84) * (0.75 + 0.5 * ((seed % 101) / 101));
    firework((W * (i + 0.5)) / sites, horizonY, r, seed, at % 1, tall * (0.32 + 0.22 * ((seed % 37) / 37)));
  }
  ctx.restore();
  keepPartying();
}
/* Sky view: the countdown on a paper tag at the top, under the space station's if that is showing */
function skyNewYearTag(text, W, topInset) {
  const chip = $('iss-pass');
  const box = chip.hidden ? null : chip.getBoundingClientRect();
  const y = box && box.height ? box.bottom + 26 : topInset + 22;
  ctx.font = `800 17px ${FONT}`;
  const w = ctx.measureText(text).width + 32, h = 36;
  withShadow(6, 2, 0.3, () => {
    ctx.fillStyle = rgb(PAPER);
    ctx.beginPath(); ctx.roundRect((W - w) / 2, y - h / 2, w, h, 8); ctx.fill();
  });
  ctx.fillStyle = '#7a3b8f';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, W / 2, y + 1);
}
function drawFireworks(now, project, W, H) {
  if (state.playing) return;
  const shown = saver ? saver.city : picked; // the city whose card is open gets the big display
  const shownNy = shown && newYearAt(now, shown.tz);
  if (state.live && shownNy && shownNy.left <= 61e3) keepPartying();
  const cities = partyCities(now);
  if (!cities.length) return;
  const t = stillness.matches ? 1.2 : performance.now() / 1000;
  const small = clamp(14 + 4.5 * (globeZoom - 1), 14, 34);
  const minPop = 1.2e6 / Math.pow(globeZoom, 1.6);
  const placed = [];
  ctx.save();
  ctx.lineCap = 'round';
  const show = (c, r, rockets) => {
    const q = project(c.lon, c.lat);
    if (!q.front || q.x < -r || q.x > W + r || q.y < -r || q.y > H + 2 * r) return false;
    if (placed.some((p) => Math.hypot(p.x - q.x, p.y - q.y) < (p.r + r) * 0.55)) return false;
    placed.push({ x: q.x, y: q.y, r });
    const id = Math.round((c.lat + 90) * 100) * 40009 + Math.round((c.lon + 180) * 100);
    for (let i = 0; i < rockets; i++) {
      const life = 2.3 + 0.35 * i, at = t / life + ((id % 97) / 97) + i / rockets;
      firework(q.x, q.y, r, id + i * 7919 + Math.floor(at) * 104729, at % 1);
    }
    return true;
  };
  if (shownNy && shownNy.since >= 0) show(shown, clamp(small * 2, 20, 62), 4);
  const most = lowPower() ? 20 : 40;
  for (const c of cities) {
    if (placed.length >= most) break;
    if (c.pop >= minPop) show(c, small, 1);
  }
  ctx.restore();
  if (placed.length) keepPartying();
}

/* ---------- Screensaver ---------- */
/* A world tour: fly to a city, zoom in, show its name and local time, zoom out, move on */
const TOWN = 12; // closer zoom for towns near each other
const SAVER_TOUR = [
  // Visited in a fresh random order each lap (see saverStop), always with long hops
  ['Dublin', 'Ireland', 53.35, -6.26, 'Europe/Dublin'],
  ['Bangkok', 'Thailand', 13.76, 100.50, 'Asia/Bangkok'],
  ['Málaga', 'Spain', 36.72, -4.42, 'Europe/Madrid'],
  ['North Pole', 'Arctic Ocean · UTC', 90, 0, 'UTC'],
  ['Nairobi', 'Kenya', -1.29, 36.82, 'Africa/Nairobi'],
  ['London', 'United Kingdom', 51.51, -0.13, 'Europe/London'],
  ['Honolulu', 'Hawaii, USA', 21.31, -157.86, 'Pacific/Honolulu'],
  ['Reykjavík', 'Iceland', 64.15, -21.94, 'Atlantic/Reykjavik', TOWN],
  ['Dubai', 'United Arab Emirates', 25.20, 55.27, 'Asia/Dubai'],
  ['Ísafjörður', 'Iceland', 66.07, -23.12, 'Atlantic/Reykjavik', TOWN],
  ['Mumbai', 'India', 19.08, 72.88, 'Asia/Kolkata'],
  ['Lagos', 'Algarve, Portugal', 37.10, -8.67, 'Europe/Lisbon', TOWN],
  ['Beijing', 'China', 39.90, 116.40, 'Asia/Shanghai'],
  ['Faro', 'Algarve, Portugal', 37.02, -7.93, 'Europe/Lisbon', TOWN],
  ['Atlanta', 'USA', 33.75, -84.39, 'America/New_York'],
  ['Cairo', 'Egypt', 30.04, 31.24, 'Africa/Cairo'],
  ['New York', 'USA', 40.71, -74.01, 'America/New_York'],
  ['Istanbul', 'Türkiye', 41.01, 28.98, 'Europe/Istanbul'],
  ['Sydney', 'Australia', -33.87, 151.21, 'Australia/Sydney'],
  ['Kyiv', 'Ukraine', 50.45, 30.52, 'Europe/Kiev'],
  ['Auckland', 'New Zealand', -36.85, 174.76, 'Pacific/Auckland'],
  ['Akureyri', 'Iceland', 65.68, -18.09, 'Atlantic/Reykjavik', TOWN],
  ['Rio de Janeiro', 'Brazil', -22.91, -43.17, 'America/Sao_Paulo'],
  ['Brussels', 'Belgium', 50.85, 4.35, 'Europe/Brussels'],
  ['Cape Town', 'South Africa', -33.92, 18.42, 'Africa/Johannesburg'],
  ['Paris', 'France', 48.86, 2.35, 'Europe/Paris'],
  ['Buenos Aires', 'Argentina', -34.60, -58.38, 'America/Argentina/Buenos_Aires'],
  ['Barcelona', 'Spain', 41.39, 2.17, 'Europe/Madrid'],
  ['Singapore', 'Singapore', 1.35, 103.82, 'Asia/Singapore'],
  ['Lyon', 'France', 45.76, 4.84, 'Europe/Paris'],
  ['Los Angeles', 'USA', 34.05, -118.24, 'America/Los_Angeles'],
  ['Munich', 'Germany', 48.14, 11.58, 'Europe/Berlin'],
  ['Mexico City', 'Mexico', 19.43, -99.13, 'America/Mexico_City'],
  ['Rome', 'Italy', 41.90, 12.50, 'Europe/Rome'],
  ['San Francisco', 'USA', 37.77, -122.42, 'America/Los_Angeles'],
  ['Valencia', 'Spain', 39.47, -0.38, 'Europe/Madrid'],
  ['Tokyo', 'Japan', 35.68, 139.69, 'Asia/Tokyo'],
];
const SAVER_STOP = 30;  // seconds per city
const SAVER_ZOOM = 6;   // zoom for a city; towns near each other get TOWN
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
/* The tour starts each lap at the chosen place */
function saverStops() {
  const pl = state.place;
  const short = pl.name.split(',')[0];
  const known = SAVER_TOUR.find(([n]) => n === short);
  const c0 = placeCity();
  const home = known || [c0.name, c0.country, pl.lat, pl.lon, pl.tz];
  // (a stop right beside the chosen place is left out: Dublin, when that is Skerries)
  return [home, ...SAVER_TOUR.filter((c) => c !== known && !sameSpot(pl, { lat: c[2], lon: c[3] }))];
}

/* Minutes since a time zone's New Year (negative before it), through 31 December and 1 January there */
function sinceNewYear(ms, tz) {
  const p = tzParts(ms, tz), into = p.h * 60 + p.min + p.s / 60;
  return p.m === 11 && p.d === 31 ? into - 1440 : p.m === 0 && p.d === 1 ? into : null;
}
/* The New Year tour: from the first midnight on Earth until an hour after the last, every stop
   is a city that is celebrating, has just celebrated or is about to. Null the rest of the year. */
function newYearStop(k, prev) {
  const ms = Date.now(), u = new Date(ms), md = u.getUTCMonth() * 100 + u.getUTCDate();
  if (md !== 1131 && md !== 1) return null;
  const shown = saver.nyShown || (saver.nyShown = new Map()); // city and before/after midnight -> stop
  const stops = saverStops(), home = stops[0];
  const at = ms + SAVER_STOP * 700; // about when this stop's card is up
  const zones = new Map();
  const since = (tz) => { if (!zones.has(tz)) zones.set(tz, sinceNewYear(at, tz)); return zones.get(tz); };
  const key = (c) => `${c[0]}|${c[1]}|${since(c[4]) >= 0}`;
  const take = (c) => { shown.set(key(c), k); return c; };
  // The chosen place first: there for the stroke of midnight, and once more just after it
  const h = since(home[4]);
  if (h !== null && h >= -SAVER_STOP / 60 && (h < 0 || (h < 60 && !shown.has(key(home))))) return take(home);
  // Then the tour's own cities, followed by the rest of the world's from the biggest down
  const all = stops.slice();
  if (earthData) for (const row of earthData.cities) {
    const c = rowCity(row);
    if (c.name && !stops.some((o) => sameSpot({ lat: o[2], lon: o[3] }, c))) all.push([c.name, c.country, c.lat, c.lon, c.tz]);
  }
  const within = (before, after) => all.filter((c) => { const m = since(c[4]); return m !== null && m >= -before && m < after && c[0] !== (prev && prev[0]); });
  if (!all.some((c) => { const m = since(c[4]); return m !== null && Math.abs(m) <= 60; })) return null;
  // Closest to midnight first, reaching further out only once those have all been shown
  // (every other stop keeps to cities with fireworks, so the last minutes of an hour aren't all countdowns)
  for (const [before, after] of [k % 2 ? [0, 30] : [10, 30], [10, 60], [60, 60], [60, 120]]) {
    const fresh = within(before, after).filter((c) => !shown.has(key(c)));
    if (!fresh.length) continue;
    const top = fresh.slice(0, 10);
    const far = prev ? top.filter((c) => arcDeg([prev[2], prev[3]], [c[2], c[3]]) > 12) : top;
    const from = far.length ? far : top;
    return take(from[Math.floor(Math.random() * from.length)]);
  }
  // All seen: round again, the one shown longest ago first
  // (where few places are near midnight, every other stop goes back to the hour before's)
  const near = within(60, 60);
  const again = near.length > 9 || (near.length && k % 2) ? near : within(60, 120);
  return again.length ? take(again.reduce((a, b) => (shown.get(key(b)) < shown.get(key(a)) ? b : a))) : null;
}
/* The k-th stop of the tour. Each lap starts at the chosen place, then visits the rest in a
   new random order, every hop a long one where it can be, so the globe swings right round
   between stops rather than creeping across one region. */
const SAVER_MIN_HOP = 50; // degrees
function saverStop(k) {
  const seq = saver.seq || (saver.seq = []);
  while (seq.length <= k) {
    // a few random tries, keeping the one whose shortest hop is longest
    let best = null, bestMin = -1;
    for (let tries = 0; tries < 40 && bestMin < SAVER_MIN_HOP; tries++) {
      const [home, ...rest] = saverStops();
      const lap = [home];
      let prev = home, min = 180;
      while (rest.length) {
        const far = rest.filter((c) => arcDeg([prev[2], prev[3]], [c[2], c[3]]) >= SAVER_MIN_HOP);
        // when nothing far is left, take the farthest
        const pick = far.length ? far[Math.floor(Math.random() * far.length)]
          : rest.reduce((a, b) => (arcDeg([prev[2], prev[3]], [b[2], b[3]]) > arcDeg([prev[2], prev[3]], [a[2], a[3]]) ? b : a));
        min = Math.min(min, arcDeg([prev[2], prev[3]], [pick[2], pick[3]]));
        rest.splice(rest.indexOf(pick), 1);
        lap.push(pick);
        prev = pick;
      }
      if (min > bestMin) { best = lap; bestMin = min; }
    }
    seq.push(...best);
  }
  // At New Year, wherever that is on Earth just now, the tour follows midnight round instead
  if (!(saver.settled >= k)) {
    saver.settled = k;
    const city = newYearStop(k, seq[k - 1]);
    if (city) {
      seq.splice(k, 0, city);
      cityWeather(city[2], city[3]); // ready by the time the card shows
    }
  }
  return seq[k];
}
/* Angle between two places, in degrees */
function arcDeg(a, b) {
  const p1 = a[0] * RAD, p2 = b[0] * RAD, dl = (b[1] - a[1]) * RAD;
  return Math.acos(clamp(Math.sin(p1) * Math.sin(p2) + Math.cos(p1) * Math.cos(p2) * Math.cos(dl), -1, 1)) / RAD;
}
function saverFrame(now) {
  if (!saver) return;
  saver.raf = requestAnimationFrame(saverFrame);
  if (now - saver.last < 33) return; // about 30 frames a second is plenty
  saver.last = now;
  const t = Math.max(0, (now - saver.start) / 1000); // the first frame's clock can be a touch before the start
  // While Santa's out on Christmas Eve, the screensaver follows him instead
  const sa = santaAt(selectedInstant());
  if (sa && ['flying', 'between', 'delivering', 'returning'].includes(sa.phase)) {
    const p = (t % 120) / 120;
    const z = 1 + 5 * (smooth(0.15, 0.35, p) - smooth(0.75, 0.95, p));
    globeZoom = z;
    globeTurn = { lat: clamp(sa.pos[0] + (8 * Math.sin(t / 41)) / z, -80, 80), lon: sa.pos[1] + (20 * Math.sin(t / 67)) / z };
    saver.city = null;
    render();
    return;
  }
  const k = Math.floor(t / SAVER_STOP);
  const p = (t % SAVER_STOP) / SAVER_STOP;
  const to = saverStop(k), from = k ? saverStop(k - 1) : to;
  const zFrom = from[5] || SAVER_ZOOM, zTo = to[5] || SAVER_ZOOM;
  // Each stop starts with the hop from the last one. A long hop pulls right out to the whole
  // globe; a short one (the next town along) only eases back a little and glides across.
  const d = arcDeg([from[2], from[3]], [to[2], to[3]]);
  const zMid = Math.max(1, Math.min(zFrom, zTo) / (1 + d / 3));
  const out = smooth(0, 0.14, p), back = smooth(0.24, 0.42, p);
  const z = k === 0 && t < SAVER_STOP
    ? 1 + (zTo - 1) * smooth(0.2, 0.42, p)                       // the very start: in from the whole globe
    : out < 1 ? zFrom + (zMid - zFrom) * out : zMid + (zTo - zMid) * back;
  const fly = k === 0 && t < SAVER_STOP ? 1 : easeInOut(smooth(0.06, 0.34, p));
  const [la, lo] = slerp([from[2], from[3]], [to[2], to[3]], fly);
  globeZoom = z;
  // a gentle drift round the city while close in
  globeTurn = { lat: clamp(la + (2.5 * Math.sin(t / 9)) / z, -88, 88), lon: lo + (4 * Math.sin(t / 13)) / z };
  saver.city = { name: to[0], country: to[1], lat: to[2], lon: to[3], tz: to[4], show: smooth(0.42, 0.5, p) - smooth(0.9, 0.98, p) };
  render();
}
function startSaver(manual) {
  if (saver) return;
  stopPlay();
  closeMoonPop();
  saver = { start: performance.now(), manual, prevView: state.view, raf: 0, last: 0, startX: null, startY: null };
  state.live = true;
  syncToNow();
  document.documentElement.classList.add('saver');
  if (manual) {
    document.documentElement.requestFullscreen?.().catch(() => {});
    const hint = $('saver-hint');
    hint.hidden = false;
    hint.classList.remove('gone');
    setTimeout(() => hint.classList.add('gone'), 3000);
    setTimeout(() => { hint.hidden = true; }, 4000);
  }
  refresh();
  for (const c of saverStops()) cityWeather(c[2], c[3]); // so the cards have it when they show
  saver.raf = requestAnimationFrame(saverFrame);
}
function stopSaver() {
  if (!saver) return;
  cancelAnimationFrame(saver.raf);
  state.view = saver.prevView;
  saver = null;
  globeZoom = 1;
  globeTurn = null;
  document.documentElement.classList.remove('saver');
  $('saver-hint').hidden = true;
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  refresh();
}

/* Hiding the controls: on their own once the mouse has been still, back when it moves.
   Hidden with the button, they stay away: moving the mouse, a tap or a key only shows the
   button again for a moment, to bring them back with. */
const UI_IDLE = 5000;           // ms without the mouse moving
const UI_IDLE_EDITING = 20000;  // longer with a date, number or list box in use
const UI_PEEK = 3000;           // how long the button stays
let uiHidden = null;            // null, 'idle' or 'button'
function bindHideUI() {
  const root = document.documentElement, btn = $('hide-ui');
  let timer = 0, peekTimer = 0, mouse = null, pressed = false;
  const arm = () => {
    clearTimeout(timer);
    // (touch screens have no cursor to go still)
    if (uiHidden || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    const el = document.activeElement;
    const editing = el && el.matches('input[type="date"], input[type="number"], select');
    timer = setTimeout(() => {
      if (pressed || saver || !$('place-card').hidden) arm(); else hide('idle');
    }, editing ? UI_IDLE_EDITING : UI_IDLE);
  };
  const label = (text) => { btn.setAttribute('aria-label', text); btn.title = text; };
  const peek = () => {
    root.classList.add('ui-peek');
    clearTimeout(peekTimer);
    peekTimer = setTimeout(() => root.classList.remove('ui-peek'), UI_PEEK);
  };
  const hide = (how) => {
    uiHidden = how;
    clearTimeout(timer);
    root.classList.add('ui-hidden');
    if (how === 'button') { closeMoonPop(); label('Show the controls'); peek(); }
  };
  const show = () => {
    uiHidden = null;
    clearTimeout(peekTimer);
    root.classList.remove('ui-hidden', 'ui-peek');
    label('Hide the controls');
    arm();
  };
  btn.addEventListener('click', () => { if (uiHidden) show(); else hide('button'); });
  addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    // browsers also send a move when the page changes under a still mouse
    if (mouse && mouse.x === e.clientX && mouse.y === e.clientY) return;
    mouse = { x: e.clientX, y: e.clientY };
    if (uiHidden === 'idle') show(); else if (uiHidden) peek(); else arm();
  }, true);
  addEventListener('pointerdown', (e) => {
    pressed = true;
    if (!uiHidden || saver) { arm(); return; }
    if (btn.contains(e.target)) return;
    // the globe still turns, zooms and opens cards; in the sky a press would move the sun, so it does nothing else
    if (state.view !== 'earth') { e.preventDefault(); e.stopPropagation(); }
    if (uiHidden === 'idle') show(); else peek();
  }, true);
  for (const t of ['pointerup', 'pointercancel']) addEventListener(t, () => { pressed = false; }, true);
  addEventListener('keydown', (e) => {
    if (e.repeat || saver) return;
    if (!uiHidden) arm();
    else if (uiHidden === 'idle' || e.key === 'Escape') show();
    else { peek(); btn.focus(); }
  }, true);
  addEventListener('wheel', arm, { capture: true, passive: true });
  arm();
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

  // Sky / Earth switch
  for (const b of document.querySelectorAll('.view-switch button')) b.setAttribute('aria-pressed', String(b.dataset.view === state.view));
  document.documentElement.classList.toggle('earth-view', state.view === 'earth' && !TV);

  // Christmas: Santa tracker button, in the Earth view only
  {
    const btn = $('santa-btn');
    const sa = state.view === 'earth' ? santaAt(now) : null;
    btn.hidden = !sa;
    $('e-santa').hidden = !sa;
    if (sa) $('e-santa').textContent = santaText(sa, tz);
    if (!btn.hidden) {
      btn.textContent = santaFollow ? '🎅 Following Santa' : '🎅 Follow Santa';
      btn.setAttribute('aria-pressed', String(santaFollow));
    }
  }

  loadSats();
  updatePassTag(now);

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
  $('show-sats').checked = state.showSats;
  for (const [id, k] of FEED_BOXES) $(id).checked = state[k];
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
  globeTurn = null;
  globeZoom = 1;
  const wasLive = state.live;
  state.place = place;
  day = null; refs = null;
  pickedSat = pickedFeed = null;
  picked = state.view === 'earth' ? placeCity() : null;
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
  for (const [id, k] of FEED_BOXES) $(id).addEventListener('change', () => { state[k] = $(id).checked; pickedFeed = null; saveSettings(); refresh(); });
  $('show-sats').addEventListener('change', () => { state.showSats = $('show-sats').checked; pickedSat = pickedFeed = null; saveSettings(); refresh(); });
  // The next visible ISS pass: a tap jumps to when it is highest
  $('iss-pass').addEventListener('click', () => {
    const p = nextPass(selectedInstant());
    if (!p) return;
    stopPlay(); leaveLive();
    // the clock works in whole minutes: take the one nearest the top that is inside the pass
    const mins = [Math.floor(p.topT / 6e4), Math.ceil(p.topT / 6e4)].map((m) => m * 6e4);
    const q = tzParts(mins.find((m) => m >= p.start && m <= p.end) || mins[1], state.place.tz);
    setDate(q.y, q.m, q.d);
    state.minutes = q.h * 60 + q.min;
    refresh();
  });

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
    if (state.view === 'earth') {
      // Earth view: one finger turns the globe, two pinch to zoom
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      canvas.setPointerCapture(e.pointerId);
      if (touches.size === 2) {
        const [a, b] = [...touches.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: globeZoom };
        globeDrag = null;
      } else if (touches.size === 1) {
        globeDrag = { x: e.clientX, y: e.clientY, moved: false, from: globeTurn || { lat: state.place.lat, lon: state.place.lon } };
        if (santaFollow) { santaFollow = false; updateUI(); }
      }
      return;
    }
    if (moonNear(e)) { toggleMoonPop(); return; }
    stopPlay(); dragging = true; canvas.setPointerCapture(e.pointerId); holdBubble('time'); pick(e);
  });
  $('m-close').addEventListener('click', closeMoonPop);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeMoonPop(); if ((picked || pickedSat || pickedFeed) && !saver) pickCity(null); } });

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
    });
  }
  $('ctl-close').addEventListener('click', () => setControlsOpen(false));
  $('mini-play').addEventListener('click', () => $('play').click());
  $('mini-now').addEventListener('click', () => $('now').click());
  canvas.addEventListener('pointermove', (e) => {
    if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && touches.size >= 2) {
      const [a, b] = [...touches.values()];
      setGlobeZoom(pinch.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d));
      return;
    }
    if (globeDrag && earthView) {
      // a finger wobbles a little on a tap: only turn the globe once it has clearly moved
      if (!globeDrag.moved && Math.hypot(e.clientX - globeDrag.x, e.clientY - globeDrag.y) < 6) return;
      globeDrag.moved = true;
      const k = 1 / RAD / earthView.R;
      globeTurn = {
        lat: clamp(globeDrag.from.lat + (e.clientY - globeDrag.y) * k, -85, 85),
        lon: ((globeDrag.from.lon - (e.clientX - globeDrag.x) * k + 540) % 360) - 180,
      };
      render();
      return;
    }
    if (dragging) pick(e);
    else if (state.view === 'earth' && e.pointerType === 'mouse') {
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      canvas.style.cursor = onCardClose(x, y) || (!onCard(x, y) && (moonNear(e) || satNear(x, y, 16) || feedNear(x, y, 12) || cityAt(x, y, 12))) ? 'pointer' : '';
    } else if (e.pointerType === 'mouse') canvas.style.cursor = moonNear(e) ? 'pointer' : '';
  });
  const satNear = (x, y, reach) => satSpots.find((p) => Math.hypot(p.x - x, p.y - y) < reach);
  const feedNear = (x, y, reach) => feedSpots.find((p) => Math.hypot(p.x - x, p.y - y) < reach);
  const onCard = (x, y) => !!cardBox && x >= cardBox.x && x <= cardBox.x + cardBox.w && y >= cardBox.y && y <= cardBox.y + cardBox.h;
  const onCardClose = (x, y) => onCard(x, y) && x > cardBox.x + cardBox.w - 40 && y < cardBox.y + 40;
  // A tap on the globe (not a drag or pinch) opens the city's card there, or closes the open one
  const tapGlobe = (e) => {
    if (state.view !== 'earth' || saver || TV || !globeDrag || globeDrag.moved) return;
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    if (onCard(x, y)) { if (onCardClose(x, y)) pickCity(null); return; }
    if (moonNear(e)) { if (picked || pickedSat || pickedFeed) pickCity(null); toggleMoonPop(); return; }
    closeMoonPop();
    const sat = satNear(x, y, e.pointerType === 'mouse' ? 16 : 24);
    if (sat) { picked = pickedFeed = null; pickedSat = sat.id; render(); return; }
    const feed = feedNear(x, y, e.pointerType === 'mouse' ? 12 : 20);
    if (feed) { picked = pickedSat = null; pickedFeed = feed.key; render(); return; }
    const city = cityAt(x, y, e.pointerType === 'mouse' ? 12 : 22);
    if (city || picked || pickedSat || pickedFeed) pickCity(city);
  };
  const endDrag = (e) => {
    touches.delete(e.pointerId);
    if (touches.size < 2) pinch = null;
    dragging = false; globeDrag = null; releaseBubble('time');
  };
  canvas.addEventListener('pointerup', (e) => { tapGlobe(e); endDrag(e); });
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('dblclick', () => { if (state.view === 'earth') { globeTurn = null; globeZoom = 1; render(); } });
  $('recentre').addEventListener('click', () => { globeTurn = null; globeZoom = 1; santaFollow = false; refresh(); });
  $('zoom-in').addEventListener('click', () => setGlobeZoom(globeZoom * 1.6));
  $('zoom-out').addEventListener('click', () => setGlobeZoom(globeZoom / 1.6));
  // Mouse wheel or trackpad: zoom the globe
  canvas.addEventListener('wheel', (e) => {
    if (state.view !== 'earth') return;
    e.preventDefault();
    setGlobeZoom(globeZoom * Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });

  // Share a link to this place: the share sheet where there is one, otherwise copy it
  $('share-place').addEventListener('click', async () => {
    const url = placeLink();
    url.searchParams.delete('screensaver');
    const title = `Sun Path · ${state.place.name}`;
    const btn = $('share-place');
    const done = (text) => { btn.textContent = text; setTimeout(() => { btn.textContent = 'Share link to this place'; }, 2000); };
    try {
      if (navigator.share && isPhone()) { await navigator.share({ title, url: url.href }); return; }
      await navigator.clipboard.writeText(url.href);
      done('Link copied ✓');
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      prompt('Copy this link:', url.href);
    }
  });

  // Screensaver: start from the Place card; any input ends it (after a moment's grace)
  $('start-saver').addEventListener('click', () => { openCard(false); startSaver(true); });
  $('saver-chip').addEventListener('click', () => startSaver(true));
  const saverInput = (e) => {
    if (!saver) return;
    if (!saver.manual) { if (e.type === 'keydown' && e.key === 'Escape') stopSaver(); return; }
    if (performance.now() - saver.start < 1000) return;
    if (e.type === 'pointermove') {
      if (saver.startX === null) { saver.startX = e.clientX; saver.startY = e.clientY; return; }
      if (Math.hypot(e.clientX - saver.startX, e.clientY - saver.startY) < 12) return;
    }
    e.preventDefault();
    e.stopPropagation();
    stopSaver();
  };
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel']) window.addEventListener(type, saverInput, { capture: true, passive: false });
  document.addEventListener('fullscreenchange', () => { if (saver && saver.manual && !document.fullscreenElement && performance.now() - saver.start > 1000) stopSaver(); });

  // Christmas: follow Santa round Ireland on the globe
  $('santa-btn').addEventListener('click', () => {
    const sa = santaAt(selectedInstant());
    if (!sa) return;
    santaFollow = !santaFollow;
    picked = null;
    pickedSat = pickedFeed = null;
    if (santaFollow) {
      // close in over Ireland while he's delivering; further out while he's flying
      globeZoom = ['between', 'delivering'].includes(sa.phase) ? ZOOM_MAX : ['flying', 'returning'].includes(sa.phase) ? 2.2 : 1.6;
    } else {
      globeTurn = null;
      globeZoom = 1;
    }
    refresh();
  });

  // Sky / Earth switch
  for (const b of document.querySelectorAll('.view-switch button')) {
    b.addEventListener('click', () => {
      state.view = b.dataset.view;
      picked = null;
      pickedSat = pickedFeed = null;
      canvas.style.cursor = '';
      globeTurn = null;
      santaFollow = false;
      closeMoonPop();
      saveSettings();
      refresh();
    });
  }

  // The Santa and ISS buttons hang under the top bar, which wraps to two rows on narrow phones
  const bar = document.querySelector('#hud-top .bar');
  new ResizeObserver(() => { if (bar.offsetHeight) document.documentElement.style.setProperty('--bar-bottom', `${Math.round(bar.getBoundingClientRect().bottom)}px`); }).observe(bar);
  const ro = new ResizeObserver(() => { if (day) render(); });
  for (const el of [canvas, $('hud-top'), $('hud-bottom')]) ro.observe(el);
  new ResizeObserver(() => { if (day) drawEarthCard(selectedInstant()); }).observe($('e-diagram'));

  if (!TV) bindHideUI();

  // Satellites cross the sky in minutes, so live views with one in are redrawn every second
  setInterval(() => {
    if (!state.live || saver || TV || document.hidden || !day || !satsOn(Date.now())) return;
    if (state.view === 'earth' || SATS.some((s) => satUsable(s.id, Date.now()) && (satLook(satPos(s.id, Date.now()) || { ecf: { x: 0, y: 0, z: 0 } }).alt > 0))) render();
  }, 1000);

  // Keep live mode ticking
  setInterval(() => {
    if (!state.live) return;
    syncToNow();
    refresh();
  }, 20000);
}

loadSettings();
syncAddress();
if (TV) {
  document.documentElement.classList.add('tv');
  state.live = true;
}
syncToNow();
bind();
refresh();
if (SAVER_URL) startSaver(false);
