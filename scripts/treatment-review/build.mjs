import { build } from "vite";
import { readFileSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const photo = process.argv[2];
let transcript = null;
if (photo) {
  const info = statSync(photo);
  if (!info.isFile() || info.size > 5_000_000) throw Error("Use a cropped machine-only image under 5 MB.");
  transcript = execFileSync("tesseract", ["stdin", "stdout", "-l", "eng", "--psm", "6"], {
    input: readFileSync(photo), encoding: "utf8", timeout: 12000, maxBuffer: 8192,
  });
}

const [bundle] = await build({
  configFile: false, logLevel: "silent", publicDir: false,
  oxc: { jsx: { runtime: "automatic" } },
  resolve: { alias: { "@": resolve(".") } },
  define: { "process.env.NODE_ENV": '"production"', __TRANSCRIPT__: JSON.stringify(transcript) },
  build: {
    write: false, lib: { entry: "scripts/treatment-review/review.tsx", formats: ["iife"], name: "Review" },
  },
});
const shell = readFileSync("scripts/treatment-review/shell.html", "utf8");
const script = bundle.output.find(item => item.type === "chunk").code;
process.stdout.write(shell.replace("<!--bundle-->", () => '<script>' + script.replace(/<\/script/gi, "<\\/script") + '</script>'));
