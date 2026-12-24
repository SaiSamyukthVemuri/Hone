"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { fieldControlClass } from "@/components/ui/field";
import { TEMPLATE_GROUPS, TEMPLATE_KEYS, TEMPLATES, templateDesignIsUsed, type TemplateKey } from "@/lib/email/render/registry";

const GROUPS = TEMPLATE_GROUPS.map((group) => ({ group, keys: TEMPLATE_KEYS.filter((k) => TEMPLATES[k].group === group) })).filter((g) => g.keys.length > 0);

function optionLabel(key: TemplateKey): string {
  const { label, notSentYet } = TEMPLATES[key];
  if (notSentYet) return `${label} (not sent yet)`;
  return templateDesignIsUsed(key) ? label : `${label} (design not used yet)`;
}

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
        {GROUPS.map(({ group, keys }) => (
          <optgroup key={group} label={group}>
            {keys.map((k) => (
              <option key={k} value={k}>{optionLabel(k)}</option>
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
