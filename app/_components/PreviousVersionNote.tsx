import Link from "next/link";
import { policyDates, PRIVACY_PUBLISHED_ON, refuseLiveDraft } from "@/lib/legal/policy-dates";

export function PreviousVersionNote({ current }: { current: "/terms" | "/privacy" }) {
  return (
    <aside className="rounded-xl border border-[color:var(--color-hairline-strong)] p-4">
      This is an earlier version, kept for reference. The current version is at{" "}
      <a className="underline" href={current}>
        hone.care{current}
      </a>
      .
    </aside>
  );
}

export function EarlierSmsTermsNote() {
  return (
    <aside className="rounded-xl border border-[color:var(--color-hairline-strong)] p-4">
      This is an earlier version of the SMS Terms. If you had a Hone account before {policyDates(PRIVACY_PUBLISHED_ON).published}, it can still
      apply to you until the day named in our email about the newer version. The current version is at{" "}
      <a className="underline" href="/sms-terms">
        hone.care/sms-terms
      </a>
      .
    </aside>
  );
}

export function EarlierPrivacyNote() {
  refuseLiveDraft();
  const { draft, published } = policyDates();
  return (
    <aside className="rounded-xl border border-[color:var(--color-hairline-strong)] p-4">
      {draft ? <strong>Draft, not published. </strong> : null}
      This is an earlier version of Hone&rsquo;s Privacy Policy. It was updated on {published}. If you had a Hone account before{" "}
      {policyDates(PRIVACY_PUBLISHED_ON).published}, it can still apply to you until the day named in our email about the newer version. The current version is at{" "}
      <Link className="underline" href="/privacy">
        hone.care/privacy
      </Link>
      .
    </aside>
  );
}
