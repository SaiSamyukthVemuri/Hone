import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";
import { build } from "vite";

const output = process.argv[2];
if (process.argv.length !== 3 || !output) throw new Error("Usage: node scripts/hone-demo/render.mjs NEW_DIRECTORY");
await mkdir(output);

const root = path.resolve(import.meta.dirname, "../..");
const bundle = await build({
  root, configFile: false, envDir: false, publicDir: false, logLevel: "error",
  resolve: { alias: { "@": root } },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  oxc: { jsx: { runtime: "automatic" } },
  build: {
    write: false, assetsInlineLimit: Infinity,
    lib: { entry: path.join(import.meta.dirname, "entry.tsx"), name: "HoneDemo", formats: ["iife"] },
  },
});
const assets = (Array.isArray(bundle) ? bundle : [bundle]).flatMap(part => part.output);
const script = assets.find(item => item.type === "chunk");
const stylesheet = assets.find(item => item.fileName.endsWith(".css"));
assert(script && stylesheet, "Expected a standalone script and stylesheet");

const fps = 24;
const work = await mkdtemp(path.join(tmpdir(), "hone-demo-"));
let browser;
const clips = [];
const highlights = [];
async function encode(timeline, name) {
  const manifest = timeline.map(({ file, frames }) => `file '${file}'\nduration ${frames / fps}`);
  // Constraint: The concat demuxer needs the final file repeated to honour its duration.
  manifest.push(`file '${timeline.at(-1).file}'`);
  const frames = timeline.reduce((total, shot) => total + shot.frames, 0);
  await writeFile(path.join(work, "frames.txt"), manifest.join("\n"));
  execFileSync("ffmpeg", ["-loglevel", "error", "-f", "concat", "-i", path.join(work, "frames.txt"), "-vf", `fps=${fps}`, "-frames:v", String(frames), "-c:v", "libx264",
    "-threads", "2", "-pix_fmt", "yuv420p", "-crf", "15", "-movflags", "+faststart", "-an",
    path.resolve(output, name)]);
}
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  for (const scene of ["areas", "visits"]) {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 720 }, offline: true, serviceWorkers: "block",
    });
    const errors = [];
    page.setDefaultTimeout(5000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.route("**/*", route => {
      errors.push("A demo tried to access the network");
      return route.abort();
    });
    await page.setContent(`<!doctype html><html lang="en"><head>
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data:">
      </head><body data-scene="${scene}"><div id="film"></div></body></html>`);
    await page.addStyleTag({ content: stylesheet.source });
    await page.addScriptTag({ content: script.code });
    assert.deepEqual(errors, []);
    await page.locator("h2").waitFor();
    await page.evaluate(() => document.fonts.ready);

    const timeline = [];
    let lastStep = 0;
    async function hold(frames) {
      assert.deepEqual(errors, []);
      assert(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight &&
        document.documentElement.scrollWidth <= innerWidth), "Content does not fit the frame");
      const file = `${scene}-${timeline.length}.png`;
      await page.screenshot({ path: path.join(work, file), animations: "disabled" });
      timeline.push({ file, frames });
    }
    let x = 1160, y = 620;
    async function move(toX, toY) {
      for (let i = 1; i <= 14; i++) {
        const t = (1 - Math.cos(Math.PI * i / 14)) / 2;
        const point = { x: x + (toX - x) * t, y: y + (toY - y) * t };
        await page.mouse.move(point.x, point.y);
        await page.locator("#pointer").evaluate((el, pos) => {
          el.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
        }, point);
        await hold(1);
      }
      x = toX;
      y = toY;
    }
    async function step(caption, target, expected) {
      lastStep = timeline.length;
      await page.locator("#instruction").evaluate((el, text) => { el.textContent = text; }, caption);
      await page.evaluate(() => document.fonts.ready);
      await hold(22);
      const box = await target.boundingBox();
      assert(box, caption);
      await move(box.x + box.width / 2, box.y + box.height / 2);
      await hold(4);
      await page.mouse.click(x, y);
      await expected.waitFor();
      await hold(27);
    }

    if (scene === "areas") {
      const button = name => page.getByRole("button", { name, exact: true });
      await step("Select Cheeks", button("Cheeks"), page.getByRole("group", { name: "Side for Cheeks" }));
      await step("Choose the left side", button("Left"), page.getByRole("button", { name: "Left", pressed: true }));
      await step("Add Jawline", button("Jawline"), page.getByRole("group", { name: "Side for Jawline" }));
      await step("Set both areas to Left", page.getByTestId("apply-all-left"), page.getByRole("button", { name: "Left", pressed: true }).nth(1));
    } else {
      await step("Compare monthly visits", page.getByText("View chart data"), page.getByRole("table"));
    }
    await move(1220, 655);
    await page.locator("#pointer").evaluate(el => { el.style.display = "none"; });
    await hold(40);
    await page.screenshot({ path: path.join(output, `Hone-${scene}.png`) });
    await page.close();

    const clip = `Hone-${scene}.mp4`;
    await encode(timeline, clip);
    highlights.push(...timeline.slice(lastStep));
    clips.push(`file '${clip}'`);
  }
  await encode(highlights, "Hone-highlights.mp4");
  await writeFile(path.join(output, "clips.txt"), clips.join("\n"));
  execFileSync("ffmpeg", ["-loglevel", "error", "-f", "concat", "-i", path.join(output, "clips.txt"),
    "-c", "copy", "-movflags", "+faststart", path.join(output, "Hone-demo.mp4")]);
  await rm(path.join(output, "clips.txt"));
} finally {
  await browser?.close();
  await rm(work, { recursive: true, force: true });
}
