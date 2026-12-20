// Every morning: tell each subscribed phone that the new painting is ready.
// The notification also puts a red dot on the Up Close home-screen icon until that day is played.
import { getStore } from "@netlify/blobs";
import webpush from "web-push";
import { vapidKeys } from "./api.mjs";

export default async () => {
  const store = getStore({ name: "upclose", consistency: "strong" });
  const subs = (await store.get("subs", { type: "json" })) || {};
  const keys = Object.keys(subs);
  if (!keys.length) return;
  const { publicKey, privateKey } = await vapidKeys(store);
  webpush.setVapidDetails(process.env.URL || "https://upclose.netlify.app", publicKey, privateKey);
  const payload = JSON.stringify({ title: "Up Close", body: "Today's painting is ready. Can you name it?" });
  const gone = [];
  let failed = 0;
  await Promise.all(keys.map(async (k) => {
    try { await webpush.sendNotification(subs[k].sub, payload, { TTL: 60 * 60 * 12 }); }
    catch (e) { if (e && (e.statusCode === 404 || e.statusCode === 410)) gone.push(k); else { failed++; console.log("push failed", e && e.statusCode); } }
  }));
  if (gone.length) {
    const cur = (await store.get("subs", { type: "json" })) || {};
    for (const k of gone) delete cur[k];
    await store.setJSON("subs", cur);
  }
  console.log(`Up Close daily alert: sent ${keys.length - gone.length - failed}, failed ${failed}, removed ${gone.length}`);
};

// 15:00 UTC = 7 am Pacific / 8 am Mountain (an hour later during daylight time).
export const config = { schedule: "0 15 * * *" };
