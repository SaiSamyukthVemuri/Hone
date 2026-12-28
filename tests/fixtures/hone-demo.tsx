import { useState } from "react";
import { ChartingViewProvider } from "@/components/charting-view-context";
import { MultiAreaEditor } from "@/components/multi-area-editor";
import { LineChart } from "@/app/(app)/financials/analytics/charts";
import type { BlockArea } from "@/lib/sessions/block-areas";
import styles from "@/app/(app)/clients/[id]/sessions/[sessionId]/workspace.module.css";

export function AreaExample() {
  const [areas, setAreas] = useState<BlockArea[]>([]);
  return (
    <ChartingViewProvider value={{ view: "new", setView: () => {}, notice: null }}>
      <div data-charting-view="new">
        <div className={styles.page}>
          <div className={styles.editor}>
            <MultiAreaEditor idPrefix="demo" value={areas} onChange={setAreas} />
          </div>
        </div>
      </div>
    </ChartingViewProvider>
  );
}

export function VisitsExample() {
  return (
    <LineChart
      idPrefix="visits"
      title="Completed visits by date"
      caption="Completed visits by month"
      valueHeading="Visits"
      currentName="2026"
      previousName="2025"
      points={["Jan", "Feb", "Mar", "Apr", "May"].map((label, i) => ({
        label, key: label, value: [45, 60, 53, 72, 85][i],
      }))}
      previous={[38, 42, 48, 51, 63]}
      formatValue={String}
      formatTick={String}
    />
  );
}
