/* LeadMi weather: NOAA's own daily forecast (National Blend of Models), cut down to the airports near our stores.
 *
 * GET /api/weather?run=2026-12-24 -> { run, st: { KTXK: { ll: [lat, lon], d: [[rain, off, ice], …3] } } }
 *   d[0] is the day after the run, d[1] two days after, d[2] three. For each day:
 *     rain  chance of rain from about 6 AM to 6 PM, 0 to 100
 *     off   the high, in °F above (+) or below (−) normal for the date
 *     ice   1 when ice or snow is likely to stick, else 0
 * 404 until NOAA has posted that morning's run (about 7 to 8 AM Central).
 *
 * NOAA posts one 20 MB text file a run, which no browser should download, so this reads it and Vercel keeps the answer: a posted run never changes.
 * NOAA only sees the date asked for: never a store, the company or any sales. Its forecasts are public domain, free for business use
 * (https://registry.opendata.aws/noaa-nbm/). No keys and nothing to set up. Used by cstore-forecast.js. */
"use strict";
const SRC = day => "https://noaa-nbm-grib2-pds.s3.amazonaws.com/blend." + day.replace(/-/g, "") + "/12/text/blend_nbetx.t12z";
const KEEP_DAYS = 100, DAYS = 3;
// airports near the stores: [latitude, longitude]
const AIRPORTS = { K0F2: [33.60, -97.78], K1F0: [34.15, -97.12], K3F3: [32.07, -93.77], K4F2: [32.18, -94.30], K4O4: [33.91, -94.86], KACT: [31.62, -97.23], KADF: [34.10, -93.07], KADS: [32.97, -96.84], KAFW: [32.99, -97.32], KASL: [32.52, -94.31], KATA: [33.10, -94.20], KBAD: [32.50, -93.67], KCDH: [33.62, -92.77], KCNW: [31.63, -97.07], KCRS: [32.03, -96.40], KDAL: [32.84, -96.84], KDEQ: [34.05, -94.40], KDFW: [32.90, -97.02], KDKR: [31.31, -95.40], KDTN: [32.54, -93.75], KDTO: [33.21, -97.20], KDUA: [33.94, -96.39], KELD: [33.22, -92.81], KF00: [33.61, -96.18], KF44: [32.16, -95.83], KF46: [32.93, -96.44], KFTW: [32.82, -97.36], KFWS: [32.56, -97.31], KGGG: [32.39, -94.71], KGKY: [32.66, -97.09], KGOP: [31.42, -97.80], KGPM: [32.70, -97.05], KGRK: [31.07, -97.83], KGTU: [30.68, -97.68], KGVT: [33.07, -96.07], KGYI: [33.71, -96.67], KHHW: [34.03, -95.53], KHLR: [31.13, -97.72], KHQZ: [32.75, -96.53], KILE: [31.08, -97.68], KINJ: [32.08, -97.10], KJDD: [32.74, -95.50], KJSO: [31.87, -95.22], KJWY: [32.46, -96.91], KJXI: [32.70, -94.95], KLFK: [31.24, -94.75], KLNC: [32.58, -96.72], KLUD: [33.25, -97.58], KLXY: [31.64, -96.51], KLZZ: [31.11, -98.20], KMEZ: [34.55, -94.20], KNFW: [32.77, -97.45], KOCH: [31.58, -94.71], KOSA: [33.10, -94.96], KPRX: [33.63, -95.45], KPSN: [31.78, -95.71], KPWG: [31.48, -97.32], KRBD: [32.68, -96.87], KRFI: [32.15, -94.85], KSHV: [32.45, -93.84], KSLR: [33.17, -95.62], KT35: [30.88, -96.97], KTKI: [33.18, -96.59], KTPL: [31.15, -97.42], KTRL: [32.71, -96.27], KTXK: [33.46, -93.99], KTYR: [32.36, -95.40], KUTS: [30.74, -95.59], KXBP: [33.18, -97.83] };

/* One airport's block, a row per measure. Columns are 12 hours apart from 24 hours after the run, so they alternate night, day, night, day:
   the day columns are 1, 3, 5… The high's row ends with the normal low and high for the date. A value may run into its neighbour ("-99-99"). */
function readBlock(text) {
  const R = {};
  text.split("\n").forEach(l => { const k = l.slice(1, 4); if (/^(TXN|P12|S12|I12)$/.test(k)) R[k] = (l.slice(5).match(/-?\d+/g) || []).map(Number); });
  if (!R.TXN || !R.P12 || R.TXN.length < 17) return null;
  const normal = R.TXN[16], ok = v => v != null && v > -99, at = (k, i) => R[k] && ok(R[k][i]) ? R[k][i] : 0, out = [];
  for (let n = 0; n < DAYS; n++) {
    const day = 2 * n + 1, night = day - 1; if (!ok(R.TXN[day]) || !ok(R.P12[day])) return null;
    const ice = at("I12", night) + at("I12", day), snow = at("S12", night) + at("S12", day);   // hundredths of an inch of ice, tenths of snow, from the night before on
    out.push([R.P12[day], R.TXN[day] - normal, (ice >= 3 || snow >= 3) && ok(R.TXN[night]) && R.TXN[night] <= 33 ? 1 : 0]);
  }
  return out;
}
function parse(file) {
  const st = {};
  Object.keys(AIRPORTS).forEach(k => {
    const a = file.search(new RegExp("^ " + k + "\\s+NBM\\b", "m")); if (a < 0) return;
    const rest = file.slice(a, a + 6000), end = rest.search(/\n\s*\n/), d = readBlock(end < 0 ? rest : rest.slice(0, end)); if (d) st[k] = { ll: AIRPORTS[k], d };
  });
  return st;
}
const isDay = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + "T00:00:00Z")) && new Date(s + "T00:00:00Z").toISOString().slice(0, 10) === s;

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  const say = (code, body, keep) => { res.setHeader("Cache-Control", keep); res.statusCode = code; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(body)); };
  if (req.method === "OPTIONS") { res.statusCode = 204; return res.end(); }
  if (req.method !== "GET") return say(405, { error: "GET only" }, "no-store");
  const run = new URL(req.url, "http://x").searchParams.get("run") || "", old = (Date.now() - Date.parse(run + "T12:00:00Z")) / 864e5;
  if (!isDay(run) || old < -1 || old > KEEP_DAYS) return say(400, { error: "run must be a day in the last " + KEEP_DAYS + " days, like 2026-12-24" }, "public, max-age=3600");
  try {
    const r = await fetch(SRC(run));
    if (r.status === 404 || r.status === 403) return say(404, { error: "Not posted yet" }, "public, max-age=300, s-maxage=300");
    if (!r.ok) throw new Error("NOAA " + r.status);
    const st = parse(await r.text()); if (!Object.keys(st).length) throw new Error("NOAA's file has changed shape");
    return say(200, { run, st }, "public, max-age=86400, s-maxage=31536000");
  } catch (e) { console.error("weather", run, e.message); return say(502, { error: "Couldn't read NOAA's forecast" }, "no-store"); }
};
module.exports._t = { readBlock, parse, isDay, AIRPORTS };
