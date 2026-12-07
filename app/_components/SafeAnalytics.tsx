"use client";

import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { redactVercelEvent } from "@/lib/analytics/vercel-url-redaction";

export function SafeAnalytics() {
  return (
    <>
      <Analytics beforeSend={redactVercelEvent} />
      <SpeedInsights beforeSend={redactVercelEvent} />
    </>
  );
}
