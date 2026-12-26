"use client";

import { useEffect, useState } from "react";
import { useStudioZone } from "@/components/studio-clock";
import { formatInZone, onStudioClock, zoneLabel, type ZonedFormat } from "@/lib/booking/tz";
import { isUsableTimeZone } from "@/lib/desk/time";

type Format = "datetime" | "date" | "time" | "weekday-date";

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

const MAX_LABEL_FORMATTERS = 5;

function createLabelBatch(timeZone: string, format: Format) {
  const cache = new Map<string, Intl.DateTimeFormat>();
  function formatter(locale: string | undefined, options: Intl.DateTimeFormatOptions) {
    const key = JSON.stringify([locale, options]);
    const cached = cache.get(key);
    if (cached) return cached;
    const created = new Intl.DateTimeFormat(locale, options);
    if (cache.size < MAX_LABEL_FORMATTERS) cache.set(key, created);
    return created;
  }
  return { timeZone, format, DateTimeFormat: Intl.DateTimeFormat, formatter };
}

let batch: ReturnType<typeof createLabelBatch> | undefined;

function labelFormatter(timeZone: string, format: Format) {
  if (batch?.timeZone === timeZone && batch.format === format && batch.DateTimeFormat === Intl.DateTimeFormat) {
    return batch.formatter;
  }
  if (!isUsableTimeZone(timeZone)) return null;
  if (!batch) queueMicrotask(() => { batch = undefined; });
  batch = createLabelBatch(timeZone, format);
  return batch.formatter;
}

function namedZoneText(at: Date, format: Format, timeZone: string): string {
  const withTime = format === "datetime" || format === "time";
  const formatter = Number.isNaN(at.getTime()) ? null : labelFormatter(timeZone, format);
  if (!formatter) {
    return at.toLocaleString([], withTime ? { ...optionsFor(format), timeZoneName: "short" } : optionsFor(format));
  }
  const { at: local, zone } = onStudioClock(at, timeZone);
  const text = formatter(undefined, { ...optionsFor(format), timeZone: zone }).format(local);
  return withTime ? `${text} ${zoneLabel(at, timeZone, formatter)}` : text;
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