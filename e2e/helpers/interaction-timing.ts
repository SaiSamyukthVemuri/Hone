import { test, type Page } from "@playwright/test";

// Only for same-document interactions. Keep Playwright's auto-wait outside the
// sample. The second frame is a paint proxy, never proof of a confirmed write.
// Keep the existing functional assertions independent of these diagnostics.
export async function timeFeedback(
  page: Page,
  action: string,
  signal: string,
  activate: () => Promise<void>,
  event: "click" | "keydown" = "click",
) {
  const probe = await page.evaluateHandle(({ signal, event }) => {
    const result = new Promise<number | string>((resolve) => {
      document.addEventListener(event, (input) => {
        const target = input.target instanceof Element ? input.target.closest("button") : null;
        const ready = () => {
          const node = signal.startsWith(":scope")
            ? target?.matches(signal.slice(6)) && target
            : document.querySelector(signal);
          return node && node.getClientRects().length && getComputedStyle(node).visibility === "visible";
        };
        if (ready()) return resolve("already-set");
        const start = input.timeStamp;
        const frame = () => {
          if (ready()) requestAnimationFrame(() => resolve(performance.now() - start));
          else if (performance.now() - start > 2000) resolve("signal-timeout");
          else requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }, { capture: true, once: true });
    });
    return { result };
  }, { signal, event });
  try {
    await activate();
    const ms = await probe.evaluate(({ result }) => Promise.race([
      result, new Promise<string>((resolve) => setTimeout(() => resolve("no-sample"), 2500)),
    ]));
    console.log("HON109", test.info().project.name, action, typeof ms === "number" ? ms.toFixed(1) : ms);
  } finally {
    await probe.dispose();
  }
}
