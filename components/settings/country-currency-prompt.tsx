import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClasses } from "@/components/ui/button";
import { COUNTRY_CURRENCY_PATH } from "@/lib/billing/studio-country";

export function CountryCurrencyPrompt({ children }: { children: ReactNode }) {
  return (
    <div data-testid="country-currency-prompt" className="flex flex-col items-start gap-3 rounded-lg border border-line bg-surface p-4 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-sm text-fg">{children}</p>
      <Link href={COUNTRY_CURRENCY_PATH} className={buttonClasses({ variant: "secondary", size: "sm", className: "inline-flex shrink-0 items-center" })}>
        Set country &amp; currency
      </Link>
    </div>
  );
}
