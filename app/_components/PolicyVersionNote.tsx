import { PREVIOUS_POLICY_DATE, PREVIOUS_POLICY_PATHS, policyDates } from "@/lib/legal/policy-dates";
import { P } from "@/app/_components/PolicyLayout";

export function PolicyVersionNote({ name }: { name: "Terms" | "policy" }) {
  const { published, existingAccountsFrom } = policyDates();
  const terms = name === "Terms";
  return (
    <P>
      {terms ? "These Terms were" : "This policy was"} updated on {published}.{" "}
      {terms ? "They apply" : "It applies"} to new accounts from that day. If you or
      your studio had a Hone account before that day, {terms ? "they apply" : "it applies"}{" "}
      to you from {existingAccountsFrom}. Using Hone before then does not change this.
      Until then, the version dated{" "}
      <a className="underline" href={terms ? PREVIOUS_POLICY_PATHS.terms : PREVIOUS_POLICY_PATHS.privacy}>
        {PREVIOUS_POLICY_DATE}
      </a>{" "}
      applies to you. If you agree to this version earlier, because you join a
      studio,{" "}
      {terms
        ? "it covers only that membership. It does not change your other agreements with us."
        : "it covers only the information we collect from then on for that membership. It does not change the rules for information we already hold."}
    </P>
  );
}
