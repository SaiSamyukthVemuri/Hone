import { SEARCH_SHORTCUTS } from "@/lib/search/navigation-registry";
import { AccountMenu } from "./AccountMenu";
import { GlobalSearch } from "./GlobalSearch";
import { MobileMenu } from "./MobileMenu";
import { NotificationsBell } from "./NotificationsBell";
import type { CommissionLink } from "@/lib/nav/business-menu";

export function HeaderCluster({
  unreadPersisted,
  computedUnread,
  displayName,
  studioName,
  role,
  admin,
  canSwitchStudio,
  showWaitlist,
  showOutstanding = false,
  commissions,
  insurance,
}: {
  unreadPersisted: number;
  computedUnread: number;
  displayName: string;
  studioName: string;
  role: string;
  admin: boolean;
  canSwitchStudio: boolean;
  showWaitlist: boolean;
  showOutstanding?: boolean;
  commissions: CommissionLink;
  insurance: boolean;
}) {
  return (
    <>
    <div className="hidden min-w-0 items-center gap-3 lg:flex">
      <GlobalSearch variant="desktop" role={role} shortcuts={SEARCH_SHORTCUTS} />
      <NotificationsBell unread={unreadPersisted + computedUnread} />
      <AccountMenu
        displayName={displayName}
        studioName={studioName}
        role={role}
        admin={admin}
        canSwitchStudio={canSwitchStudio}
      />
    </div>

    <div className="flex items-center gap-1.5 lg:hidden">
      <GlobalSearch variant="mobile" role={role} shortcuts={SEARCH_SHORTCUTS} />
      <NotificationsBell unread={unreadPersisted + computedUnread} />
      <MobileMenu
        admin={admin}
        displayName={displayName}
        studioName={studioName}
        role={role}
        canSwitchStudio={canSwitchStudio}
        showWaitlist={showWaitlist}
        showOutstanding={showOutstanding}
        commissions={commissions}
        insurance={insurance}
      />
    </div>
    </>
  );
}
