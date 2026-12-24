import Link from "next/link";
import { Suspense } from "react";
import { loadStudioListSignIns, type StudioListSignIn } from "@/lib/admin/studio-list-sign-in";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { createAdminClient } from "@/lib/supabase/admin-server";
import {
  loadPlatformPaymentSummary,
  type PlatformPaymentSummary,
} from "@/lib/payments/admin-payment-status";
import { PageHeader } from "@/components/ui/page-header";
import { StatusPill } from "@/components/ui/status-pill";
import { studioClass, type StudioClass } from "@/lib/commercial/agreement";
import { loadStudioClasses } from "@/lib/commercial/server";
import { FormattedDateTime } from "@/components/formatted-date-time";
import {
  readReminderHeartbeat,
  computeReminderSchedulerStatus,
  type ReminderSchedulerStatus,
} from "@/lib/cron/reminder-heartbeat";
import { markDemoContactedAction } from "./actions";
import { leadAlertConfigurationStatus } from "@/lib/platform-leads/alert-delivery";
import {
  failedPageFrom,
  LeadAlertCell,
  LeadAlertsCard,
  leadAlertRetryNoticeFrom,
  loadLeadAlerts,
  type LeadAlertsView,
} from "./lead-alerts";
import { dbErrorCode } from "@/lib/logging/error-class";
import { OWNER_INVITE_LABELS, ownerInviteStatus, type OwnerInviteRow, type OwnerInviteStatus } from "@/lib/studios/owner-invite-status";

export const dynamic = "force-dynamic";

type StudioRow = {
  id: string;
  name: string;
  slug: string | null;
  timezone: string;
  owner_email: string;
  created_at: string;
  practitioner_count: number;
  client_count: number;
  services_count: number;
  availability_count: number;
  owner_invite_status: OwnerInviteStatus;
};

type PractitionerRow = {
  id: string;
  display_name: string;
  email: string;
  role: string;
  created_at: string;
  studio_name: string;
};

type WaitlistRow = {
  id: string;
  email: string;
  practice_name: string | null;
  created_at: string;
};

type DemoRequestRow = {
  id: string;
  name: string;
  email: string;
  practice_name: string | null;
  location: string | null;
  practice_type: string | null;
  practitioner_count: string | null;
  current_tool: string | null;
  status: string | null;
  created_at: string;
};

type Overview = {
  totalStudios: number;
  pendingOwnerInvites: number;
  acceptedOwnerInvites: number;
  studiosNeedingOwner: number;
};

async function loadConsole(): Promise<{
  studios: StudioRow[];
  overview: Overview;
  practitioners: PractitionerRow[];
  waitlist: WaitlistRow[];
  waitlistTotal: number;
  demoRequests: DemoRequestRow[];
}> {
  await requirePlatformAdmin();
  const admin = createAdminClient();

  const [
    studiosRes,
    invitesRes,
    practitionersRes,
    waitlistRes,
    waitlistCountRes,
    demoRes,
  ] = await Promise.all([
    admin
      .from("studios")
      .select(
        "id, name, slug, timezone, owner_email, created_at, practitioners(count), clients(count), services(count), studio_availability_default(count)",
      )
      .order("created_at", { ascending: false }),
    admin
      .from("pending_invitations")
      .select("*")
      .eq("role", "owner"),
    admin
      .from("practitioners")
      .select("id, display_name, email, role, created_at, studio:studios(name)")
      .order("created_at", { ascending: false })
      .limit(20),
    admin
      .from("waitlist")
      .select("id, email, practice_name, created_at")
      .order("created_at", { ascending: false })
      .limit(20),
    admin.from("waitlist").select("id", { count: "exact", head: true }),
    admin
      .from("demo_requests")
      .select(
        "id, name, email, practice_name, location, practice_type, practitioner_count, current_tool, status, created_at",
      )
      .order("created_at", { ascending: false })
      .limit(20),
  ]);

  if (studiosRes.error) throw new Error(`db_error:${dbErrorCode(studiosRes.error)}`);
  if (invitesRes.error) throw new Error(`db_error:${dbErrorCode(invitesRes.error)}`);
  if (practitionersRes.error) throw new Error(`db_error:${dbErrorCode(practitionersRes.error)}`);
  if (waitlistRes.error) throw new Error(`db_error:${dbErrorCode(waitlistRes.error)}`);
  if (waitlistCountRes.error) throw new Error(`db_error:${dbErrorCode(waitlistCountRes.error)}`);
  if (demoRes.error) throw new Error(`db_error:${dbErrorCode(demoRes.error)}`);

  const now = new Date();
  const invites = (invitesRes.data ?? []) as Array<OwnerInviteRow & { studio_id: string }>;
  const invitesByStudio = Map.groupBy(invites, (i) => i.studio_id);

  type StudioRaw = {
    id: string;
    name: string;
    slug: string | null;
    timezone: string;
    owner_email: string;
    created_at: string;
    practitioners: { count: number }[] | null;
    clients: { count: number }[] | null;
    services: { count: number }[] | null;
    studio_availability_default: { count: number }[] | null;
  };

  const studios: StudioRow[] = ((studiosRes.data ?? []) as StudioRaw[]).map(
    (s) => {
      return {
        id: s.id,
        name: s.name,
        slug: s.slug,
        timezone: s.timezone,
        owner_email: s.owner_email,
        created_at: s.created_at,
        practitioner_count: s.practitioners?.[0]?.count ?? 0,
        client_count: s.clients?.[0]?.count ?? 0,
        services_count: s.services?.[0]?.count ?? 0,
        availability_count: s.studio_availability_default?.[0]?.count ?? 0,
        owner_invite_status: ownerInviteStatus(invitesByStudio.get(s.id) ?? [], now, (s.practitioners?.[0]?.count ?? 0) > 0),
      };
    },
  );

  const overview: Overview = {
    totalStudios: studios.length,
    pendingOwnerInvites: invites.filter((i) => ownerInviteStatus([i], now) === "pending").length,
    acceptedOwnerInvites: invites.filter((i) => i.status === "accepted").length,
    studiosNeedingOwner: studios.filter((s) => s.practitioner_count === 0)
      .length,
  };

  type PractitionerRaw = {
    id: string;
    display_name: string;
    email: string;
    role: string;
    created_at: string;
    studio: { name: string } | { name: string }[] | null;
  };
  const practitioners: PractitionerRow[] = (
    (practitionersRes.data ?? []) as unknown as PractitionerRaw[]
  ).map((p) => {
    const studioName = Array.isArray(p.studio)
      ? p.studio[0]?.name
      : p.studio?.name;
    return {
      id: p.id,
      display_name: p.display_name,
      email: p.email,
      role: p.role,
      created_at: p.created_at,
      studio_name: studioName ?? "",
    };
  });

  return {
    studios,
    overview,
    practitioners,
    waitlist: (waitlistRes.data ?? []) as WaitlistRow[],
    waitlistTotal: waitlistCountRes.count ?? 0,
    demoRequests: (demoRes.data ?? []) as DemoRequestRow[],
  };
}

export default async function AdminIndexPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePlatformAdmin();
  const params = (await searchParams) ?? {};
  const { studios, overview, practitioners, waitlist, waitlistTotal, demoRequests } =
    await loadConsole();
  const classOf = await loadStudioClasses();
  const lastSignIns = loadStudioListSignIns(createAdminClient(), studios.map((studio) => studio.id))
    .catch(() => new Map<string, StudioListSignIn>());
  const paymentSummary = await loadPlatformPaymentSummary(createAdminClient());
  const reminderScheduler = computeReminderSchedulerStatus(
    await readReminderHeartbeat(),
    Date.now(),
  );
  const leadAlerts = await loadLeadAlerts(
    createAdminClient,
    demoRequests.map((r) => r.id),
    waitlist.map((r) => r.id),
    failedPageFrom(params.leadAlertsFailedPage),
  );
  const leadAlertConfig = leadAlertConfigurationStatus();

  return (
    <div className="flex flex-col gap-10">
      <PageHeader title="Overview" description="Every studio on Hone, and what needs a look today." />

      <OverviewCards overview={overview} />
      <PaymentsBanner summary={paymentSummary} />
      <ReminderSchedulerCard status={reminderScheduler} />
      <LeadAlertsCard
        config={leadAlertConfig}
        view={leadAlerts}
        retryNotice={leadAlertRetryNoticeFrom(params.leadAlertRetry)}
      />
      <StudiosSection studios={studios} lastSignIns={lastSignIns} classOf={classOf} />

      <hr className="border-line" />

      <PractitionersSection practitioners={practitioners} />
      <WaitlistSection rows={waitlist} total={waitlistTotal} alerts={leadAlerts} />
      <DemoRequestsSection rows={demoRequests} alerts={leadAlerts} />
    </div>
  );
}

function PaymentsBanner({ summary }: { summary: PlatformPaymentSummary }) {
  const live = summary.runtimeMode === "live";
  return (
    <div
      role="note"
      className={`rounded-lg border px-4 py-3 text-sm ${
        live
          ? "border-danger-fg/30 bg-danger-surface text-danger-fg"
          : "border-line-strong bg-surface-sunken text-fg"
      }`}
    >
      <p className="font-medium">
        Stripe runtime: {live ? "LIVE mode: real charges possible" : "test mode: no real charges"}
      </p>
      {summary.loadError ? (
        <p className="mt-1">
          Studio payment summary could not be loaded. Check ops alerts before
          assuming payments are healthy.
        </p>
      ) : (
        <p className="mt-1">
          Studios ({summary.studios}) in {summary.runtimeMode} mode:{" "}
          {summary.ready} ready, {summary.payoutsPending} payouts pending,{" "}
          {summary.onboarding} onboarding, {summary.notConnected} not
          connected.
        </p>
      )}
    </div>
  );
}

function ReminderSchedulerCard({ status }: { status: ReminderSchedulerStatus }) {
  const tone =
    status.status === "healthy"
      ? "border-success-fg/30 bg-success-surface text-success-fg"
      : status.status === "degraded"
        ? "border-warning-fg/30 bg-warning-surface text-warning-fg"
        : status.status === "stale"
          ? "border-danger-fg/30 bg-danger-surface text-danger-fg"
          : "border-line-strong bg-surface-sunken text-fg";
  const label =
    status.status === "healthy"
      ? "Healthy"
      : status.status === "degraded"
        ? "Degraded"
        : status.status === "stale"
          ? "Stale"
          : "Missing";
  return (
    <section className={`rounded-lg border p-5 ${tone}`}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-medium">Reminder scheduler</h2>
        <span className="rounded px-2 py-0.5 text-xs font-semibold uppercase tracking-wide ring-1 ring-current/30">
          {label}
        </span>
      </div>
      <dl className="mt-3 grid gap-1 text-sm">
        <div className="flex flex-wrap gap-x-2">
          <dt className="opacity-70">Last successful run:</dt>
          <dd>
            {status.lastSuccessAt ? (
              <FormattedDateTime iso={status.lastSuccessAt} />
            ) : (
              "none recorded"
            )}
            {status.ageMinutes != null ? ` (${status.ageMinutes} min ago)` : ""}
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-2">
          <dt className="opacity-70">Expected cadence:</dt>
          <dd>
            every {status.cadenceMinutes} minutes: external scheduler
            (cron-job.org) required
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-2">
          <dt className="opacity-70">Observed cadence:</dt>
          <dd>
            {status.observedIntervalMinutes != null ? (
              <>
                {status.observedIntervalMinutes} min between the last two runs
              </>
            ) : (
              "not yet measured (needs two recorded runs)"
            )}
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-2">
          <dt className="opacity-70">Health thresholds:</dt>
          <dd>
            degraded over {status.degradedAfterMinutes} min, stale over{" "}
            {status.staleAfterMinutes} min
          </dd>
        </div>
      </dl>
      {status.status !== "healthy" && (
        <p className="mt-3 max-w-prose text-sm">
          {status.status === "missing"
            ? "No successful reminder run recorded recently. "
            : status.failingAxis === "cadence"
              ? `The scheduler is still firing (last success ${status.ageMinutes} min ago) but too slowly: the last two runs were ${status.observedIntervalMinutes} minutes apart, and the 2h reminder window is only ${status.degradedAfterMinutes} minutes wide. `
              : status.failingAxis === "both"
                ? `Last success was ${status.ageMinutes} min ago and the last two runs were ${status.observedIntervalMinutes} minutes apart. `
                : `Last success was ${status.ageMinutes} min ago, past the ${status.status === "degraded" ? status.degradedAfterMinutes : status.staleAfterMinutes}-minute threshold. `}
          Confirm the external scheduler is enabled and calling{" "}
          <code>GET /api/cron/appointment-reminders</code> every{" "}
          {status.cadenceMinutes} min with the{" "}
          <code>Authorization: Bearer $CRON_SECRET</code> header, then check{" "}
          <Link href="/admin/ops-alerts" className="underline">
            Ops alerts
          </Link>{" "}
          for run failures.
        </p>
      )}
    </section>
  );
}

function OverviewCards({ overview }: { overview: Overview }) {
  const cards: { label: string; value: number }[] = [
    { label: "Studios", value: overview.totalStudios },
    { label: "Pending owner invites", value: overview.pendingOwnerInvites },
    { label: "Accepted owner invites", value: overview.acceptedOwnerInvites },
    { label: "Studios needing owner", value: overview.studiosNeedingOwner },
  ];
  return (
    <section aria-label="Studios in numbers" className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line md:grid-cols-4">
      {cards.map((c) => (
        <div key={c.label} className="bg-surface px-4 py-3">
          <div className="text-2xl font-semibold tabular-nums">{c.value}</div>
          <div className="mt-1 text-xs text-fg-muted">{c.label}</div>
        </div>
      ))}
    </section>
  );
}

function Flag({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs ${
        ok
          ? "bg-success-surface text-success-fg"
          : "bg-status-neutral-surface text-fg-muted"
      }`}
    >
      <span aria-hidden="true">{ok ? "✓" : "✕"}</span>
      {label}
    </span>
  );
}

function InviteBadge({ status }: { status: OwnerInviteStatus }) {
  return <span className="text-fg-muted">{OWNER_INVITE_LABELS[status]}</span>;
}

type StudioListSignIns = ReturnType<typeof loadStudioListSignIns>;

async function LastSignIn({ studioId, lastSignIns }: { studioId: string; lastSignIns: StudioListSignIns }) {
  const signIn = (await lastSignIns).get(studioId);
  switch (signIn?.state) {
    case "signed_in":
      return <time dateTime={signIn.at}><FormattedDateTime iso={signIn.at} /></time>;
    case "no_active_accounts":
      return "No active staff account";
    case "never_signed_in":
      return "Never signed in";
    default:
      return "Unknown";
  }
}

function PlanPill({ kind }: { kind: StudioClass }) {
  return <StatusPill tone={kind.tone} className="whitespace-nowrap">{kind.label}</StatusPill>;
}

function StudiosSection({ studios, lastSignIns, classOf }: { studios: StudioRow[]; lastSignIns: StudioListSignIns; classOf: ((studioId: string) => StudioClass) | null }) {
  const signInHelp = "Most recent successful sign-in by an active staff account. A sign-in can apply to more than one studio.";

  return (
    <SectionShell title="Studios" subtitle={`${studios.length} total`}>
      {studios.length === 0 ? (
        <p className="text-sm text-fg-muted">
          No studios yet. Choose “New studio” to set one up.
        </p>
      ) : (
        <div className="relative overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="min-w-full text-sm">
            <thead className="bg-surface-sunken text-left text-xs uppercase tracking-wider text-fg-muted">
              <tr>
                <Th>Name</Th>
                <Th>Plan</Th>
                <Th>Booking</Th>
                <Th>Owner email</Th>
                <Th>Timezone</Th>
                <Th>Owner invite</Th>
                <Th>Setup</Th>
                <Th>Created</Th>
                <Th>
                  <span title={signInHelp}>Last sign-in</span>
                  <span className="sr-only">. {signInHelp}</span>
                </Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {studios.map((s) => (
                <tr key={s.id}>
                  <Td>
                    <Link
                      href={`/admin/studios/${s.id}`}
                      className="font-medium hover:underline"
                    >
                      {s.name}
                    </Link>
                  </Td>
                  <Td>
                    <PlanPill kind={classOf ? classOf(s.id) : studioClass(null)} />
                  </Td>
                  <Td>
                    {s.slug ? (
                      <Link
                        href={`/book/${s.slug}`}
                        className="font-mono text-xs hover:underline"
                      >
                        /book/{s.slug}
                      </Link>
                    ) : (
                      <span className="text-fg-muted">Not set</span>
                    )}
                  </Td>
                  <Td className="text-fg-muted">
                    {s.owner_email}
                  </Td>
                  <Td className="text-fg-muted">
                    {s.timezone}
                  </Td>
                  <Td>
                    <InviteBadge status={s.owner_invite_status} />
                  </Td>
                  <Td>
                    <div className="flex flex-wrap gap-1">
                      <Flag ok={s.practitioner_count > 0} label="Owner" />
                      <Flag ok={s.services_count > 0} label="Services" />
                      <Flag ok={s.availability_count > 0} label="Availability" />
                    </div>
                  </Td>
                  <Td className="text-fg-muted">
                    <FormattedDateTime iso={s.created_at} />
                  </Td>
                  <Td className="text-fg-muted">
                    <Suspense fallback={<span>Loading…</span>}>
                      <LastSignIn studioId={s.id} lastSignIns={lastSignIns} />
                    </Suspense>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SectionShell>
  );
}

function SectionShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        {subtitle && <p className="mt-1 text-sm text-fg-muted">{subtitle}</p>}
      </div>
      {children}
    </section>
  );
}

function PractitionersSection({
  practitioners,
}: {
  practitioners: PractitionerRow[];
}) {
  return (
    <SectionShell title="Recent practitioners" subtitle="Latest 20">
      <div className="overflow-x-auto rounded-lg border border-line bg-surface">
        <table className="min-w-full text-sm">
          <thead className="bg-surface-sunken text-left text-xs uppercase tracking-wider text-fg-muted">
            <tr>
              <Th>Name</Th>
              <Th>Email</Th>
              <Th>Studio</Th>
              <Th>Role</Th>
              <Th>Created</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {practitioners.map((p) => (
              <tr key={p.id}>
                <Td className="font-medium">{p.display_name}</Td>
                <Td className="text-fg-muted">
                  {p.email}
                </Td>
                <Td>{p.studio_name}</Td>
                <Td>{p.role}</Td>
                <Td className="text-fg-muted">
                  <FormattedDateTime iso={p.created_at} />
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </SectionShell>
  );
}

function WaitlistSection({
  rows,
  total,
  alerts,
}: {
  rows: WaitlistRow[];
  total: number;
  alerts: LeadAlertsView;
}) {
  return (
    <SectionShell
      title="Waitlist"
      subtitle={`${total} total. Latest ${rows.length} shown.`}
    >
      <div className="overflow-x-auto rounded-lg border border-line bg-surface">
        <table className="min-w-full text-sm">
          <thead className="bg-surface-sunken text-left text-xs uppercase tracking-wider text-fg-muted">
            <tr>
              <Th>Email</Th>
              <Th>Practice name</Th>
              <Th>Created</Th>
              <Th>Alert</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="font-medium">{r.email}</Td>
                <Td className="text-fg-muted">
                  {r.practice_name ?? ""}
                </Td>
                <Td className="text-fg-muted">
                  <FormattedDateTime iso={r.created_at} />
                </Td>
                <Td>
                  <LeadAlertCell alert={alerts.byWaitlist.get(r.id)} loadError={alerts.loadError} />
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </SectionShell>
  );
}

function DemoRequestsSection({
  rows,
  alerts,
}: {
  rows: DemoRequestRow[];
  alerts: LeadAlertsView;
}) {
  return (
    <SectionShell title="Demo requests" subtitle={`Latest ${rows.length} shown.`}>
      <div className="overflow-x-auto rounded-lg border border-line bg-surface">
        <table className="min-w-full text-sm">
          <thead className="bg-surface-sunken text-left text-xs uppercase tracking-wider text-fg-muted">
            <tr>
              <Th>Name</Th>
              <Th>Email</Th>
              <Th>Practice</Th>
              <Th>Location</Th>
              <Th>Type</Th>
              <Th>Count</Th>
              <Th>Tool</Th>
              <Th>Status</Th>
              <Th>Created</Th>
              <Th>Alert</Th>
              <Th></Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="font-medium">{r.name}</Td>
                <Td className="text-fg-muted">
                  {r.email}
                </Td>
                <Td>{r.practice_name ?? ""}</Td>
                <Td>{r.location ?? ""}</Td>
                <Td>{r.practice_type ?? ""}</Td>
                <Td>{r.practitioner_count ?? ""}</Td>
                <Td>{r.current_tool ?? ""}</Td>
                <Td>{r.status ?? "new"}</Td>
                <Td className="text-fg-muted">
                  <FormattedDateTime iso={r.created_at} />
                </Td>
                <Td>
                  <LeadAlertCell alert={alerts.byDemoRequest.get(r.id)} loadError={alerts.loadError} />
                </Td>
                <Td>
                  {r.status !== "contacted" && (
                    <form action={markDemoContactedAction}>
                      <input type="hidden" name="id" value={r.id} />
                      <button
                        type="submit"
                        className="rounded-md border border-line-strong px-2 py-1 text-xs hover:bg-surface-sunken"
                      >
                        Mark contacted
                      </button>
                    </form>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </SectionShell>
  );
}

function Th({ children }: { children?: React.ReactNode }) {
  return <th className="px-3 py-2 font-medium">{children}</th>;
}

function Td({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <td className={`px-3 py-2 align-top ${className}`}>{children}</td>;
}
