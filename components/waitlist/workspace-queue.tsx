"use client";

import { useEffect, useState, type ReactNode } from "react";
import { PendingGetForm, PendingSubmit } from "@/components/pending-get-form";
import { buttonClasses } from "@/components/ui/button";
import { ACK_PRESS, NAV_ROW_FOCUS, UI_TRANSITION, cx } from "@/components/ui/control-base";
import { fieldControlClass } from "@/components/ui/field";
import { WaitlistNavLink } from "@/components/waitlist/waitlist-nav-link";
import { useInviteOutcomePending } from "@/components/waitlist/invite-pending-context";
import { WAITLIST_PATH, WAITLIST_SEARCH_PATH } from "@/lib/waitlist/paths";
import { FOLLOW_UP_ANCHOR, FOLLOW_UP_ANCHOR_PREFIX } from "@/lib/waitlist/follow-up-anchor";
import { workspaceView, type WorkspaceView } from "@/lib/waitlist/workspace-view";
import styles from "./workspace-queue.module.css";

const tabs = [
  { id: "waiting", label: "Waiting", href: WAITLIST_PATH },
  { id: "invited", label: "Invited", href: WAITLIST_PATH + "?section=invited" },
  { id: "responses", label: "Responses", href: WAITLIST_PATH + "?tab=responses" },
  { id: "history", label: "History", href: WAITLIST_PATH + "?tab=history" },
] as const;

export function WorkspaceQueue({ initialView, waiting, invited, responses, responseLabel, searchMin, searchMax, children }: {
  initialView: WorkspaceView;
  waiting: number;
  invited: number;
  responses: string | null;
  responseLabel: string;
  searchMin: number;
  searchMax: number;
  children?: ReactNode;
}) {
  const counts = { waiting, invited, responses, history: null };
  const pending = useInviteOutcomePending();
  const [view, setView] = useState(initialView);

  useEffect(() => {
    let frame = 0;
    function revealAnchor() {
      cancelAnimationFrame(frame);
      const id = window.location.hash.slice(1);
      const target = document.getElementById(id);
      const section = target?.closest<HTMLElement>("[data-workspace-section]")?.dataset.workspaceSection;
      const reply = id === FOLLOW_UP_ANCHOR || id.startsWith(FOLLOW_UP_ANCHOR_PREFIX);
      if (reply) setView("responses");
      else if (id.startsWith("entry-") && section) setView(workspaceView({ section }));
      else setView(initialView);
      if (target && (reply || id.startsWith("entry-"))) {
        const closed = target.closest("details");
        if (closed) closed.open = true;
        frame = requestAnimationFrame(() => target.scrollIntoView({ block: "start" }));
      }
    }
    revealAnchor();
    window.addEventListener("hashchange", revealAnchor);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("hashchange", revealAnchor);
    };
  }, [initialView]);

  return (
    <div className={styles.workspace + " flex min-w-0 flex-col gap-4"} data-view={view}>
      <nav aria-label="Waitlist views" className="grid grid-cols-2 gap-1 rounded-xl bg-surface-sunken p-1 sm:grid-cols-4">
        {tabs.map(({ id, label, href }) => {
          const count = counts[id];
          return (
            <WaitlistNavLink
              key={id}
              href={href}
              aria-current={view === id ? "page" : undefined}
              className={cx("flex min-h-11 items-center justify-center gap-2 rounded-lg px-2 text-sm font-medium", NAV_ROW_FOCUS, UI_TRANSITION,
                view === id ? "bg-surface text-fg shadow-[0_1px_3px_rgb(23_33_31/0.16)] forced-colors:underline" : "text-fg-muted hover:text-fg active:bg-line")}
            >
              {label}
              {count !== null && (
                <span title={id === "responses" ? responseLabel : undefined} className={cx("rounded-full px-2 text-xs leading-5 tabular-nums", id === "responses" && count !== "0" ? "bg-warning-surface text-warning-fg" : "bg-status-neutral-surface text-status-neutral-fg")}>
                  {count}{id === "responses" && <span className="sr-only"> {responseLabel}</span>}
                </span>
              )}
            </WaitlistNavLink>
          );
        })}
      </nav>
      <PendingGetForm native action={WAITLIST_SEARCH_PATH} role="search" aria-label="Search the waitlist by name" className="flex w-full max-w-lg gap-2">
        <label className="min-w-0 flex-1">
          <span className="sr-only">Search the waitlist by name</span>
          <input name="q" type="search" required minLength={searchMin} maxLength={searchMax} disabled={pending}
            placeholder="Search waitlist by name" className={fieldControlClass()} />
        </label>
        <PendingSubmit disabled={pending} pendingLabel="Searching…" className={buttonClasses({ className: ACK_PRESS })}>Search</PendingSubmit>
      </PendingGetForm>
      {children}
    </div>
  );
}
