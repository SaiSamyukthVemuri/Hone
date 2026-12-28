"use client";
import { useEffect, useRef, useState } from "react";
import { Option, OptionGroup } from "@/components/ui/option";
import { STUDIO_COUNTRY_OPTIONS } from "@/lib/billing/signup-country";

export function StudioCountryChoice({ country = null }: { country?: string | null }) {
  const [chosen, setChosen] = useState(country);
  const group = useRef<HTMLDivElement>(null);
  // Constraint: a browser that goes back may have ticked a choice before this page was ready.
  useEffect(() => {
    const restored = group.current?.querySelector<HTMLInputElement>("input:checked")?.value;
    if (restored) setChosen(restored);
  }, []);
  return (
    <div ref={group} className="grid gap-2">
      <OptionGroup legend="Where is your studio?" className="grid grid-cols-2 gap-2">
        {STUDIO_COUNTRY_OPTIONS.map(({ country: value, label }) => (
          <Option key={value} kind="radio" name="country" value={value} label={label} defaultChecked={country === value} onChange={() => setChosen(value)} required className="px-3 sm:px-4" />
        ))}
      </OptionGroup>
      <p role="status" className="min-h-5 text-sm text-fg-muted">
        {STUDIO_COUNTRY_OPTIONS.find((option) => option.country === chosen)?.money}
      </p>
      {chosen === "US" && (
        <p className="text-sm text-fg-muted">
          Hone does not sign HIPAA business associate agreements. Do not subscribe if your studio needs one from its software.
        </p>
      )}
    </div>
  );
}
