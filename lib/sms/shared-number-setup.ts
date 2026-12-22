export type SharedNumberState =
  | { kind: "not_requested" }
  | { kind: "awaiting_approval"; requestedAt: string }
  | { kind: "declined"; reason: string | null }
  | { kind: "approved" }
  | { kind: "unreadable" };
