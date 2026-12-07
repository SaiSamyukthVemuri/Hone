export const MINI_PICK_EVENT = "hone:calendar-mini-pick";

export function announceMiniPick(date: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<string>(MINI_PICK_EVENT, { detail: date }));
}
