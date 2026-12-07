export type IdentityRefusalKind =
  | "no-active-practitioner"
  | "studio-choice-required";

export class IdentityRefusalError extends Error {
  readonly kind: IdentityRefusalKind;

  constructor(kind: IdentityRefusalKind, message: string) {
    super(message);
    this.name = "IdentityRefusalError";
    this.kind = kind;
  }
}
