// Runs during the Netlify build. Looks up each painting in art-list.mjs in the museum's open-access API,
// downloads its public-domain image, resizes it, picks a detailed spot for the opening zoom,
// and writes public/art.json plus public/art/<id>.jpg. Anything that doesn't match exactly is skipped.
// It never fails the build: if the museums can't be reached, the game still runs on its built-in paintings.
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import LIST from "./art-list.mjs";

const OUT = path.resolve("public");
const UA = { "User-Agent": "Mozilla/5.0 (compatible; UpCloseFamilyGame/1.0; personal, non-commercial)", "AIC-User-Agent": "UpCloseFamilyGame/1.0", Accept: "application/json, image/*;q=0.9, */*;q=0.5" };
let lastStatus = "";
const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const words = (s) => new Set(norm(s).split(" "));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJSON(url) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: UA });
      lastStatus = "HTTP " + r.status;
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
    } catch (e) { lastStatus = "network error: " + (e && e.message); }
    await sleep(800 * (i + 1));
  }
  return null;
}
async function getBytes(url) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: UA });
      lastStatus = "HTTP " + r.status;
      if (r.ok) return Buffer.from(await r.arrayBuffer());
    } catch (e) { lastStatus = "network error: " + (e && e.message); }
    await sleep(800 * (i + 1));
  }
  return null;
}

function matches(item, title, artist, date) {
  const tw = words(title), aw = words(artist);
  const sets = Array.isArray(item.match[0]) ? item.match : [item.match];   // one list of words, or several alternatives
  if (!sets.some((set) => set.every((w) => tw.has(w)))) return false;
  const arts = Array.isArray(item.artist) ? item.artist : [item.artist];
  if (!arts.some((a) => !a || aw.has(a))) return false;   // "" = no known artist (e.g. medieval tapestries)
  if (item.yr && !String(date || "").includes(item.yr)) return false;
  return true;
}

async function findAIC(item) {
  const fields = "id,title,artist_title,date_display,image_id,is_public_domain,artwork_type_title";
  // The full query first, then just the title words.
  const tries = [item.q, item.t.split(" (")[0]];
  let d = null, all = [];
  for (const q of tries) {
    d = await getJSON(`https://api.artic.edu/api/v1/artworks/search?q=${encodeURIComponent(q)}&fields=${fields}&limit=40`);
    if (d) all = all.concat(d.data || []);
  }
  if (!all.length && !d) return { why: "Art Institute search failed (" + lastStatus + ")" };
  for (const a of all) {
    if (!a.is_public_domain || !a.image_id) continue;
    if (!matches(item, a.title, a.artist_title, a.date_display)) continue;
    const base = (d.config && d.config.iiif_url) || "https://www.artic.edu/iiif/2";
    return {
      urls: [`${base}/${a.image_id}/full/1686,/0/default.jpg`, `${base}/${a.image_id}/full/843,/0/default.jpg`],
      y: a.date_display, m: "Art Institute of Chicago", link: `https://www.artic.edu/artworks/${a.id}`, museumTitle: a.title,
    };
  }
  return { why: "Art Institute: " + all.length + " results, none matched title, artist and date" };
}

const MET = "https://collectionapi.metmuseum.org/public/collection/v1";
async function findMet(item) {
  // Title-only search first (more precise), then a general search.
  const tries = [
    `${MET}/search?title=true&hasImages=true&q=${encodeURIComponent(item.t.split(" (")[0])}`,
    `${MET}/search?hasImages=true&q=${encodeURIComponent(item.q)}`,
  ];
  let looked = 0, failed = "";
  const seen = new Set();
  for (const url of tries) {
    const s = await getJSON(url);
    if (!s) { failed = lastStatus; continue; }
    for (const id of (s.objectIDs || []).slice(0, 40)) {
      if (seen.has(id)) continue;
      seen.add(id);
      const o = await getJSON(`${MET}/objects/${id}`);
      looked++;
      await sleep(40);
      if (!o || !o.isPublicDomain || !(o.primaryImage || o.primaryImageSmall)) continue;
      if (o.classification && !/painting/i.test(o.classification)) continue;
      if (!matches(item, o.title, o.artistDisplayName, o.objectDate)) continue;
      return { urls: [o.primaryImage, o.primaryImageSmall].filter(Boolean), y: o.objectDate, m: "The Metropolitan Museum of Art, New York", link: o.objectURL, museumTitle: o.title };
    }
  }
  if (!looked && failed) return { why: "Met search failed (" + failed + ")" };
  return { why: "Met: checked " + looked + " objects, none matched title, artist and date" + (failed ? "; one search failed (" + failed + ")" : "") };
}

// Pick the most detailed area (away from the edges) for the first, tightest zoom.
async function focusPoint(buf) {
  const N = 64, C = 8;
  const { data } = await sharp(buf).greyscale().resize(N, N, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
  const cell = new Array(C * C).fill(0);
  for (let y = 1; y < N - 1; y++)
    for (let x = 1; x < N - 1; x++) {
      const g = Math.abs(data[y * N + x + 1] - data[y * N + x - 1]) + Math.abs(data[(y + 1) * N + x] - data[(y - 1) * N + x]);
      cell[Math.floor(y / (N / C)) * C + Math.floor(x / (N / C))] += g;
    }
  let best = -1, bx = 3.5, by = 3.5;
  for (let cy = 1; cy < C - 1; cy++)
    for (let cx = 1; cx < C - 1; cx++) {
      const v = cell[cy * C + cx];
      if (v > best) { best = v; bx = cx; by = cy; }
    }
  return { fx: +((bx + 0.5) / C).toFixed(3), fy: +((by + 0.5) / C).toFixed(3) };
}

// ---------- Paris paintings: public-domain copies on Wikimedia Commons, found through Wikidata ----------
// Paris museums on Wikidata: the Louvre and the Musée d'Orsay.
const PARIS = {
  louvre: { qid: "Q19675", name: "Musée du Louvre, Paris" },
  orsay: { qid: "Q23402", name: "Musée d'Orsay, Paris" },
  parisx: { qid: null, name: null },   // any other museum in Paris (Orangerie, Marmottan, Petit Palais, Cluny, Rodin...)
};
const ROWS_P = {};
function museumRows(src) { return (ROWS_P[src] ||= loadRows(PARIS[src].qid)); }
async function loadRows(QID) {
  const where = QID
    ? `?item wdt:P31 wd:Q3305213; wdt:P18 ?image; wikibase:sitelinks ?links.
    { ?item wdt:P195 wd:${QID} } UNION { ?item wdt:P195 ?coll. ?coll wdt:P361 wd:${QID} } UNION { ?item wdt:P276 wd:${QID} }`
    : `VALUES ?type { wd:Q3305213 wd:Q184296 }
    ?item wdt:P31 ?type; wdt:P18 ?image; wikibase:sitelinks ?links; wdt:P195 ?coll.
    ?coll wdt:P131* wd:Q90.`;   // paintings and tapestries in any collection located in Paris
  const q = `SELECT ?item ?label ?frLabel ?creatorLabel ?image ?inception ?links ?collLabel WHERE {
    ${where}
    FILTER(?links >= 2)
    OPTIONAL { ?item rdfs:label ?label FILTER(LANG(?label) = "en") }
    OPTIONAL { ?item rdfs:label ?frLabel FILTER(LANG(?frLabel) = "fr") }
    OPTIONAL { ?item wdt:P170 ?creator. }
    OPTIONAL { ?item wdt:P571 ?inception. }
    SERVICE wikibase:label { bd:serviceParam wikibase:language "en,fr". }
  } ORDER BY DESC(?links) LIMIT 8000`;
  const d = await getJSON("https://query.wikidata.org/sparql?format=json&query=" + encodeURIComponent(q));
  const rows = d ? d.results.bindings.map((b) => ({
    item: b.item.value, en: (b.label || {}).value || "", fr: (b.frLabel || {}).value || "",
    artist: (b.creatorLabel || {}).value || "", image: b.image.value, year: ((b.inception || {}).value || "").slice(0, 4),
    links: +b.links.value, coll: (b.collLabel || {}).value || "",
  })) : [];
  if (!d) rows.failed = lastStatus;
  return rows;
}
async function findParis(item) {
  const rows = await museumRows(item.src);
  if (!rows.length) return { why: "Wikidata lookup failed (" + (rows.failed || "no results") + ")" };
  const hit = rows.find((r) => matches(item, r.en + " " + r.fr, r.artist, r.year));   // rows are sorted most famous first
  if (!hit) return { why: "Wikidata: no " + ({ orsay: "Orsay", louvre: "Louvre", parisx: "Paris museum" }[item.src]) + " painting matched title and artist" };
  const file = decodeURIComponent(hit.image.split("/Special:FilePath/")[1] || "");
  return {
    urls: [hit.image.replace(/^http:/, "https:") + "?width=1600"],
    y: item.y || hit.year, m: PARIS[item.src].name || (hit.coll ? hit.coll + ", Paris" : "Paris"), link: "https://commons.wikimedia.org/wiki/File:" + encodeURIComponent(file.replace(/ /g, "_")),
    museumTitle: hit.en || hit.fr, paris: item.src,
  };
}

async function fromMetFile(item) {
  const file = path.join(OUT, "met", item.id + ".jpg");
  const { width, height } = await sharp(file).metadata();
  const fp = item.fx ? { fx: item.fx, fy: item.fy } : await focusPoint(await fs.readFile(file));
  return {
    id: item.id, t: item.t, a: item.a, y: item.y || "", m: "The Metropolitan Museum of Art, New York", c: item.c, f: item.f, al: item.al || [],
    w: width, h: height, ...fp, link: "https://www.metmuseum.org/art/collection/search?q=" + encodeURIComponent(item.t), museumTitle: item.t, dir: "met", art: true,
  };
}

async function one(item) {
  if (item.src === "met") return fromMetFile(item);
  const hit = item.src === "aic" ? await findAIC(item) : PARIS[item.src] ? await findParis(item) : await findMet(item);
  if (!hit || !hit.urls) return { skip: item.id, why: (hit && hit.why) || "no match" };
  let raw = null;
  for (const u of hit.urls) { raw = await getBytes(u); if (raw) break; }
  if (!raw) return { skip: item.id, why: "found it, but the image download failed (" + lastStatus + ")" };
  const img = sharp(raw).rotate().resize(1200, 1200, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82, mozjpeg: true });
  const { data, info } = await img.toBuffer({ resolveWithObject: true });
  await fs.writeFile(path.join(OUT, "art", item.id + ".jpg"), data);
  const { fx, fy } = await focusPoint(data);
  return {
    id: item.id, t: item.tMuseum && hit.museumTitle ? hit.museumTitle : item.t, a: item.a, y: hit.y || "", m: hit.m, c: item.c, f: item.f, al: item.al || [],
    w: info.width, h: info.height, fx, fy, link: hit.link, museumTitle: hit.museumTitle, art: true, ...(hit.paris ? { [hit.paris]: true } : {}),
  };
}

async function main() {
  await fs.mkdir(path.join(OUT, "art"), { recursive: true });
  // The Met blocks build servers (HTTP 403/410), so Met paintings are used only when their image
  // has been downloaded by hand into public/met/<id>.jpg.
  const local = new Set((await fs.readdir(path.join(OUT, "met")).catch(() => [])).map((f) => f.replace(/\.jpg$/, "")));
  const ITEMS = LIST.filter((x) => x.src === "aic" || PARIS[x.src] || local.has(x.id));
  const out = [], skipped = [];
  let i = 0;
  async function worker() {
    while (i < ITEMS.length) {
      const item = ITEMS[i++];
      try {
        const r = await one(item);
        if (r.skip) skipped.push(r); else out.push(r);
      } catch (e) { skipped.push({ skip: item.id, why: String(e && e.message || e) }); }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  const order = new Map(LIST.map((x, k) => [x.id, k]));
  out.sort((a, b) => order.get(a.id) - order.get(b.id));
  await fs.writeFile(path.join(OUT, "art.json"), JSON.stringify({ built: new Date().toISOString(), paintings: out, skipped }));
  console.log(`Up Close art: ${out.length} added, ${skipped.length} skipped`);
  for (const s of skipped) console.log(`  skipped ${s.skip}: ${s.why}`);
}

main().catch(async (e) => {
  console.log("Up Close art: could not fetch museum art (" + (e && e.message) + "); continuing with built-in paintings.");
  try { await fs.writeFile(path.join(OUT, "art.json"), JSON.stringify({ built: new Date().toISOString(), paintings: [], skipped: [] })); } catch {}
});
