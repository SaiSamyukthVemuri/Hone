export type IdentityRefusalKind =
  | "no-active-practitioner"
  | "studio-choice-required"
  | "studio-switched";

export class IdentityRefusalError extends Error {
  readonly kind: IdentityRefusalKind;
  readonly sessionStudioName: string | null;

  constructor(kind: IdentityRefusalKind, message: string, sessionStudioName: string | null = null) {
    super(message);
    this.name = "IdentityRefusalError";
    this.kind = kind;
    this.sessionStudioName = sessionStudioName;
  }
}
