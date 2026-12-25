import Link from "next/link";

export function MachineHelp({ canManageMachines }: { canManageMachines: boolean }) {
  return (
    <details className="text-sm" data-testid="machine-help">
      <summary className="inline-flex min-h-8 cursor-pointer list-none items-center underline underline-offset-2 pointer-coarse:min-h-11">Machine not listed?</summary>
      <div className="flex flex-col items-start gap-1 text-fg-muted">
        {canManageMachines ? (
          <>
            <p>Turn on a machine in Settings, Machines.</p>
            <Link href="/settings/machines" className="inline-flex min-h-8 items-center underline underline-offset-2 pointer-coarse:min-h-11">Open machine settings</Link>
          </>
        ) : (
          <p>Ask the studio owner to turn on a machine in Settings, Machines.</p>
        )}
      </div>
    </details>
  );
}
