import type { ReactNode } from "react";
import { cx } from "@/components/ui/control-base";

export type TagTone = "neutral" | "success" | "warning";

const TAG_TONE: Record<TagTone, string> = {
  neutral: "bg-status-neutral-surface text-status-neutral-fg",
  success: "bg-success-surface text-success-fg",
  warning: "bg-warning-surface text-warning-fg",
};

export function TabContent({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <div data-testid={testId} className="grid min-w-0 gap-5">
      {children}
    </div>
  );
}

export function TabTop({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div data-testid="profile-tab-top" className="flex flex-wrap items-start justify-between gap-[18px] md:flex-nowrap">
      <div className="min-w-0">
        <h2 className="text-[21px] font-semibold leading-tight tracking-[-0.5px] text-fg">{title}</h2>
        <p className="mt-[5px] max-w-[350px] text-[13px] text-fg-muted md:max-w-none">{description}</p>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function SplitWide({ main, aside, asideLabel }: { main: ReactNode; aside: ReactNode; asideLabel: string }) {
  return (
    <div
      data-testid="profile-tab-split"
      className="grid items-start gap-[14px] md:grid-cols-[minmax(0,1fr)_280px] min-[1001px]:grid-cols-[minmax(0,1.7fr)_minmax(270px,1fr)] min-[1001px]:gap-5"
    >
      <div className="grid min-w-0 gap-4">{main}</div>
      <aside aria-label={asideLabel} className="grid min-w-0 gap-4">
        {aside}
      </aside>
    </div>
  );
}

export function Tag({ tone = "neutral", children, className }: { tone?: TagTone; children: ReactNode; className?: string }) {
  return (
    <span
      className={cx(
        "inline-flex items-center whitespace-nowrap rounded-full px-2 py-[3px] text-[11px] font-medium leading-normal",
        TAG_TONE[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function EmptyState({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="grid justify-items-center gap-2 px-5 py-[54px] text-center text-fg-muted">
      {icon}
      <h3 className="text-sm font-semibold text-fg">{title}</h3>
      {children && <p className="text-xs">{children}</p>}
    </div>
  );
}

export function Notice({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start gap-[9px] rounded-[7px] border border-line bg-surface-sunken px-[14px] py-3 text-[13px] text-fg">
      {icon}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function ListRow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cx("flex items-center justify-between gap-[14px] border-b border-line py-[14px] first:pt-0 last:border-b-0 last:pb-0", className)}>
      {children}
    </div>
  );
}

const ICON = "size-[17px] shrink-0 fill-none stroke-current [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:1.65]";

export function TabIcon({ name, className }: { name: "mail" | "image" | "file" | "credit"; className?: string }) {
  const paths: Record<typeof name, ReactNode> = {
    mail: (
      <>
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="m3 7 9 6 9-6" />
      </>
    ),
    image: (
      <>
        <rect x="3" y="3" width="18" height="18" rx="2" />
        <circle cx="9" cy="9" r="2" />
        <path d="m21 15-5-5L5 21" />
      </>
    ),
    file: (
      <>
        <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
        <path d="M14 3v6h6M8 13h8M8 17h5" />
      </>
    ),
    credit: (
      <>
        <rect x="2" y="5" width="20" height="14" rx="2" />
        <path d="M2 10h20M6 15h4" />
      </>
    ),
  };
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={cx(ICON, className)}>
      {paths[name]}
    </svg>
  );
}
