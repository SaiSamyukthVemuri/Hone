import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { chromium } from "@playwright/test";

const origins = { before: "http://127.0.0.1:3111", after: "http://127.0.0.1:3112" };
const sides = Object.keys(origins);
const routes = { "/": "Start the next treatment where the last one ended", "/login": "Sign in to Hone" };
const markers = {
  Supabase: "supabaseUrl is required",
  Sentry: "sentry.javascript",
  Next: "NEXT_REDIRECT",
  React: "Minified React error",
  PostHog: "posthog-js",
};
const sum = (list) => list.reduce((total, n) => total + n, 0);

function inspectBuild(side) {
  const read = (file) => readFileSync(`${side}/.next/${file}`);
  const { pages } = JSON.parse(read("app-build-manifest.json"));
  const chunks = new Map();
  function inspect(file) {
    if (!chunks.has(file)) {
      const bytes = read(file);
      const contains = Object.keys(markers).filter(key => bytes.includes(markers[key]));
      chunks.set(file, { file, gzip: gzipSync(bytes).length, contains });
    }
    return chunks.get(file);
  }
  const sizes = {};
  for (const entry of Object.keys(pages).filter(name => name.endsWith("/page"))) {
    const files = new Set(pages[entry]);
    const segments = entry.split("/").slice(1, -1);
    for (let i = 0; i <= segments.length; i++) {
      const layout = ["", ...segments.slice(0, i), "layout"].join("/");
      for (const file of pages[layout] ?? []) files.add(file);
    }
    const route = "/" + segments.filter(s => !s.startsWith("(")).join("/");
    sizes[route] = sum([...files].filter(f => f.endsWith(".js")).map(f => inspect(f).gzip));
  }
  assert(sizes["/login"] && sizes["/"] && sizes["/dashboard"]);
  const largest = Object.entries(sizes).sort((a, b) => b[1] - a[1]).slice(0, 10);
  console.log(side, "largest routes (gzip bytes)", JSON.stringify(largest));
  console.log(side, "largest initial chunks (markers indicate presence only)",
    JSON.stringify([...chunks.values()].sort((a, b) => b.gzip - a.gzip).slice(0, 14)));
  return { sizes, largest };
}

const builds = Object.fromEntries(sides.map(side => [side, inspectBuild(side)]));
const compared = new Set(["/", "/login", "/calendar", "/dashboard", "/clients/[id]",
  "/clients/[id]/sessions/[sessionId]", ...sides.flatMap(side => builds[side].largest.map(([route]) => route))]);
const table = [...compared].map(route => {
  const [before, after] = sides.map(side => builds[side].sizes[route]);
  return { route, before, after, delta: after - before };
});
console.log("ROUTES_GZIP_BYTES", JSON.stringify(table));

const browser = await chromium.launch({ channel: "chrome" });
console.log("Chrome", browser.version(), "390x844 DPR 2, 4x CPU, 75 ms latency, 4 Mbps down, 1 Mbps up");

async function visit(side, path, checkHover = false) {
  const origin = origins[side];
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true,
    hasTouch: !checkHover, serviceWorkers: "block",
  });
  const errors = [];
  const scripts = new Map();
  try {
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || /^\/(monitoring|ingest)(\/|$)/.test(url.pathname)) {
        return route.abort();
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    page.on("response", res => {
      const url = new URL(res.url());
      if (res.status() >= 400 && ["document", "script", "stylesheet", "font", "image"].includes(res.request().resourceType())) {
        errors.push([res.status(), url.pathname]);
      }
      if (url.pathname.startsWith("/_next/static/") && url.pathname.endsWith(".js")) {
        scripts.set(url.pathname, res);
      }
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false, latency: 75, downloadThroughput: 500000, uploadThroughput: 125000,
    });
    await page.addInitScript(() => {
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          window.lastPaint = { ms: entry.startTime, tag: entry.element?.tagName };
        }
      }).observe({ type: "largest-contentful-paint", buffered: true });
    });
    const response = await page.goto(origin + path, { waitUntil: "load" });
    assert.equal(response.status(), 200);
    assert.equal(page.url(), origin + path);
    await page.getByRole("heading", { name: routes[path], exact: true }).first().waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.waitForFunction(() => window.lastPaint?.ms > 0);
    await page.waitForTimeout(2000);
    const lcp = await page.evaluate(() => window.lastPaint);
    const initial = new Map(scripts);
    const js = await Promise.all([...initial.values()].map(res => res.body()));
    assert(js.length > 0);
    const hasSDK = js.some(body => body.includes(markers.Supabase));
    const result = { ...lcp, gzip: sum(js.map(bytes => gzipSync(bytes).length)), hasSDK };
    if (checkHover) {
      const google = page.getByRole("button", { name: "Continue with Google" });
      await page.getByRole("checkbox", { name: "I am using my invited email address" }).check();
      await google.hover();
      await page.waitForTimeout(2500);
      const added = [...scripts].filter(([key]) => !initial.has(key));
      const bodies = await Promise.all(added.map(([, res]) => res.body()));
      console.log("HOVER", JSON.stringify({ initial: result, files: added.map(([key]) => key),
        gzip: sum(bodies.map(body => gzipSync(body).length)) }));
      assert(!hasSDK && bodies.some(body => body.includes(markers.Supabase)), "Expected Supabase only on intent");
      assert.equal(page.url(), origin + path);
    }
    assert.deepEqual(errors, []);
    return result;
  } finally {
    await context.close();
  }
}

try {
  for (const path of Object.keys(routes)) {
    const measurements = { before: [], after: [] };
    for (const side of sides) await visit(side, path);
    for (let i = 0; i < 5; i++) {
      for (const side of i % 2 ? [...sides].reverse() : sides) {
        const sample = await visit(side, path);
        measurements[side].push(sample);
        console.log("SAMPLE", path, side, i, JSON.stringify(sample));
      }
    }
    for (const side of sides) {
      const runs = measurements[side];
      const ms = runs.map(run => run.ms).sort((a, b) => a - b);
      const gzip = runs.map(run => run.gzip).sort((a, b) => a - b);
      console.log("RESULT", path, side, JSON.stringify({ medianLcpMs: ms[2], ms, medianGzipBytes: gzip[2], gzip }));
    }
    if (path === "/login") {
      assert(measurements.before.every(run => run.hasSDK));
      await visit("after", path, true);
    }
  }
} finally {
  await browser.close();
}
