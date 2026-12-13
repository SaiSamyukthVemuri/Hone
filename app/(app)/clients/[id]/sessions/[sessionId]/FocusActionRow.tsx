"use client";

import type { ReactNode } from "react";
import { useChartingView } from "@/components/charting-view-context";
import { useChartRailSend } from "./chart-rail";
import styles from "./workspace.module.css";

export function FocusActionRow({ copy, previous, notice = null, reuseBlockId, canAdd }: {
  copy: ReactNode;
  previous: ReactNode;
  notice?: ReactNode;
  reuseBlockId: string | null;
  canAdd: boolean;
}) {
  const view = useChartingView();
  const send = useChartRailSend();
  if (view !== "new") return <>{previous}{notice}{copy}</>;
  return (
    <div className={styles.actionRow} data-testid="focus-action-row">
      {copy ? <div className={styles.copyCell}>{copy}</div> : null}
      {canAdd && send ? (
        <>
          <button type="button" className={styles.rowButton} onClick={() => send("new")}>
            + New settings block
          </button>
          <button
            type="button"
            className={styles.rowButton}
            disabled={!reuseBlockId}
            onClick={() => reuseBlockId && send("reuse", reuseBlockId)}
          >
            Reuse for another area
          </button>
        </>
      ) : null}
      {previous ? (
        <details className={styles.previousSettings}>
          <summary>
            View previous settings
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
          </summary>
          <div className={styles.previousBody}>{previous}</div>
        </details>
      ) : null}
    </div>
  );
}
