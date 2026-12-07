export type ProfileTab =
  | "overview"
  | "sessions"
  | "photos"
  | "health"
  | "messages"
  | "notes"
  | "billing";

export function isProfileTab(value: string | null | undefined): value is ProfileTab {
  return (
    value === "overview" ||
    value === "sessions" ||
    value === "photos" ||
    value === "health" ||
    value === "messages" ||
    value === "notes" ||
    value === "billing"
  );
}
