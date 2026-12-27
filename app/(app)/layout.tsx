import { OwnerFreeTimeNotice } from "@/lib/commercial/OwnerFreeTimeNotice";
import { readFreeAccessNotice } from "@/lib/commercial/owner-agreement";
import { OwnerBillingNotice } from "@/lib/subscriptions/OwnerBillingNotice";
import { OwnerSupportNotice } from "@/lib/support-access/OwnerSupportNotice";
import { readSupportNotice } from "@/lib/support-access/owner";
import { PendingLink } from "@/components/pending-link";
import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import { PrimaryNavLink } from "./PrimaryNavLink";
import { AppMain } from "./AppMain";
import { KeepPressScript } from "@/components/kept-press";
import { NavigationProgress } from "./NavigationProgress";
import { Suspense } from "react";
import { HeaderCluster } from "./HeaderCluster";
import { NotificationsProvider } from "./NotificationsProvider";
import { saveSoundPreferencesAction } from "./sound-actions";
import { SoundsProvider } from "@/components/sounds/sounds-provider";
import { readSoundPreferences } from "@/lib/sounds/preferences";
import { notificationsViewer } from "@/lib/notifications/viewer";
import { SearchProvider } from "./SearchProvider";
import { BusinessMenu } from "./BusinessMenu";
import { unpaidBalancesEnabled } from "@/lib/rollouts/unpaid-switch";
import { SignOutFlightProvider } from "./signout-flight";
import { BlockDraftScope } from "@/components/block-draft-scope";
import { draftScope } from "@/lib/note-drafts/scope";
import { PageCutOff } from "@/components/page-cut-off";
import { PageStudioGuard } from "@/components/page-studio-guard";
import { ShowArrivedData } from "@/components/show-arrived-data";
import { StudioClockProvider } from "@/components/studio-clock";
import { studioClockTable } from "@/lib/booking/studio-clock-table";
import { pageStudioStatusAction } from "./page-studio-actions";
import { switchStudioAction } from "@/app/(auth)/no-access/actions";
import { createClient } from "@/lib/supabase/server";
import {
  getRequestAuthUser,
  getRequestUserMetadata,
  listActiveStudioMemberships,
  requirePractitionerWithStudio,
} from "@/lib/supabase/queries";
import { isAdmin } from "@/lib/admin";
import { commissionAccess } from "@/lib/commissions/server";
import { insuranceAccess } from "@/lib/insurance/server";
import { MY_EARNINGS_ITEM } from "@/lib/nav/business-menu";
import { todayInTz } from "@/lib/booking/tz";
import { loadDisinfectantNotices } from "@/lib/notifications/disinfectant-alerts";
import { AppFooter } from "@/app/_components/AppFooter";
import { SkipLink } from "@/app/_components/marketing/SkipLink";
import { SafeAnalytics } from "@/app/_components/SafeAnalytics";
import { identifyServerUser } from "@/lib/analytics/server";
import { timed } from "@/lib/observability/perf-timing";
import { showWaitlistInPrimaryNav } from "@/lib/settings/nav-registry";
import { scopeNotificationsToViewer } from "@/lib/notifications/owner-only-events";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { practitioner, studio } = await timed("shell.identity", () =>
    requirePractitionerWithStudio(),
  );
  // Security: platform-admin authority comes from the verified auth user, never a practitioner row.
  const admin = isAdmin(await getRequestAuthUser());

  const viewer = notificationsViewer(studio.id, practitioner.id);
  const soundPreferences = readSoundPreferences(await getRequestUserMetadata(), studio.id);

  identifyServerUser({ id: practitioner.id, role: practitioner.role });

  const canSwitchStudio =
    (await timed("shell.memberships", () => listActiveStudioMemberships()))
      .length > 1;

  const [unreadPersisted, overdueDisinfectantCount, showWaitlist, access, insurance] = await timed(
    "shell.support-reads",
    () =>
      Promise.all([
        loadUnreadNotificationCount(studio.id, practitioner.role === "owner", practitioner.id),
        loadOverdueDisinfectantCount(studio.id, studio.timezone),
        timed("shell.waitlist-nav", () =>
          showWaitlistInPrimaryNav({
            role: practitioner.role === "owner" ? "owner" : "practitioner",
            studio,
          }),
        ),
        timed("shell.commissions-nav", () => commissionAccess(studio.id)),
        practitioner.role === "owner" ? timed("shell.insurance-nav", () => insuranceAccess(studio.id)) : null,
        practitioner.role === "owner" ? readFreeAccessNotice(studio.id) : null,
        practitioner.role === "owner" ? readSupportNotice(studio.id) : null,
      ]),
  );
  const showOutstanding = practitioner.role === "owner" && unpaidBalancesEnabled();

  const commissions = !access.enabled || !access.available ? null : practitioner.role === "owner" ? "studio" : access.ownEarnings ? "own" : null;

  return (
    <StudioClockProvider clock={studioClockTable(studio.timezone)}>
    <div className="min-h-screen bg-canvas text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
      <KeepPressScript />
      <SkipLink />
      <BlockDraftScope scope={draftScope(practitioner.id, studio.id)} />
      {canSwitchStudio && (
        <PageStudioGuard
          key={studio.id}
          studioId={studio.id}
          studioName={studio.name}
          checkAction={pageStudioStatusAction}
          switchBackAction={switchStudioAction}
        />
      )}
      <Suspense fallback={null}>
        <NavigationProgress />
      </Suspense>
      <SoundsProvider key={viewer} viewer={viewer} initial={soundPreferences} saveAction={saveSoundPreferencesAction}>
      <SignOutFlightProvider>
      <NotificationsProvider initialPersistedUnread={unreadPersisted} viewer={viewer} computedUnread={overdueDisinfectantCount} renderRevision={Date.now()}>
      <SearchProvider>
      <header className="sticky top-0 z-30 border-b border-neutral-200 bg-white print:hidden dark:border-neutral-800 dark:bg-neutral-950">
        <div className="mx-auto flex max-w-[86rem] items-center justify-between gap-3 px-4 py-3 md:px-8">
          <div className="flex items-center gap-6">
            <PendingLink
              href="/dashboard"
              aria-label="Go to Dashboard"
              data-testid="nav-wordmark"
              pendingLabel="Opening Dashboard…"
              className="select-none text-xl font-semibold tracking-tight"
            >
              Hone
            </PendingLink>

            <nav
              aria-label="Primary navigation"
              className="hidden items-center gap-0.5 whitespace-nowrap text-sm lg:flex lg:gap-1"
            >
              <PrimaryNavLink
                href="/dashboard"
                match="exact"
                testId="nav-dashboard"
                pendingLabel="Opening Dashboard…"
              >
                Dashboard
              </PrimaryNavLink>
              <PrimaryNavLink
                href="/clients"
                match="section"
                testId="nav-clients"
                pendingLabel="Opening Clients…"
              >
                Clients
              </PrimaryNavLink>
              <PrimaryNavLink
                href="/calendar"
                match="section"
                testId="nav-calendar"
                pendingLabel="Opening Calendar…"
              >
                Calendar
              </PrimaryNavLink>
              {showWaitlist && (
                <PrimaryNavLink
                  href={WAITLIST_PATH}
                  match="section"
                  testId="nav-waitlist"
                  pendingLabel="Opening Waitlist…"
                >
                  Waitlist
                </PrimaryNavLink>
              )}
              <PrimaryNavLink
                href="/records"
                match="section"
                testId="nav-records"
                pendingLabel="Opening Records…"
              >
                Records
              </PrimaryNavLink>

              {commissions === "own" && (
                <PrimaryNavLink href={MY_EARNINGS_ITEM.href} match="section" testId="nav-earnings" pendingLabel="Opening My earnings…">
                  {MY_EARNINGS_ITEM.label}
                </PrimaryNavLink>
              )}
              {practitioner.role === "owner" && <BusinessMenu commissions={commissions === "studio"} showOutstanding={showOutstanding} insurance={insurance?.enabled === true} />}
            </nav>
          </div>
          <HeaderCluster
            unreadPersisted={unreadPersisted}
            computedUnread={overdueDisinfectantCount}
            displayName={practitioner.display_name}
            studioName={studio.name}
            role={practitioner.role}
            admin={admin}
            canSwitchStudio={canSwitchStudio}
            showWaitlist={showWaitlist}
            showOutstanding={showOutstanding}
            commissions={commissions}
            insurance={insurance?.enabled === true}
          />
        </div>
      </header>
      </SearchProvider>
      {practitioner.role === "owner" && <OwnerBillingNotice studioId={studio.id} timeZone={studio.timezone} />}
      {practitioner.role === "owner" && <OwnerFreeTimeNotice studioId={studio.id} />}
      {practitioner.role === "owner" && <OwnerSupportNotice studioId={studio.id} timeZone={studio.timezone} />}
      <AppMain>{children}</AppMain>
      <PageCutOff />
      </NotificationsProvider>
      </SignOutFlightProvider>
      </SoundsProvider>
      <AppFooter />
      <SafeAnalytics />
      <ShowArrivedData />
    </div>
    </StudioClockProvider>
  );
}

async function loadUnreadNotificationCount(studioId: string, viewerIsOwner: boolean, viewerPractitionerId: string): Promise<number> {
  try {
    const supabase = await createClient();
    const { count, error } = await scopeNotificationsToViewer(
      supabase
        .from("practitioner_notifications")
        .select("id", { count: "exact", head: true })
        .eq("studio_id", studioId)
        .is("read_at", null),
      viewerIsOwner,
      viewerPractitionerId,
    );
    if (error) return 0;
    return count ?? 0;
  } catch {
    return 0;
  }
}

async function loadOverdueDisinfectantCount(
  studioId: string,
  timezone: string,
): Promise<number> {
  try {
    const supabase = await createClient();
    const alerts = await loadDisinfectantNotices(
      supabase,
      studioId,
      todayInTz(timezone),
    );
    return alerts.length;
  } catch {
    return 0;
  }
}
