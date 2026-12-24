import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/feedback-state";
import { PageHeader } from "@/components/ui/page-header";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { longDate } from "@/lib/commercial/statement";
import { buildTermsNoticeEmail } from "@/lib/email/templates/terms-notice";
import { canStillGet, isAgain, noticeLabel, STOP, type EarlierNotice, type TermsNoticeExcluded } from "@/lib/legal/terms-notice";
import { currentTermsNoticeStop, loadTermsNotice } from "@/lib/legal/terms-notice-server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { EmailPreview } from "../studios/email-preview";
import { TermsNoticeForm } from "./terms-notice-form";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const metadata = { title: "Terms notice · Admin", robots: { index: false, follow: false } };

const LIST = "divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface";

export default async function TermsNoticePage() {
  await requirePlatformAdmin();
  const plan = await loadTermsNotice(createAdminClient());
  const header = <PageHeader title="Terms notice" description="The email that tells studio owners about the new Terms and Privacy Policy. Nothing goes out unless you send it here." />;
  if (!plan) {
    return <div className="flex flex-col gap-8">{header}<ErrorState title="The recipients could not be read" description="So nothing can be sent. The database file 0607 may be missing here." retry={{ href: "/admin/terms-notice" }} /></div>;
  }
  const { version, appliesFrom, recipients, excluded, fingerprint } = plan;
  const late = recipients.filter((r) => r.acceptedLate).length;
  const first = recipients[0];
  const email = buildTermsNoticeEmail({ firstName: first?.firstName ?? null, appliesFrom });
  const stop = currentTermsNoticeStop();
  const day = /^\d{4}-\d{2}-\d{2}$/.test(version) ? longDate(version) : "not set";
  return (
    <div className="flex flex-col gap-8">
      {header}
      <dl className="grid gap-4 text-sm sm:grid-cols-3">
        <Fact label="Version, published on" value={day} />
        <Fact label="Applies to these owners from" value={appliesFrom} />
        <Fact label="Sending" value={stop ? STOP[stop] : "Switched on. You still have to confirm."} />
      </dl>
      <Section title="The email">
        <EmailPreview title="Email about the new Terms" to={first?.email ?? "Nobody"} email={email} />
        <details className="mt-3">
          <summary className="flex min-h-[44px] w-fit cursor-pointer items-center text-sm font-medium text-fg-muted hover:text-fg">Plain text version</summary>
          <pre className="whitespace-pre-wrap rounded-md border border-line bg-surface p-4 font-sans text-sm">{email.text}</pre>
        </details>
        <p className="mt-3 max-w-[65ch] text-sm text-fg-muted">Everybody gets these words. Only the first line differs, and it is in the list below.</p>
      </Section>
      <Section title={`Can get the email (${recipients.length - late})`}>
        <p className="mb-3 max-w-[65ch] text-sm text-fg-muted">One person gets one email, also with several studios or logins. Addresses that differ only after a plus sign, such as jane+a and jane+b, count as one person and only the first address gets it. If they are two people, write to the other one by hand. “Leave out” is saved at once and stays until somebody clears it.</p>
        {recipients.length === 0 ? <EmptyState title="Nobody" description="No owner is left after the exclusions below." /> : (
          <TermsNoticeForm
            shown={fingerprint} version={version} stop={stop}
            people={recipients.map((r) => ({
              id: r.userId, email: r.email, greeting: r.firstName ? `Hi ${r.firstName},` : "Hi,", studios: r.studios.join(", "), looksLikeTest: r.looksLikeTest,
              sameMailbox: r.sameMailbox.join(", "), leftOut: r.leftOut, leftOutAs: r.leftOutAs.join(", "),
              late: r.acceptedLate ? `Accepted Hone's terms ${r.acceptedOn ? `on ${longDate(r.acceptedOn)}` : "on a day Hone did not save"}.` : null, again: isAgain(r), otherDay: r.otherDay ? otherDay(r.otherDay) : null,
              open: canStillGet(r), state: r.earlier ? noticeLabel(r.earlier) : null,
            }))}
          />
        )}
      </Section>
      <Section title={`Left out by Hone (${excluded.length})`}>
        <p className="mb-3 max-w-[65ch] text-sm text-fg-muted">Check this list. A studio from before agreements carries no mark that says it is Hone&apos;s own, so look for those above as well.</p>
        <Excluded rows={excluded} />
      </Section>
    </div>
  );
}

const otherDay = (notice: EarlierNotice) => `Email for the publish day ${longDate(notice.version)}: ${noticeLabel(notice).label}.`;

function Excluded({ rows }: { rows: TermsNoticeExcluded[] }) {
  if (rows.length === 0) return <p className="text-sm">Nobody.</p>;
  return (
    <ul className={LIST}>
      {rows.map((row, index) => (
        <li key={index} className="flex flex-col gap-0.5 px-4 py-3 text-sm">
          <span className="font-medium">{row.studio}{row.email ? <span className="font-normal text-fg-muted">, {row.email}</span> : null}</span>
          <span className="text-fg-muted">{row.reason}</span>
        </li>
      ))}
    </ul>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section><h2 className="mb-3 text-lg font-semibold tracking-tight">{title}</h2>{children}</section>;
}

function Fact({ label, value }: { label: string; value: string }) {
  return <div><dt className="text-fg-muted">{label}</dt><dd className="mt-0.5 font-medium">{value}</dd></div>;
}
