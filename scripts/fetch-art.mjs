// Runs during the Netlify build. Looks up each painting in art-list.mjs in the museum's open-access API,
// downloads its public-domain image, resizes it, picks a detailed spot for the opening zoom,
// and writes public/art.json plus public/art/<id>.jpg. Anything that doesn't match exactly is skipped.
// It never fails the build: if the museums can't be reached, the game still runs on its built-in paintings.
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import LIST from "./art-list.mjs";

const OUT = path.resolve("public");
const UA = { "User-Agent": "UpCloseFamilyGame/1.0 (personal, non-commercial)", "AIC-User-Agent": "UpCloseFamilyGame/1.0" };
const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const words = (s) => new Set(norm(s).split(" "));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJSON(url) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: UA });
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
    } catch (e) {}
    await sleep(800 * (i + 1));
  }
  return null;
}
async function getBytes(url) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: UA });
      if (r.ok) return Buffer.from(await r.arrayBuffer());
    } catch (e) {}
    await sleep(800 * (i + 1));
  }
  return null;
}

function matches(item, title, artist, date) {
  const tw = words(title), aw = words(artist);
  if (!item.match.every((w) => tw.has(w))) return false;
  if (!aw.has(item.artist)) return false;
  if (item.yr && !String(date || "").includes(item.yr)) return false;
  return true;
}

async function findAIC(item) {
  const fields = "id,title,artist_title,date_display,image_id,is_public_domain,artwork_type_title";
  const d = await getJSON(`https://api.artic.edu/api/v1/artworks/search?q=${encodeURIComponent(item.q)}&fields=${fields}&limit=15`);
  for (const a of (d && d.data) || []) {
    if (!a.is_public_domain || !a.image_id) continue;
    if (a.artwork_type_title && !/painting/i.test(a.artwork_type_title)) continue;
    if (!matches(item, a.title, a.artist_title, a.date_display)) continue;
    const base = (d.config && d.config.iiif_url) || "https://www.artic.edu/iiif/2";
    return {
      urls: [`${base}/${a.image_id}/full/1686,/0/default.jpg`, `${base}/${a.image_id}/full/843,/0/default.jpg`],
      y: a.date_display, m: "Art Institute of Chicago", link: `https://www.artic.edu/artworks/${a.id}`, museumTitle: a.title,
    };
  }
  return null;
}

async function findMet(item) {
  const s = await getJSON(`https://collectionapi.metmuseum.org/public/collection/v1/search?hasImages=true&q=${encodeURIComponent(item.q)}`);
  const ids = ((s && s.objectIDs) || []).slice(0, 20);
  for (const id of ids) {
    const o = await getJSON(`https://collectionapi.metmuseum.org/public/collection/v1/objects/${id}`);
    await sleep(60);
    if (!o || !o.isPublicDomain || !o.primaryImage) continue;
    if (o.classification && !/painting/i.test(o.classification)) continue;
    if (!matches(item, o.title, o.artistDisplayName, o.objectDate)) continue;
    return { urls: [o.primaryImage], y: o.objectDate, m: "The Metropolitan Museum of Art, New York", link: o.objectURL, museumTitle: o.title };
  }
  return null;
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

async function one(item) {
  const hit = item.src === "aic" ? await findAIC(item) : await findMet(item);
  if (!hit) return { skip: item.id, why: "no exact public-domain match" };
  let raw = null;
  for (const u of hit.urls) { raw = await getBytes(u); if (raw) break; }
  if (!raw) return { skip: item.id, why: "image download failed" };
  const img = sharp(raw).rotate().resize(1200, 1200, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82, mozjpeg: true });
  const { data, info } = await img.toBuffer({ resolveWithObject: true });
  await fs.writeFile(path.join(OUT, "art", item.id + ".jpg"), data);
  const { fx, fy } = await focusPoint(data);
  return {
    id: item.id, t: item.t, a: item.a, y: hit.y || "", m: hit.m, c: item.c, f: item.f, al: item.al || [],
    w: info.width, h: info.height, fx, fy, link: hit.link, museumTitle: hit.museumTitle, art: true,
  };
}

async function main() {
  await fs.mkdir(path.join(OUT, "art"), { recursive: true });
  const out = [], skipped = [];
  let i = 0;
  async function worker() {
    while (i < LIST.length) {
      const item = LIST[i++];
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
