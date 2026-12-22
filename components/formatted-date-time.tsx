"use client";

import { useEffect, useState } from "react";
import { useStudioZone } from "@/components/studio-clock";
import { formatInZone, type ZonedFormat } from "@/lib/booking/tz";

type Format = "datetime" | "date" | "time" | "weekday-date";

type Props = {
  iso: string;
  format?: Format;
  className?: string;
  clock?: "studio" | "device";
};

function optionsFor(format: Format): ZonedFormat {
  switch (format) {
    case "date":
      return { month: "short", day: "numeric", year: "numeric" };
    case "time":
      return { hour: "numeric", minute: "2-digit" };
    case "weekday-date":
      return { weekday: "long", month: "long", day: "numeric" };
    default:
      return {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      };
  }
}

function textOf(at: Date, format: Format, zone: string | null): string {
  if (zone === null || Number.isNaN(at.getTime())) return at.toLocaleString([], optionsFor(format));
  return formatInZone(at, zone, undefined, optionsFor(format));
}

export function FormattedDateTime({ iso, format = "datetime", className, clock = "studio" }: Props) {
  const studioZone = useStudioZone();
  const zone = clock === "studio" ? studioZone : null;
  const [text, setText] = useState("");

  useEffect(() => {
    if (!iso) {
      setText("");
      return;
    }
    setText(textOf(new Date(iso), format, zone));
  }, [iso, format, zone]);

  return (
    <span className={className} suppressHydrationWarning>
      {text}
    </span>
  );
}

export function FormattedToday({
  format = "weekday-date",
  className,
}: {
  format?: Format;
  className?: string;
}) {
  const zone = useStudioZone();
  const [text, setText] = useState("");

  useEffect(() => {
    setText(textOf(new Date(), format, zone));
  }, [format, zone]);

  return (
    <span className={className} suppressHydrationWarning>
      {text}
    </span>
  );
}