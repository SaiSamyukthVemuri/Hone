"use client";

import { createContext, useContext, useState, useTransition, type ReactNode } from "react";
import { buttonClasses } from "@/components/ui/button";
import { COVER_LINK, cx } from "@/components/ui/control-base";
import { chooseAttentionAction } from "./choice-actions";
import { PANEL_HEIGHT } from "./panel-height";

const BODY_ID = "needs-attention-body";

const AttentionContext = createContext({ collapsed: false, toggle: () => {} });

export function DashboardPanels({ attentionCollapsed, underBirthdays, children }: { attentionCollapsed: boolean; underBirthdays: boolean; children: ReactNode }) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [, startTransition] = useTransition();
  const collapsed = chosen ?? attentionCollapsed;
  const toggle = () => {
    const next = !collapsed;
    setChosen(next);
    startTransition(() => chooseAttentionAction(next).catch(() => undefined));
  };
  return (
    <AttentionContext value={{ collapsed, toggle }}>
      <div
        data-testid="dashboard-panels"
        onClick={(event) => {
          if ((event.target as Element).closest('a[href="#needs-attention"]')) setChosen(false);
        }}
        className={cx(
          "grid grid-cols-1 gap-5",
          collapsed ? "lg:grid-cols-[minmax(0,1fr)_3.5rem]" : "lg:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)]",
          underBirthdays && "[--above-panels:16rem]",
        )}
      >
        {children}
      </div>
    </AttentionContext>
  );
}

export function AttentionPanel({ count, children }: { count: ReactNode; children: ReactNode }) {
  const { collapsed, toggle } = useContext(AttentionContext);
  return (
    <section
      id="needs-attention"
      aria-labelledby="needs-attention-heading"
      data-collapsed={collapsed ? "true" : undefined}
      className={cx(
        "relative flex min-w-0 scroll-mt-20 flex-col rounded-xl border border-neutral-200 dark:border-neutral-800",
        PANEL_HEIGHT,
        collapsed && "hover:bg-surface-sunken",
      )}
    >
      <div
        className={cx(
          "flex min-h-[44px] flex-none items-center gap-x-3 px-4",
          collapsed ? "py-1 lg:flex-col lg:gap-y-3 lg:px-0 lg:py-2" : "pt-3 panel:border-b panel:border-line panel:py-1",
        )}
      >
        <h2 id="needs-attention-heading" className={cx("text-lg font-semibold tracking-tight", collapsed && "lg:order-2 lg:text-base lg:[writing-mode:vertical-rl]")}>
          Needs attention
        </h2>
        {collapsed && <span className="lg:order-3">{count}</span>}
        <button
          type="button"
          data-testid="needs-attention-collapse"
          aria-label={collapsed ? "Show Needs attention" : "Hide Needs attention"}
          aria-expanded={!collapsed}
          aria-controls={BODY_ID}
          onClick={toggle}
          className={cx(buttonClasses({ variant: "quiet", className: collapsed ? "ml-auto -mr-3 gap-1.5 lg:order-1 lg:mx-0 lg:px-3" : "ml-auto -mr-3 gap-1.5" }), collapsed && cx("static! active:[scale:none]!", COVER_LINK))}
        >
          <span className={cx(collapsed && "lg:hidden")}>{collapsed ? "Show" : "Hide"}</span>
          <svg aria-hidden="true" viewBox="0 0 16 16" className={cx("size-4 fill-none stroke-current stroke-2", collapsed ? "lg:rotate-90" : "rotate-180 lg:-rotate-90")}>
            <path d="m4 6 4 4 4-4" />
          </svg>
        </button>
      </div>
      <div id={BODY_ID} className={collapsed ? "hidden" : "contents"}>{children}</div>
    </section>
  );
}
