import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin-server";
import {
  loadStudioPaymentStatus,
  type StudioModeRow,
  type StudioPaymentStatus,
} from "@/lib/payments/admin-payment-status";
import { buttonClasses } from "@/components/ui/button";
import { loadStudioCommercial } from "@/lib/commercial/server";
import { readReceptionistInvites } from "@/lib/team-seats/front-desk-rollout";
import { AgreementSection } from "./agreement-section";
import { SubscriptionSection } from "./subscription-section";
import { AdminModeBadge } from "@/app/admin/mode-badge";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { ResendWelcomeButton } from "./ResendWelcomeButton";
import { BookingPageReviewSection } from "./booking-page-review";
import { PlatformFeeSection } from "./platform-fee-section";
import { dbErrorCode } from "@/lib/logging/error-class";
import {
  OWNER_INVITE_LABELS,
  ownerInviteEnded,
  ownerInviteStatus,
  type OwnerInviteRow,
  type OwnerInviteStatus,
} from "@/lib/studios/owner-invite-status";
import { loadStudioActivity } from "@/lib/admin/studio-activity";
import { loadStaffSignIns } from "@/lib/admin/staff-sign-in";
import { StaffSignInSection, StudioActivitySection } from "./activity-sections";
import { readControl } from "@/lib/admin/studio-page";
import { loadStudioPage } from "@/lib/admin/studio-page-reads";
import { StudioView } from "./studio-view";

export const dynamic = "force-dynamic";
export const metadata = { title: "Studio · Admin", robots: { index: false, follow: false } };

type StudioDetail = {
  id: string;
  name: string;
  slug: string | null;
  timezone: string;
  owner_email: string;
  created_at: string;
  practitioner_count: number;
  client_count: number;
  service_count: number;
  availability_count: number;
  appointment_count: number;
  imported_memory_count: number;
  owner_invite_status: OwnerInviteStatus;
  onboarding: OnboardingAdminView;
};

type OnboardingAdminView = {
  enabled: boolean;
  status: string;
  welcomeEmailStatus: "not_sent" | "sending" | "sent" | "failed";
  welcomeEmailLastSentAt: string | null;
  completedAt: string | null;
  dismissedAt: string | null;
  requiredDone: number;
  requiredTotal: number;
};

async function loadStudioDetail(id: string): Promise<StudioDetail | null> {
  await requirePlatformAdmin();
  const admin = createAdminClient();

  const [studioRes, invitesRes, onboardingRes, flagRes] = await Promise.all([
    admin
      .from("studios")
      .select(
        "id, name, slug, timezone, owner_email, created_at, practitioners(count), clients(count), services(count), studio_availability_default(count), appointments(count), imported_treatment_memories(count)",
      )
      .eq("id", id)
      .maybeSingle(),
    admin
      .from("pending_invitations")
      .select("*")
      .eq("studio_id", id)
      .eq("role", "owner"),
    admin
      .from("studio_onboarding")
      .select(
        "status, welcome_email_status, welcome_email_last_sent_at, completed_at, dismissed_at",
      )
      .eq("studio_id", id)
      .maybeSingle(),
    admin
      .from("studios")
      .select("onboarding_v2_enabled")
      .eq("id", id)
      .maybeSingle(),
  ]);

  if (studioRes.error) throw new Error(`db_error:${dbErrorCode(studioRes.error)}`);
  if (invitesRes.error) throw new Error(`db_error:${dbErrorCode(invitesRes.error)}`);
  if (!studioRes.data) return null;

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
    appointments: { count: number }[] | null;
    imported_treatment_memories: { count: number }[] | null;
  };
  const s = studioRes.data as StudioRaw;

  const serviceCount = s.services?.[0]?.count ?? 0;
  const availabilityCount = s.studio_availability_default?.[0]?.count ?? 0;
  const requiredDone =
    (serviceCount > 0 ? 1 : 0) +
    (availabilityCount > 0 ? 1 : 0) +
    (s.slug && serviceCount > 0 ? 1 : 0);

  const ob = (onboardingRes.data ?? null) as {
    status: string;
    welcome_email_status: "not_sent" | "sending" | "sent" | "failed";
    welcome_email_last_sent_at: string | null;
    completed_at: string | null;
    dismissed_at: string | null;
  } | null;

  return {
    id: s.id,
    name: s.name,
    slug: s.slug,
    timezone: s.timezone,
    owner_email: s.owner_email,
    created_at: s.created_at,
    practitioner_count: s.practitioners?.[0]?.count ?? 0,
    client_count: s.clients?.[0]?.count ?? 0,
    service_count: serviceCount,
    availability_count: availabilityCount,
    appointment_count: s.appointments?.[0]?.count ?? 0,
    imported_memory_count: s.imported_treatment_memories?.[0]?.count ?? 0,
    owner_invite_status: ownerInviteStatus((invitesRes.data ?? []) as OwnerInviteRow[], new Date(), (s.practitioners?.[0]?.count ?? 0) > 0),
    onboarding: {
      enabled:
        (flagRes.data as { onboarding_v2_enabled?: boolean } | null)
          ?.onboarding_v2_enabled === true,
      status: ob?.status ?? "not_started",
      welcomeEmailStatus: ob?.welcome_email_status ?? "not_sent",
      welcomeEmailLastSentAt: ob?.welcome_email_last_sent_at ?? null,
      completedAt: ob?.completed_at ?? null,
      dismissedAt: ob?.dismissed_at ?? null,
      requiredDone,
      requiredTotal: 3,
    },
  };
}

export default async function AdminStudioPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePlatformAdmin();
  const { id } = await params;
  const page = await loadStudioPage(id);
  if (!page) notFound();
  return (
    <StudioView page={page} control={readControl((await searchParams)?.do)}>
      {page.sample ? null : <StudioRecords id={id} />}
    </StudioView>
  );
}

async function StudioRecords({ id }: { id: string }) {
  const [studio, commercial, frontDesk] = await Promise.all([loadStudioDetail(id), loadStudioCommercial(id), readReceptionistInvites(id)]);
  if (!studio) notFound();
  const admin = createAdminClient();
  const paymentReport = loadStudioPaymentStatus(admin, id);
  const activityReport = loadStudioActivity(admin, id);
  const signInReport = loadStaffSignIns(admin, id);

  const inviteLabel = OWNER_INVITE_LABELS[studio.owner_invite_status];
  const ownInvitation = commercial === null || commercial.history.length + commercial.unreadable.length > 0;
  const renewInvitation = studio.practitioner_count === 0 && ownerInviteEnded(studio.owner_invite_status);

  return (
    <div className="mt-10 flex max-w-3xl flex-col gap-8">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 border-b-2 border-fg/60 pb-2">
        <h2 className="text-[1.3125rem] font-bold leading-8 tracking-[-0.01em]">More about this studio</h2>
        <Link href="/admin/studios" className="text-sm font-bold text-success-fg hover:underline">All studios</Link>
      </div>

      <section className="grid grid-cols-1 gap-3 rounded-lg border border-line p-4 text-sm sm:grid-cols-2">
        <Row label="Booking">
          {studio.slug ? (
            <Link href={`/book/${studio.slug}`} className="font-mono underline">
              /book/{studio.slug}
            </Link>
          ) : (
            <span className="text-fg-muted">Not set</span>
          )}
        </Row>
        <Row label="Timezone">{studio.timezone}</Row>
        <Row label="Owner email">{studio.owner_email}</Row>
        <Row label="Owner invite">{inviteLabel}</Row>
      </section>

      <div id="agreement" className="scroll-mt-4"><AgreementSection studioId={studio.id} commercial={commercial} frontDesk={frontDesk} /></div>

      {!commercial || commercial.paidPlan || commercial.canceled ? (
        <Suspense fallback={<p role="status">Loading the subscription…</p>}>
          <div id="subscription" className="scroll-mt-4"><SubscriptionSection studioId={studio.id} /></div>
        </Suspense>
      ) : null}

      <section>
        <h2 className="mb-3 text-lg font-semibold tracking-tight">Counts</h2>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          <Stat label="Practitioners" value={studio.practitioner_count} />
          <Stat label="Clients" value={studio.client_count} />
          <Stat label="Services" value={studio.service_count} />
          <Stat label="Appointments" value={studio.appointment_count} />
          <Stat label="Imported memory" value={studio.imported_memory_count} />
        </div>
        <p className="mt-2 text-xs text-fg-muted">
          Aggregate counts only, no client names, contact details, or clinical
          content are shown here.
        </p>
      </section>

      <section className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Support access</h2>
          <p className="mt-1 max-w-prose text-sm text-fg-muted">Ask the owner to let you look at the schedule, the settings or the messages sent.</p>
        </div>
        <Link href={`/admin/studios/${studio.id}/support`} className={buttonClasses()}>Open support access</Link>
      </section>

      <Suspense fallback={<p role="status">Loading studio activity…</p>}>
        {activityReport.then((activity) => <StudioActivitySection activity={activity} />)}
      </Suspense>

      <Suspense fallback={<p role="status">Loading staff sign-ins…</p>}>
        {signInReport.then((report) => <StaffSignInSection report={report} />)}
      </Suspense>

      <section>
        <h2 className="mb-3 text-lg font-semibold tracking-tight">Setup checks</h2>
        <div className="flex flex-wrap gap-2">
          <Flag ok={studio.practitioner_count > 0} label="Owner active" />
          <Flag ok={studio.service_count > 0} label="Services configured" />
          <Flag
            ok={studio.availability_count > 0}
            label="Availability configured"
          />
          <Flag ok={Boolean(studio.slug)} label="Booking slug set" />
          <Suspense fallback={<span role="status">Checking payment capability…</span>}>
            {paymentReport.then((payments) => {
              const { capability } = payments[payments.runtimeMode];
              return <Flag ok={capability === "ready"} label={`Payments (${payments.runtimeMode} mode): ${capability}`} />;
            })}
          </Suspense>
        </div>
      </section>

      <section>
        <h2 className="mb-3 text-lg font-semibold tracking-tight">Onboarding</h2>
        <div className="grid grid-cols-1 gap-3 rounded-lg border border-line p-4 text-sm sm:grid-cols-2">
          <Row label="Guided onboarding">
            {studio.onboarding.enabled ? (
              "Enabled"
            ) : (
              <span className="text-fg-muted">Off</span>
            )}
          </Row>
          <Row label="Progress">
            {studio.onboarding.status === "completed" ? (
              <span className="text-success-fg">
                Complete
              </span>
            ) : (
              `${studio.onboarding.requiredDone} / ${studio.onboarding.requiredTotal} required steps`
            )}
          </Row>
          <Row label="Welcome email">
            {studio.onboarding.welcomeEmailStatus === "sent" ? (
              <span>
                Sent
                {studio.onboarding.welcomeEmailLastSentAt ? (
                  <>
                    {", "}
                    <FormattedDateTime
                      iso={studio.onboarding.welcomeEmailLastSentAt}
                    />
                  </>
                ) : null}
              </span>
            ) : studio.onboarding.welcomeEmailStatus === "sending" ? (
              <span className="text-fg-muted">Sending…</span>
            ) : studio.onboarding.welcomeEmailStatus === "failed" ? (
              <span className="text-warning-fg">Failed</span>
            ) : (
              <span className="text-fg-muted">Not sent</span>
            )}
          </Row>
        </div>
        {ownInvitation ? null : (
          <>
            <div className="mt-3">
              <ResendWelcomeButton studioId={studio.id} renew={renewInvitation} />
            </div>
            <p className="mt-2 text-xs text-fg-muted">
              {renewInvitation
                ? "The owner can no longer accept the last invitation. This makes a new one for the same email and sends it once."
                : "Sends the owner welcome email again and re-records the outcome. Delivery/opened status is not tracked."}
            </p>
          </>
        )}
      </section>

      <Suspense fallback={null}>
        <BookingPageReviewSection studioId={studio.id} />
      </Suspense>

      <Suspense fallback={<p role="status">Loading payment details…</p>}>
        {paymentReport.then((payments) => <PaymentsSection payments={payments} />)}
      </Suspense>

      <Suspense fallback={<p role="status">Loading the platform fee…</p>}>
        <PlatformFeeSection studioId={studio.id} />
      </Suspense>
    </div>
  );
}

function PaymentsSection({ payments }: { payments: StudioPaymentStatus }) {
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold tracking-tight">Payments</h2>
      <p className="mb-3 max-w-prose text-sm text-fg-muted">
        Runtime: {payments.runtimeMode} mode. Capability, status, and
        mode-separated counts only: account ids are redacted; no payment,
        card, or customer identifiers are shown.
      </p>
      {payments.loadError ? (
        <p className="text-sm text-warning-fg">
          Payment status could not be loaded. Check ops alerts before
          assuming this studio is healthy.
        </p>
      ) : (
        <div className="flex flex-wrap gap-4">
          <PaymentModeCard label="Live" row={payments.live} />
          <PaymentModeCard label="Test" row={payments.test} />
        </div>
      )}
    </section>
  );
}

function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="text-right font-medium">{children}</dd>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-line p-4">
      <div className="text-2xl font-semibold tabular-nums">{value}</div>
      <div className="mt-1 text-xs text-fg-muted">{label}</div>
    </div>
  );
}

function Flag({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs ${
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

function PaymentModeCard({ label, row }: { label: "Live" | "Test"; row: StudioModeRow }) {
  return (
    <div className="min-w-[240px] rounded-lg border border-line p-4 text-sm">
      <div className="mb-2 flex items-center gap-2">
        <span className="font-medium">{label} row</span>
        <AdminModeBadge livemode={label === "Live"} />
      </div>
      {row.exists ? (
        <dl className="flex flex-col gap-1">
          <div className="flex justify-between gap-4">
            <dt className="text-fg-muted">Capability</dt>
            <dd className="font-medium">{row.capability}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-fg-muted">Account status</dt>
            <dd>{row.accountStatus ?? "-"}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-fg-muted">Charges enabled</dt>
            <dd>{row.chargesEnabled ? "yes" : "no"}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-fg-muted">Payouts enabled</dt>
            <dd>{row.payoutsEnabled ? "yes" : "no"}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-fg-muted">Account</dt>
            <dd className="font-mono">{row.accountIdRedacted ?? "-"}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-fg-muted">Active cards</dt>
            <dd>{row.activeCards}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-fg-muted">Attempts</dt>
            <dd>
              {row.attempts.succeeded} succeeded, {row.attempts.active} active,{" "}
              {row.attempts.other} other
            </dd>
          </div>
        </dl>
      ) : (
        <p className="text-fg-muted">No {label.toLowerCase()}-mode row, not connected in this mode.</p>
      )}
    </div>
  );
}
