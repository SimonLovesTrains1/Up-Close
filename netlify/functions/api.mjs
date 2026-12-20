// Up Close family scoreboard API, stored in Netlify Blobs.
// Every route except /api/img/* needs the family passcode (FAMILY_CODE env var) in the x-family-code header.
import { getStore } from "@netlify/blobs";
import webpush from "web-push";
import { createHash } from "node:crypto";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const norm = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const slug = (s) => norm(s).replace(/ /g, "-").slice(0, 32);
const text = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);

function codeOk(req) {
  const want = (process.env.FAMILY_CODE || "").trim().toLowerCase();
  if (!want) return true; // no passcode set: open to anyone with the link
  return (req.headers.get("x-family-code") || "").trim().toLowerCase() === want;
}

// Read-modify-write with an etag check, so two phones saving at once don't overwrite each other.
async function update(store, key, change) {
  for (let i = 0; i < 6; i++) {
    const cur = await store.getWithMetadata(key, { type: "json" });
    const data = (cur && cur.data) || {};
    const next = change(data);
    if (next === null) return data;
    const res = await store.setJSON(key, next, cur ? { onlyIfMatch: cur.etag } : { onlyIfNew: true });
    if (!res || res.modified !== false) return next;
  }
  throw new Error("busy");
}

function cleanResult(id, doc) {
  const m = /^(\d{4}-\d{2}-\d{2})_([a-z0-9-]{1,32})$/.exec(id || "");
  if (!m || !doc || doc.date !== m[1] || doc.player !== m[2]) return null;
  const guesses = Array.isArray(doc.guesses) ? doc.guesses.slice(0, 6) : [];
  const g = guesses
    .filter((x) => x && ["x", "a", "s", "w"].includes(x.r))
    .map((x) => ({ t: text(x.t, 120), r: x.r, ...(x.id ? { id: text(x.id, 64) } : {}) }));
  const solved = g.some((x) => x.r === "w");
  return {
    player: m[2],
    date: m[1],
    pid: text(doc.pid, 64),
    guesses: g,
    done: solved || g.length >= 6 || !!doc.done,
    solved,
    n: g.length,
    at: Date.now(),
  };
}

export default async (req) => {
  const store = getStore({ name: "upclose", consistency: "strong" });
  const path = new URL(req.url).pathname.replace(/^\/api/, "");

  // Uploaded painting images (ids are unguessable, and pictures alone give nothing away).
  if (req.method === "GET" && path.startsWith("/img/")) {
    const id = decodeURIComponent(path.slice(5));
    if (!/^c-[a-z0-9-]{1,60}$/.test(id)) return new Response("Not found", { status: 404 });
    const r = await store.getWithMetadata("img/" + id, { type: "arrayBuffer" });
    if (!r) return new Response("Not found", { status: 404 });
    return new Response(r.data, {
      headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=31536000, immutable" },
    });
  }

  if (!codeOk(req)) return json({ error: "passcode" }, 401);

  if (req.method === "GET" && path === "/push-key") {
    return json({ key: (await vapidKeys(store)).publicKey });
  }

  if (req.method === "GET" && path === "/state") {
    const [players, curated, hidden, listing] = await Promise.all([
      store.get("players", { type: "json" }),
      store.get("curated", { type: "json" }),
      store.get("hidden", { type: "json" }),
      store.list({ prefix: "results/" }),
    ]);
    const parts = await Promise.all(listing.blobs.map((b) => store.get(b.key, { type: "json" })));
    return json({
      players: players || {},
      curated: curated || {},
      hidden: Object.keys(hidden || {}).sort(),
      results: Object.assign({}, ...parts.filter(Boolean)),
    });
  }

  if (req.method !== "POST") return json({ error: "not found" }, 404);
  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: "bad request" }, 400);
  }

  if (path === "/check") return json({ ok: true });

  if (path === "/result") {
    const doc = cleanResult(body.id, body.doc);
    if (!doc) return json({ error: "bad result" }, 400);
    await update(store, "results/" + doc.date.slice(0, 7), (all) => {
      const old = all[body.id];
      if (old && (old.guesses || []).length > doc.guesses.length) return null; // never go backwards
      all[body.id] = doc;
      return all;
    });
    return json({ ok: true });
  }

  if (path === "/subscribe") {
    const sub = body.subscription;
    if (!sub || typeof sub.endpoint !== "string" || !/^https:\/\//.test(sub.endpoint) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth)
      return json({ error: "subscription" }, 400);
    const k = createHash("sha256").update(sub.endpoint).digest("hex").slice(0, 32);
    await update(store, "subs", (all) => ({ ...all, [k]: { sub: { endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) } }, player: text(body.player, 32), at: Date.now() } }));
    return json({ ok: true });
  }

  if (path === "/unsubscribe") {
    const k = createHash("sha256").update(String(body.endpoint || "")).digest("hex").slice(0, 32);
    await update(store, "subs", (all) => { if (!all[k]) return null; const n = { ...all }; delete n[k]; return n; });
    return json({ ok: true });
  }

  if (path === "/hide") {
    const id = String(body.id || "");
    if (!/^[a-z0-9-]{1,64}$/.test(id)) return json({ error: "id" }, 400);
    await update(store, "hidden", (all) => {
      const next = { ...all };
      if (body.hidden) next[id] = true; else delete next[id];
      return next;
    });
    return json({ ok: true });
  }

  if (path === "/player") {
    const name = text(body.name, 24);
    const k = slug(name);
    if (!k) return json({ error: "name" }, 400);
    await update(store, "players", (all) => (all[k] ? null : { ...all, [k]: name }));
    return json({ ok: true, key: k });
  }

  if (path === "/painting") {
    const d = body.doc || {};
    const id = String(d.id || "");
    if (!/^c-[a-z0-9-]{1,60}$/.test(id)) return json({ error: "id" }, 400);
    if (!text(d.t, 1) || !text(d.a, 1)) return json({ error: "title and artist are needed" }, 400);
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(body.image || "");
    if (!m) return json({ error: "image must be a JPEG" }, 400);
    const bytes = Buffer.from(m[1], "base64");
    if (bytes.length > 3_000_000) return json({ error: "image is too large" }, 413);
    await store.set("img/" + id, bytes);
    let date = isDate(d.date) ? d.date : null;
    const saved = await update(store, "curated", (all) => {
      const taken = new Set(Object.values(all).map((c) => c.date));
      let day = date;
      if (!day || taken.has(day)) {
        const t = new Date();
        t.setUTCDate(t.getUTCDate() + 1);
        day = t.toISOString().slice(0, 10);
        while (taken.has(day)) {
          const n = new Date(day + "T00:00:00Z");
          n.setUTCDate(n.getUTCDate() + 1);
          day = n.toISOString().slice(0, 10);
        }
      }
      date = day;
      return {
        ...all,
        [id]: {
          id,
          t: text(d.t, 120),
          a: text(d.a, 80),
          y: text(d.y, 30),
          m: text(d.m, 120),
          c: text(d.c, 240),
          f: text(d.f, 400),
          al: [],
          w: +d.w || 1,
          h: +d.h || 1,
          fx: Math.min(1, Math.max(0, +d.fx || 0.5)),
          fy: Math.min(1, Math.max(0, +d.fy || 0.5)),
          date: day,
          by: text(d.by, 32),
          added: Date.now(),
        },
      };
    });
    return json({ ok: true, date: saved[id].date });
  }

  return json({ error: "not found" }, 404);
};

// The push keys are made once and kept in the store, so there is nothing to set up by hand.
export async function vapidKeys(store) {
  let k = await store.get("vapid", { type: "json" });
  if (!k) {
    const fresh = webpush.generateVAPIDKeys();
    const res = await store.setJSON("vapid", fresh, { onlyIfNew: true });
    k = res && res.modified === false ? await store.get("vapid", { type: "json" }) : fresh;
  }
  return k;
}

export const config = { path: "/api/*" };
