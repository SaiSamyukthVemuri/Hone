export function formatBillingDate(seconds: number, timeZone: string | null | undefined): string {
  return new Date(seconds * 1000).toLocaleDateString("en-US", { timeZone: timeZone || "UTC", dateStyle: "long" });
}

export function formatBillingDeadline(deadline: string | Date, timeZone: string | null | undefined): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timeZone || "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(deadline));
}
