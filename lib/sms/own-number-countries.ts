import type { SetupPath } from "./setup-consent";

type OwnNumberPath = Exclude<SetupPath, "shared">;

// Constraint: a US studio's own number is toll-free; a Canadian one is offered only once Hone switches it on.
export function ownNumberPath(country: string | null, env: Readonly<Record<string, string | undefined>> = process.env): OwnNumberPath | null {
  if (country === "US") return "toll_free";
  return country === "CA" && env.HONE_SMS_CANADIAN_OWN_NUMBERS === "true" ? "dedicated" : null;
}
