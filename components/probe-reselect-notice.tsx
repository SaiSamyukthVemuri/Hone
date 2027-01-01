"use client";

import { CHIP_BASE, CHIP_OFF } from "@/lib/sessions/charting-input-styles";
import { probeReselectMessage, type ProbeReselect } from "@/lib/record-keeping/probe-reselect";
import type { ProbeLotOption } from "@/lib/record-keeping/probe-lot-inventory";

export function ProbeReselectNotice({
  result,
  onChooseLot,
}: {
  result: ProbeReselect;
  onChooseLot: (option: ProbeLotOption) => void;
}) {
  const alternatives =
    result.kind === "ineligible" || result.kind === "choose" ? result.alternatives : [];
  return (
    <div
      role="status"
      data-testid="probe-reselect-notice"
      data-kind={result.kind}
      className="flex flex-col gap-2 text-xs text-neutral-700 dark:text-neutral-300"
    >
      <span>{probeReselectMessage(result)}</span>
      {alternatives.length > 0 && (
        <span className="flex flex-wrap gap-1.5">
          {alternatives.map((o) => (
            <button
              key={o.id}
              type="button"
              data-testid={`probe-reselect-lot-${o.id}`}
              onClick={() => onChooseLot(o)}
              className={`${CHIP_BASE} ${CHIP_OFF}`}
            >
              Lot {o.lotNumber}
              {o.expiryDate ? ` · expires ${o.expiryDate}` : ""}
            </button>
          ))}
        </span>
      )}
    </div>
  );
}
