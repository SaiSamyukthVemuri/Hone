// HON-124 item 6: what happens when a visitor leaves the marketing surface by a client-side navigation (no page load).
//
// MarketingAnalytics (mounted only on the marketing pages) unmounts on that move and calls this. Read from the installed
// sources (@vercel/analytics 2.0.1, @vercel/speed-insights, posthog-js 1.404.1):
//   * Vercel Web Analytics is injected with route tracking by the React component, so once the component unmounts no further page
//     view is sent; its <script> would stay in the document, so it is removed here, and window.va is replaced by a no-op so a late
//     track() call goes nowhere.
//   * Speed Insights keeps its own listeners after the component unmounts and reports web vitals when the page is hidden, so its
//     script tag is removed and every event it still sends passes marketingOnlyBeforeSend, which drops it off the marketing surface.
//   * PostHog is opted out and its identifier is reset (lib/analytics/posthog-browser.ts).
import { isMarketingPath } from "@/lib/analytics/client-boundary";
import { redactVercelEvent } from "@/lib/analytics/vercel-url-redaction";
import { stopMarketingPostHog } from "@/lib/analytics/posthog-browser";

const VERCEL_SCRIPTS = 'script[src*="/_vercel/insights"], script[src*="/_vercel/speed-insights"]';

/** Remove the injected Vercel scripts and silence their queues. Browser only. */
export function removeVercelAnalytics(): void {
  if (typeof document === "undefined") return;
  document.head.querySelectorAll(VERCEL_SCRIPTS).forEach((el) => el.remove());
  const w = window as unknown as { va?: unknown; si?: unknown };
  if (typeof w.va === "function") w.va = () => undefined;
  if (typeof w.si === "function") w.si = () => undefined;
}

/** The page is no longer a marketing page (checked at the moment of the call, after the navigation has landed): stop everything. */
export function teardownOffMarketing(): void {
  if (typeof window === "undefined") return;
  if (isMarketingPath(window.location.pathname)) return;
  removeVercelAnalytics();
  void stopMarketingPostHog();
}

/** Run when the marketing surface unmounts. A marketing-to-marketing move mounts the next surface at once, so the check waits for the URL to settle. */
export function scheduleTeardownCheck(delayMs = 150): () => void {
  const id = window.setTimeout(teardownOffMarketing, delayMs);
  return () => window.clearTimeout(id);
}

/** beforeSend for both Vercel components: whatever an already-running script still sends from a non-marketing page is dropped, the rest is redacted. */
export function marketingOnlyVercelEvent<E extends { url: string }>(event: E): E | null {
  if (typeof window !== "undefined" && !isMarketingPath(window.location.pathname)) return null;
  return redactVercelEvent(event);
}
