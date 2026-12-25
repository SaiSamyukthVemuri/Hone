"use client";

import { useEffect, useState } from "react";
import { useStudioZone } from "@/components/studio-clock";
import { formatInZone, zoneLabel, type ZonedFormat } from "@/lib/booking/tz";
import { isUsableTimeZone } from "@/lib/desk/time";

type Format = "datetime" | "date" | "time" | "weekday-date" | "visit";

type Props = {
  iso: string;
  format?: Format;
  className?: string;
  timeZone?: string;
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
    case "visit":
      return { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" };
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

function namedZoneText(at: Date, format: Format, timeZone: string): string {
  const withTime = format === "datetime" || format === "time" || format === "visit";
  if (Number.isNaN(at.getTime()) || !isUsableTimeZone(timeZone)) {
    return at.toLocaleString([], withTime ? { ...optionsFor(format), timeZoneName: "short" } : optionsFor(format));
  }
  const text = formatInZone(at, timeZone, undefined, optionsFor(format));
  return withTime ? `${text} ${zoneLabel(at, timeZone)}` : text;
}

export function FormattedDateTime({ iso, format = "datetime", className, timeZone, clock = "studio" }: Props) {
  const studioZone = useStudioZone();
  const zone = clock === "studio" ? studioZone : null;
  const [text, setText] = useState("");

  useEffect(() => {
    if (!iso) {
      setText("");
      return;
    }
    const at = new Date(iso);
    setText(timeZone ? namedZoneText(at, format, timeZone) : textOf(at, format, zone));
  }, [iso, format, timeZone, zone]);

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