"use client";

import { useEffect, useState } from "react";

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
}: {
  displayName: string | null;
}) {
  const [greeting, setGreeting] = useState<string | null>(null);

  useEffect(() => {
    const hour = new Date().getHours();
    const base = getGreetingForHour(hour);
    const name = cleanDisplayName(displayName);
    setGreeting(name ? `${base}, ${name}` : base);
  }, [displayName]);

  if (!greeting) return null;

  return (
    <p className="text-sm text-neutral-600 dark:text-neutral-400">
      {greeting}
    </p>
  );
}
