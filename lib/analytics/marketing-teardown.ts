// HON-124 item 6: what happens when a visitor leaves the marketing surface by a client-side navigation (no page load).
//
// MarketingAnalytics (mounted only on the marketing pages) unmounts on that move and calls this. Read from the installed
// sources (@vercel/analytics 2.0.1, @vercel/speed-insights, posthog-js 1.404.1):
//   * Vercel Web Analytics is injected with route tracking by the React component, so once the component unmounts no further page
//     view is sent; its <script> would stay in the document, so it is removed here, and window.va is deleted (not stubbed: its queue initialiser returns early when window.va exists, which would break a later re-injection).
//   * Speed Insights keeps its own listeners after the component unmounts and reports web vitals when the page is hidden, so its
//     script tag is removed and every event it still sends passes marketingOnlyBeforeSend, which drops it off the marketing surface.
//   * PostHog is opted out and its identifier is reset (lib/analytics/posthog-browser.ts).
import { isMarketingPath } from "@/lib/analytics/client-boundary";
import { redactVercelEvent } from "@/lib/analytics/vercel-url-redaction";
import { stopMarketingPostHog } from "@/lib/analytics/posthog-browser";

const VERCEL_SCRIPTS = 'script[src*="/_vercel/insights"], script[src*="/_vercel/speed-insights"]';

/**
 * Remove the injected Vercel scripts and DELETE their queues. They are deleted, not replaced by no-ops: @vercel/analytics and
 * @vercel/speed-insights initialise their queue with `if (window.va) return;` / `if (window.si) return;`, so a leftover no-op would make a
 * later re-injection (the visitor returns to a marketing page in the same session) skip the queue set-up and leave marketing analytics dead.
 * With the globals gone, a late call from the old script is a harmless optional-chained miss, and re-injection starts clean.
 * Sends from a script that is still running are stopped by marketingOnlyVercelEvent, not by this.
 */
export function removeVercelAnalytics(): void {
  if (typeof document === "undefined") return;
  document.head.querySelectorAll(VERCEL_SCRIPTS).forEach((el) => el.remove());
  const w = window as unknown as Record<string, unknown>;
  for (const key of ["va", "vaq", "vam", "si", "siq"]) delete w[key];
}

/** The page is no longer a marketing page (checked at the moment of the call, after the navigation has landed): stop everything. */
export function teardownOffMarketing(): void {
  if (typeof window === "undefined") return;
  if (isMarketingPath(window.location.pathname)) return;
  removeVercelAnalytics();
  void stopMarketingPostHog();
}

/** Run when the marketing surface unmounts. A marketing-to-marketing move mounts the next surface at once, so the check waits for the URL to settle. */
export function scheduleTeardownCheck(delaysMs: readonly number[] = [150, 750, 2000]): () => void {
  // A slow route transition can still show the old URL at 150 ms, so the check repeats; it is idempotent and a no-op on a marketing path.
  const ids = delaysMs.map((d) => window.setTimeout(teardownOffMarketing, d));
  return () => ids.forEach((id) => window.clearTimeout(id));
}

/** beforeSend for both Vercel components: whatever an already-running script still sends from a non-marketing page is dropped, the rest is redacted. */
export function marketingOnlyVercelEvent<E extends { url: string }>(event: E): E | null {
  if (typeof window !== "undefined" && !isMarketingPath(window.location.pathname)) return null;
  return redactVercelEvent(event);
}
