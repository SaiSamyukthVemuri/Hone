import Link from "next/link";
import { buttonClasses } from "@/components/ui/button";
import { Suspense, type ReactNode } from "react";
import { NavigationProgress } from "@/app/(app)/NavigationProgress";

export function VisitShell({
  studioName,
  signedInName,
  showPortalLink = true,
  children,
}: {
  studioName: string;
  signedInName: string | null;
  showPortalLink?: boolean;
  children: ReactNode;
}) {
  return (
    <main className="min-h-screen bg-surface-sunken text-fg">
      <Suspense fallback={null}>
        <NavigationProgress />
      </Suspense>
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-[1120px] items-center justify-between gap-4 px-5 py-4">
          <div className="flex items-center gap-3">
            <span aria-hidden="true" className="grid h-9 w-9 place-items-center rounded-md bg-accent font-serif text-lg text-on-accent">
              {studioName.trim().slice(0, 1).toUpperCase() || "H"}
            </span>
            <div>
              <p className="text-sm font-semibold">{studioName}</p>
              {signedInName && showPortalLink ? <p className="text-xs text-fg-muted">Signed in · {signedInName}</p> : null}
            </div>
          </div>
          {showPortalLink ? (
            <Link href="/portal" className={buttonClasses({ className: "inline-flex items-center" })}>
              My portal
            </Link>
          ) : null}
        </div>
      </header>
      <div className="mx-auto flex max-w-[1120px] flex-col gap-6 px-5 py-10">{children}</div>
    </main>
  );
}

export function StepCard({ eyebrow, title, children }: { eyebrow?: string; title: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-4 rounded-xl border border-line bg-surface p-6">
      <div>
        {eyebrow ? <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-fg-muted">{eyebrow}</p> : null}
        <h2 className="mt-1 text-xl font-semibold tracking-tight">{title}</h2>
      </div>
      {children}
    </section>
  );
}
