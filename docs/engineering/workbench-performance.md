# Inspect React rendering and click latency

Run these commands at the repository root. Both checks are local and advisory. They leave source files, browser tests and shared workflows unchanged.

## Find avoidable React work

Install the optional workbench dependencies once, then pass individual TypeScript files or omit the paths to scan all TypeScript in `app`, `components` and `lib`.

```sh
npm ci --prefix scripts/eng/workbench --ignore-scripts --no-audit --no-fund
node scripts/eng/workbench.mjs doctor 'app/(app)/calendar/CalendarFindTime.tsx'
node scripts/eng/workbench.mjs doctor --json
```

[The rule list](../../scripts/eng/workbench/doctor.json) enables 12 React Doctor rules in Oxlint. They cover effect chains, derived state, unnecessary initialization, unstable component definitions, animation and scroll work. The runner limits each batch to one thread and uses the plugin directly, without the React Doctor CLI, telemetry, cloud scoring or automatic changes. Check the flagged component in a trace before attributing a slowdown to it.

## Inspect a Chrome recording

In Chrome DevTools, open **Performance**, start recording, use the control, wait for its next paint and stop. Save the profile as JSON or gzipped JSON. Use an isolated local test profile and synthetic data. Traces may include URLs, typed content, screenshots and source code. Keep them out of Git, PRs and shared logs. The reader accepts up to 128 MiB uncompressed.

```sh
node scripts/eng/workbench.mjs trace "$TRACE" --json
node scripts/eng/workbench.mjs trace "$TRACE" "$CONFIRMATIONS" --json
```

Use the optional second file for one raw Hone `perf_route_timing` JSON object per line from a matching local run with HON-109 confirmation instrumentation. Each summary must include `span_count`, `dropped_spans` equal to zero and its `spans`. Only known success confirmations contribute to server p95 and misses. The report counts thrown and unconfirmed operations separately. Server spans and browser interactions are independent samples. Absence of confirmations yields `server: null` when no server file was supplied.

The trace reader uses Chrome's `EventTiming` records in milliseconds. It groups related events in each renderer and frame by interaction ID and counts the longest duration once. It reports nearest-rank p95, the number of interactions taking at least 100 ms, and up to ten slow interactions. Use `atMs` relative to the page time origin to locate each one. The phase breakdown covers the wait before dispatch, the elapsed interval across handlers sharing the slow paint and the remaining time to presentation. A high processing interval is a reason to inspect the main thread flame chart. A high presentation interval warrants checking layout, paint and other tasks.

One trace describes only recorded inputs. Keep HON-109's Playwright feedback checks for named controls and device coverage. This report neither asserts that the expected control changed nor that a save succeeded.

## Reproduce a slow click offline

Use Hone’s local Playwright installation with an installed Chromium. Set `CHROME_BIN` when Chromium is outside Playwright’s usual install location. This fixture uses an inline page, blocks requests and deliberately spends 130 ms in the click handler.

```sh
export TRACE="$(mktemp -d)/trace.json"
node --input-type=module <<'JS'
import { chromium } from "playwright";
import { writeFileSync } from "node:fs";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || undefined,
  args: ["--disable-background-networking", "--disable-dev-shm-usage"],
});
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  await page.route("**/*", route => route.abort());
  await page.setContent(`<button onclick="const t=performance.now()+130;
    while(performance.now()<t){} this.textContent='Done'">Run</button><input>`);
  const cdp = await page.context().newCDPSession(page);
  const traceEvents = [];
  cdp.on("Tracing.dataCollected", ({ value }) => traceEvents.push(...value));
  await cdp.send("Tracing.start", { categories: "devtools.timeline", transferMode: "ReportEvents" });
  await page.locator("button").click();
  await page.waitForTimeout(300);
  await page.locator("input").click();
  await page.keyboard.type("a");
  await page.waitForTimeout(400);
  const done = new Promise(resolve => cdp.once("Tracing.tracingComplete", resolve));
  await cdp.send("Tracing.end");
  await done;
  writeFileSync(process.env.TRACE, JSON.stringify({ traceEvents }), { mode: 0o600, flag: "wx" });
} finally {
  await browser.close();
}
JS
node scripts/eng/workbench.mjs trace "$TRACE" --json
```

The click should exceed the 100 ms budget and show at least 130 ms in processing. Other durations vary by machine. On Chromium 147, a local run recorded three interactions. The slow click measured 143.804 ms, including 2.379 ms of input delay, 131.819 ms of processing and 9.606 ms to presentation. This synthetic result checks the diagnostic itself.
