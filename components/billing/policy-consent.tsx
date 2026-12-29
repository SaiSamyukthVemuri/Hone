import { POLICY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { COMMERCIAL_AGREEMENT } from "@/lib/subscriptions/policy-consent";

const LINKS: Record<string, string> = { "Terms of Service": "/terms", "Privacy Policy": "/privacy" };

export function PolicyConsentCheckbox() {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" name="consent" value={POLICY_PUBLISHED_ON} required className="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        {COMMERCIAL_AGREEMENT.split(/(Terms of Service|Privacy Policy)/).map((part) =>
          LINKS[part] ? (
            <a key={part} href={LINKS[part]} className="underline" target="_blank" rel="noreferrer">
              {part}
            </a>
          ) : (
            part
          ),
        )}
      </span>
    </label>
  );
}
