// Runs during the Netlify build, after fetch-art. Rewrites the pages' inline scripts (and the service worker)
// into older JavaScript so the game also runs on older iPads and iPhones (Safari 11 / iOS 11 and up).
// The files in the repo stay as written; only the published copies are changed.
import fs from "node:fs/promises";
import { transform } from "esbuild";

const TARGET = ["safari11", "ios11"];

async function fixPage(file) {
  const html = await fs.readFile(file, "utf8");
  const parts = html.split(/(<script>[\s\S]*?<\/script>)/);
  for (let i = 1; i < parts.length; i += 2) {
    const code = parts[i].slice("<script>".length, -"</script>".length);
    const out = await transform(code, { target: TARGET, loader: "js", charset: "utf8", supported: { destructuring: true } });
    parts[i] = "<script>" + out.code.replace(/<\/script/gi, "<\\/script") + "</script>";
  }
  await fs.writeFile(file, parts.join(""));
}

async function fixScript(file) {
  const code = await fs.readFile(file, "utf8");
  const out = await transform(code, { target: TARGET, loader: "js", charset: "utf8", supported: { destructuring: true } });
  await fs.writeFile(file, out.code);
}

try {
  await fixPage("public/index.html");
  await fixPage("public/review.html");
  await fixScript("public/sw.js");
  await fixScript("public/paintings.js");
  console.log("Up Close: scripts rewritten for older Safari");
} catch (e) {
  // If this ever fails, publish the modern version rather than failing the whole build.
  console.log("Up Close: compatibility step skipped (" + (e && e.message) + ")");
}
