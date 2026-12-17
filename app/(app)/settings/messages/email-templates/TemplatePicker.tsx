"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { fieldControlClass } from "@/components/ui/field";
import { TEMPLATE_KEYS, TEMPLATES, type TemplateKey } from "@/lib/email/render/registry";

const GROUPS = ["Booking", "Waitlist", "Payments", "Forms", "Portal"] as const;

export function TemplatePicker({ value, path, locked }: { value: TemplateKey; path: string; locked: boolean }) {
  const router = useRouter();
  const [, start] = useTransition();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="email-template-picker" className="text-sm font-semibold text-fg">Email</label>
      <select
        id="email-template-picker"
        className={fieldControlClass()}
        value={value}
        disabled={locked}
        aria-describedby="email-template-picker-note"
        onChange={(e) => start(() => router.push(`${path}?template=${e.target.value}`))}
      >
        {GROUPS.map((g) => (
          <optgroup key={g} label={g}>
            {TEMPLATE_KEYS.filter((k) => TEMPLATES[k].group === g).map((k) => (
              <option key={k} value={k}>{TEMPLATES[k].notSentYet ? `${TEMPLATES[k].label} (not sent yet)` : TEMPLATES[k].label}</option>
            ))}
          </optgroup>
        ))}
      </select>
      <p id="email-template-picker-note" className="text-xs text-fg-muted">
        {locked ? "Save or discard your changes to switch emails." : TEMPLATES[value].description}
      </p>
    </div>
  );
}
