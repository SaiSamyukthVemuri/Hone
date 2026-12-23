import Link from "next/link";
import { OWNER_INPUT_REQUEST } from "@/lib/machines/owner-input-copy";

export function MachineHelp({ canManageMachines }: { canManageMachines: boolean }) {
  return (
    <details className="text-sm" data-testid="machine-help">
      <summary className="inline-flex min-h-8 cursor-pointer list-none items-center underline underline-offset-2 pointer-coarse:min-h-11">Machine not listed?</summary>
      <div className="flex flex-col items-start gap-1 text-fg-muted">
        <p>No machine that can be chosen here is registered for this studio.</p>
        {canManageMachines ? (
          <>
            <p>{OWNER_INPUT_REQUEST}</p>
            <Link href="/settings/machines" className="inline-flex min-h-8 items-center underline underline-offset-2 pointer-coarse:min-h-11">Open machine settings</Link>
          </>
        ) : (
          <p>The studio owner can add it in Settings.</p>
        )}
      </div>
    </details>
  );
}
