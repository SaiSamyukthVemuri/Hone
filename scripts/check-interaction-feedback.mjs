import { createInterface } from "node:readline";
import { stripVTControlCharacters } from "node:util";

const budgetMs = 100;
const probes = new Map();
function expectProbes(project, actions) {
  for (const action of actions) {
    probes.set(`${project} ${action}`, { project, action, samples: [], unverified: 0, breakdownCount: 0, maxDispatch: null, maxLayout: null });
  }
}
expectProbes("chromium", [
  "analytics.show", "analytics.tab", "calendar.drawer.desktop", "calendar.drawer.narrow",
  "calendar.slot", "chart.view", "dashboard.details", "navigation.keyboard.pending",
  "navigation.reduced-motion.pending", "portal.slot.desktop", "portal.slot.ipad-810",
  "portal.slot.mobile-390", "profile.pending", "search.mobile.pending", "settings.pending", "setup.timezone",
]);
for (const project of ["mobile-iphone", "mobile-control"]) {
  expectProbes(project, ["calendar.checkout-dialog", "calendar.reopen-dialog"]);
}

let unknown = 0;
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const marker = stripVTControlCharacters(line).match(/(?:^|\s)HON109\s+(.+)$/);
  if (!marker) continue;
  const [project, action, raw, ...parts] = marker[1].trim().split(/\s+/);
  const probe = probes.get(`${project} ${action}`);
  if (!probe) {
    unknown++;
    continue;
  }
  const valid = (value) => /^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value));
  const ms = Number(raw);
  if (!valid(raw)) {
    probe.unverified++;
    continue;
  }
  if (parts.length) {
    const [dispatchKey, start, layoutKey, visible] = parts;
    if (parts.length !== 4 || dispatchKey !== "dispatch" || layoutKey !== "layout" ||
        !valid(start) || !valid(visible) || Number(start) > Number(visible) || Number(visible) > ms) {
      probe.unverified++;
      continue;
    }
    probe.breakdownCount++;
    probe.maxDispatch = Math.max(probe.maxDispatch ?? 0, Number(start));
    probe.maxLayout = Math.max(probe.maxLayout ?? 0, Number(visible));
  }
  probe.samples.push(ms);
}

const results = Array.from(probes.values(), ({ project, action, samples, unverified, breakdownCount, maxDispatch, maxLayout }) => {
  samples.sort((a, b) => a - b);
  const count = samples.length;
  const percentile = (p) => samples[Math.ceil(count * p) - 1] ?? null;
  const misses = samples.filter((ms) => ms >= budgetMs).length;
  return { project, action, count, p50: percentile(0.5), p95: percentile(0.95), max: samples.at(-1) ?? null, misses, unverified, breakdownCount, maxDispatch, maxLayout };
});
const passed = unknown === 0 && results.every(({ count, misses, unverified }) => count > 0 && !misses && !unverified);
console.log(JSON.stringify({ budgetMs, passed, unknown, results }, null, 2));
if (!passed) process.exitCode = 1;
