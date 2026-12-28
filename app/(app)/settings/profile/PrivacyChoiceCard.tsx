"use client";

import { GPC_NOTE } from "@/app/_components/PrivacyNotice";
import { SwitchRow } from "@/components/ui/switch";
import { saveBrowserChoice } from "@/lib/tracking-consent/browser-choice";
import { useBrowserConsent } from "@/lib/tracking-consent/use-browser-consent";

export function PrivacyChoiceCard() {
  const consent = useBrowserConsent();
  const blocked = consent === "blocked_by_browser";
  return (
    <section aria-labelledby="privacy-choice" className="flex flex-col gap-1 rounded-lg border border-line p-5">
      <h3 id="privacy-choice" className="scroll-mt-24 text-base font-medium">Privacy</h3>
      <SwitchRow
        label="Share usage analytics"
        description={blocked ? GPC_NOTE : "Helps us improve Hone. Never includes client records. Applies to this browser."}
        checked={consent === "analytics"}
        disabled={blocked || consent === "loading"}
        onChange={(e) => saveBrowserChoice(e.currentTarget.checked ? ["analytics"] : [])}
      />
    </section>
  );
}
