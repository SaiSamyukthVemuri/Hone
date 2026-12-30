import { localTimeString } from "@/lib/booking/tz";

function getGreetingForHour(hour: number): string {
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

function cleanDisplayName(name: string | null | undefined): string | null {
  if (!name) return null;
  const trimmed = name.trim();
  if (!trimmed) return null;
  if (trimmed.includes("@")) return null;
  return trimmed;
}

export function DashboardGreeting({
  displayName,
  now,
  timezone,
}: {
  displayName: string | null;
  now: Date;
  timezone: string;
}) {
  const hour = Number(localTimeString(now, timezone).slice(0, 2));
  const greeting = getGreetingForHour(hour);
  const name = cleanDisplayName(displayName);

  return (
    <p className="text-sm text-neutral-600 dark:text-neutral-400">
      {name ? `${greeting}, ${name}` : greeting}
    </p>
  );
}
