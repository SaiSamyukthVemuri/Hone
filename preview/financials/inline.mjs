import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
const dist = process.argv[2];
const out = process.argv[3];
let html = readFileSync(path.join(dist, "index.html"), "utf8");
const assets = path.join(dist, "assets");
for (const f of readdirSync(assets)) {
  const body = readFileSync(path.join(assets, f), "utf8");
  if (f.endsWith(".css")) html = html.replace(new RegExp(`<link[^>]+${f.replace(".", "\\.")}[^>]*>`), () => `<style>${body}</style>`);
  if (f.endsWith(".js")) {
    html = html.replace(new RegExp(`<script[^>]+${f.replace(".", "\\.")}[^>]*></script>`), "");
    html = html.replace("</body>", () => `<script type="module">${body.replace(/<\/script/g, "<\\/script")}</script>\n</body>`);
  }
}
writeFileSync(out, html);
console.log(out, html.length);
