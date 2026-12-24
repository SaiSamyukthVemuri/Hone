import { test as base, type Request } from "@playwright/test";

export type ActionCall = { action: string; sentMs: number; answeredMs?: number; status?: number; finishedMs?: number; failed?: string };

export function stallLines(calls: readonly ActionCall[], endMs: number, screen: string): string[] {
  const state = (c: ActionCall) => {
    if (c.failed) return `FAILED (${c.failed}) at ${c.finishedMs}ms`;
    if (c.finishedMs !== undefined) return `${c.status} finished at ${c.finishedMs}ms`;
    if (c.answeredMs !== undefined) return `STILL OPEN, ${c.status} started at ${c.answeredMs}ms and never finished`;
    return `STILL OPEN, no answer after ${endMs - c.sentMs}ms`;
  };
  const open = calls.filter((c) => c.finishedMs === undefined).length;
  return [
    `[stall-report] ${calls.length} server action call(s), ${open} still open when the test stopped at ${endMs}ms`,
    ...calls.slice(-15).map((c) => `[stall-report] ${c.action.slice(-8)} sent ${c.sentMs}ms: ${state(c)}`),
    `[stall-report] on screen: ${screen.replace(/\s+/g, " ").trim().slice(0, 600) || "no checkout open"}`,
  ];
}

// Constraint: Next runs server actions one at a time, so an open call explains a later one that was never sent.
export const test = base.extend<{ stallReport: void }>({
  stallReport: [async ({ page }, use, testInfo) => {
    const started = Date.now();
    const now = () => Date.now() - started;
    const calls = new Map<Request, ActionCall>();
    page.on("request", (r) => {
      const action = r.headers()["next-action"];
      if (action) calls.set(r, { action, sentMs: now() });
    });
    page.on("response", (r) => {
      const call = calls.get(r.request());
      if (call) Object.assign(call, { answeredMs: now(), status: r.status() });
    });
    page.on("requestfinished", (r) => {
      const call = calls.get(r);
      if (call) call.finishedMs = now();
    });
    page.on("requestfailed", (r) => {
      const call = calls.get(r);
      if (call) Object.assign(call, { finishedMs: now(), failed: r.failure()?.errorText ?? "unknown" });
    });
    await use();
    if (testInfo.status === testInfo.expectedStatus) return;
    const endMs = now();
    const screen = await page.locator('[role="dialog"], [role="alertdialog"]').last().innerText({ timeout: 2_000 }).catch(() => "");
    for (const line of stallLines([...calls.values()], endMs, screen)) console.log(line);
  }, { auto: true }],
});
