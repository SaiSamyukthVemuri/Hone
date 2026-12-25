import type { ReactNode } from "react";
import { AdminNav } from "./admin-nav";
import { FOCUS_RING, cx } from "@/components/ui/control-base";

const SQUARES = ["#2454de", "#0fa578", "#ffe45e", "#ff8a3d", "#bd9beb"];
const initials = (name: string) => name.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("");

export function AdminShell({ place, aside, name, email, newStudio, badge, foot, children }: {
  place: string | null; aside: ReactNode; name: string; email: string; newStudio: ReactNode; badge: ReactNode; foot: ReactNode; children: ReactNode;
}) {
  return (
    <div className="min-h-screen bg-canvas text-fg lg:grid lg:grid-cols-[13.9375rem_minmax(0,1fr)]">
      <div className="absolute left-3 top-3 z-50">
        <a href="#admin-main" className={cx("sr-only rounded-md bg-surface text-sm font-bold focus-visible:not-sr-only focus-visible:block focus-visible:px-4 focus-visible:py-3", FOCUS_RING)}>Skip to the page</a>
      </div>
      <header className="border-b border-line bg-surface lg:border-b-0 lg:border-r">
        <div className="flex flex-wrap items-center gap-x-4 px-4 py-2 lg:sticky lg:top-0 lg:h-screen lg:flex-col lg:flex-nowrap lg:items-stretch lg:overflow-y-auto lg:px-[1.125rem] lg:pb-5 lg:pt-[1.375rem]">
          <p className="flex items-center gap-4 text-2xl font-bold leading-[2.5rem] tracking-tight lg:px-[0.4375rem] lg:text-[1.875rem]">
            Hone
            <span className="rounded bg-accent px-[0.6875rem] text-xs font-bold leading-[1.5625rem] tracking-normal text-on-accent">Admin</span>
          </p>
          <AdminNav
            newStudio={newStudio}
            badge={badge}
            foot={
              <details className="group mt-6 border-t border-line pt-6 lg:mt-auto">
                <summary className={cx("flex min-h-[44px] cursor-pointer list-none items-center gap-3 rounded-md px-1 [&::-webkit-details-marker]:hidden", FOCUS_RING)} title={email}>
                  <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent text-[0.8125rem] font-bold text-on-accent">{initials(name)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[0.9375rem] font-bold leading-5">{name}</span>
                    <span className="block text-xs text-fg-muted">Platform admin</span>
                  </span>
                </summary>
                <p className="truncate px-3 pt-3 text-xs text-fg-muted" title={email}>{email}</p>
                {foot}
              </details>
            }
          />
        </div>
      </header>
      <div className="min-w-0 px-4 pb-10 md:px-8 lg:px-[2.5625rem]">
        <section aria-label="This site" className="admin-mono mx-auto flex max-w-[76rem] flex-wrap items-center gap-x-7 gap-y-1 border-b-2 border-fg/70 pb-2 pt-4 text-xs uppercase leading-5 text-fg-muted lg:pt-[1.4375rem]">
          <span aria-hidden="true" className="-mr-3.5 flex">{SQUARES.map((color) => <span key={color} className="size-[0.8125rem]" style={{ backgroundColor: color }} />)}</span>
          <span>Hone admin</span>
          {place ? <><span aria-hidden="true">/</span><span className="font-bold text-fg">{place}</span></> : null}
          {aside ? <div className="ml-auto">{aside}</div> : null}
        </section>
        <main id="admin-main" className="mx-auto w-full min-w-0 max-w-[76rem] pt-4">
          {children}
        </main>
      </div>
    </div>
  );
}
