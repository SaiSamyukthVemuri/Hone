"use client";

import { Button } from "@/components/ui/button";
import type { ForecastSnapshot } from "@/lib/business-analytics/review/forecast";

export function SaveForecast({ forecast }: { forecast: ForecastSnapshot }) {
  function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(forecast)], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "Hone-forecast-" + forecast.issuedOn + ".json";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <div className="space-y-2">
    <Button onClick={download}>Save forecast</Button>
    <p className="text-sm text-fg-muted">Keep this file private. Compare it later in Sources → Monthly review. It includes studio and service IDs, prices and forecast ranges.</p>
  </div>;
}
