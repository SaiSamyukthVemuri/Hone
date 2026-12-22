import { DISCLOSURE_CHEVRON, DISCLOSURE_ROW_FEEDBACK, cx } from "@/components/ui/control-base";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import type { AccessLevel, RoleAccess } from "@/lib/team/role-access";

const AREA: Record<AccessLevel, { text: string; tone: StatusTone }> = {
  yes: { text: "Full access", tone: "success" },
  some: { text: "Some access", tone: "info" },
  no: { text: "No access", tone: "neutral" },
};

const ITEM: Record<AccessLevel, string> = { yes: "Yes", some: "Limited", no: "No" };

const ROLE_NAME = { owner: "an owner", practitioner: "a practitioner", receptionist: "a receptionist" } as const;

export function RoleAccessPreview({ access }: { access: RoleAccess | null }) {
  if (!access) {
    return (
      <p className="text-sm text-fg-muted" data-testid="role-access-unavailable">
        We could not work out what this role can see. Reload the page to try again.
      </p>
    );
  }
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-xl border border-line bg-surface p-4" aria-labelledby="role-access-title" data-testid="role-access-preview" data-role={access.role}>
      <div className="flex flex-col gap-1">
        <h3 id="role-access-title" className="text-sm font-semibold">
          What {ROLE_NAME[access.role]} can see and do
        </h3>
        <p role="status" className="text-sm text-fg-muted">
          {access.summary}
        </p>
      </div>
      <ul className="-mx-2 flex flex-col">
        {access.areas.map((area) => (
          <li key={area.id} data-area={area.id} data-level={area.level}>
            <details className="group">
              <summary className={cx("flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-md px-2 py-2 [&::-webkit-details-marker]:hidden", DISCLOSURE_ROW_FEEDBACK)}>
                <span className="min-w-0 flex-1 text-sm font-medium">{area.label}</span>
                <StatusPill tone={AREA[area.level].tone}>{AREA[area.level].text}</StatusPill>
                <svg aria-hidden="true" viewBox="0 0 16 16" className={cx("size-4 flex-none text-fg-muted", DISCLOSURE_CHEVRON)} fill="none" stroke="currentColor" strokeWidth="1.5">
                  <path d="m4 6 4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </summary>
              <ul className="flex flex-col gap-2 px-2 pb-3 pt-1">
                {area.items.map((item) => (
                  <li key={item.id} data-item={item.id} data-level={item.level} className="flex items-baseline justify-between gap-4 text-sm">
                    <span className={cx("min-w-0", item.level === "no" && "text-fg-muted")}>
                      {item.label}
                      {item.note && <span className="block text-xs text-fg-muted">{item.note}</span>}
                    </span>
                    <span className={cx("flex-none", item.level === "no" ? "text-fg-muted" : "font-medium")}>{ITEM[item.level]}</span>
                  </li>
                ))}
                {area.id === "settings" && access.settingsPages.length > 0 && (
                  <li className="text-xs text-fg-muted">Settings pages: {access.settingsPages.join(", ")}</li>
                )}
              </ul>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}
