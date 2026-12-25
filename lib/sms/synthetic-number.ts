// Security: a fictional 555 number for the shared sender; undefined on every build but synthetic Kappa.
export function syntheticSharedSender(): string | undefined {
  return process.env.KAPPA_OWNER_ACCEPTANCE === "true" ? "+14165550100" : undefined;
}
