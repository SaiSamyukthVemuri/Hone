import { TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import type { ReactNode } from "react";

export const PROFILE_PANEL = "min-w-0 rounded-lg border border-line bg-surface p-4 md:px-5 md:py-[18px]";
export const PROFILE_SIDE_PANEL = "min-w-0 rounded-lg border border-line bg-surface p-4";
export const PROFILE_TEXT_ACTION = cx(
  "inline-flex min-h-[44px] min-w-[44px] items-center justify-end gap-1 text-xs font-medium text-fg-muted underline underline-offset-2",
  TEXT_LINK_FEEDBACK,
);
export const PROFILE_KV_ROW = "flex items-start justify-between gap-3 text-xs";

export function ProfilePanel({
  title,
  description,
  action,
  side = false,
  testId,
  as: Tag = "section",
  className,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  side?: boolean;
  testId?: string;
  as?: "section" | "div";
  className?: string;
  children?: ReactNode;
}) {
  return (
    <Tag data-testid={testId} className={cx(side ? PROFILE_SIDE_PANEL : PROFILE_PANEL, "flex flex-col", className)}>
      <ProfilePanelHeading title={title} description={description} action={action} side={side} />
      {children}
    </Tag>
  );
}

export function ProfilePanelHeading({
  title,
  description,
  action,
  side = false,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  side?: boolean;
}) {
  return (
    <div className={cx("flex flex-wrap items-start justify-between gap-2", side ? "mb-3" : "mb-4")}>
      <div className="min-w-0">
        <h2 className={cx("font-semibold tracking-tight text-fg", side ? "text-[15px]" : "text-lg")}>{title}</h2>
        {description && <p className="mt-0.5 text-xs leading-snug text-fg-muted">{description}</p>}
      </div>
      {action && <div className="-mt-2.5 -mr-1 shrink-0">{action}</div>}
    </div>
  );
}

export function ProfileKeyValue({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className={PROFILE_KV_ROW}>
      <dt className="text-fg-muted">{label}</dt>
      <dd className="max-w-[65%] text-right font-medium [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}
