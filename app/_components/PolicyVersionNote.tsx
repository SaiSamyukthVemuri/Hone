import { POLICY_PUBLISHED_ON, PREVIOUS_POLICY, PREVIOUS_POLICY_PATHS, policyDates, refuseLiveDraft } from "@/lib/legal/policy-dates";
import { P } from "@/app/_components/PolicyLayout";

export function PolicyVersionNote({ name, version = POLICY_PUBLISHED_ON }: { name: "Terms" | "policy"; version?: string }) {
  refuseLiveDraft(version);
  const { draft, published } = policyDates(version);
  const terms = name === "Terms";
  const previous = (
    <a className="underline" href={terms ? PREVIOUS_POLICY_PATHS.terms : PREVIOUS_POLICY_PATHS.privacy}>
      {PREVIOUS_POLICY}
    </a>
  );
  if (draft) {
    return (
      <aside role="note" className="rounded-xl border-2 border-amber-600 bg-amber-50 p-4 text-ink">
        <strong>Draft, not published.</strong> This text was written on {published} for review and is not in effect.
        Nobody is bound by it. The version of {previous}, is in effect.
      </aside>
    );
  }
  return (
    <P>
      {terms ? "These Terms were" : "This policy was"} updated on {published}.{" "}
      {terms ? "They apply" : "It applies"} to new accounts from that day. If you or
      your studio had a Hone account before that day, {terms ? "they apply" : "it applies"}{" "}
      to you from the day named in the email we send you about this version. That day is at least 30 full days
      after we sent the email. Until then, and if we have not sent you that email, the version of {previous},{" "}
      applies to you. Using Hone does not change this. If you agree to this version earlier, because you buy a new
      subscription or join a studio,{" "}
      {terms
        ? "it covers only that new subscription, or only your own account at that studio. It does not change your other agreements with us. A team member who joins a studio agrees for themselves only. That does not bind the studio or its owner, and does not change what the studio pays or its arrangement with us."
        : "it covers only the information we collect from then on for that new subscription, or for your own account at that studio. It does not change the rules for information we already hold."}
    </P>
  );
}
