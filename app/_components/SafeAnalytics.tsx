"use client";

import { useEffect } from "react";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { isMarketingPath } from "@/lib/analytics/client-boundary";
import { startPostHog } from "@/lib/analytics/posthog-browser";
import { redactVercelEvent } from "@/lib/analytics/vercel-url-redaction";
import { browserMayRun } from "@/lib/tracking-consent/browser-choice";
import { useBrowserConsent } from "@/lib/tracking-consent/use-browser-consent";

// Constraint: a loaded script outlives its page, so a page outside the public website sends nothing.
function afterYes<E extends { url: string }>(event: E): E | null {
  return browserMayRun("analytics") && isMarketingPath(window.location.pathname) ? redactVercelEvent(event) : null;
}

export function SafeAnalytics() {
  const allowed = useBrowserConsent() === "analytics";
  useEffect(() => {
    if (allowed) void startPostHog();
  }, [allowed]);
  if (!allowed) return null;
  return (
    <>
      <Analytics beforeSend={afterYes} />
      <SpeedInsights beforeSend={afterYes} />
    </>
  );
}
