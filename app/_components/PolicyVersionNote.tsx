import { POLICY_PUBLISHED_ON, PREVIOUS_POLICY_DATE, PREVIOUS_POLICY_PATHS, policyDates, refuseLiveDraft } from "@/lib/legal/policy-dates";
import { P } from "@/app/_components/PolicyLayout";

export function PolicyVersionNote({ name, version = POLICY_PUBLISHED_ON }: { name: "Terms" | "policy"; version?: string }) {
  refuseLiveDraft(version);
  const { draft, published, existingAccountsFrom } = policyDates(version);
  const terms = name === "Terms";
  const previous = (
    <a className="underline" href={terms ? PREVIOUS_POLICY_PATHS.terms : PREVIOUS_POLICY_PATHS.privacy}>
      {PREVIOUS_POLICY_DATE}
    </a>
  );
  if (draft) {
    return (
      <aside role="note" className="rounded-xl border-2 border-amber-600 bg-amber-50 p-4 text-ink">
        <strong>Draft, not published.</strong> This text was written on {published} for review and is not in effect.
        Nobody is bound by it. The version dated {previous} is in effect.
      </aside>
    );
  }
  return (
    <P>
      {terms ? "These Terms were" : "This policy was"} updated on {published}.{" "}
      {terms ? "They apply" : "It applies"} to new accounts from that day. If you or
      your studio had a Hone account before that day, {terms ? "they apply" : "it applies"}{" "}
      to you from {existingAccountsFrom}. Using Hone before then does not change this.
      Until then, the version dated {previous} applies to you. If you agree to this version earlier, because you buy a new
      subscription or join a studio,{" "}
      {terms
        ? "it covers only that new subscription or that membership. It does not change your other agreements with us."
        : "it covers only the information we collect from then on for that new subscription or that membership. It does not change the rules for information we already hold."}
    </P>
  );
}
