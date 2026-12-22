"use client";

import { useEffect, useState } from "react";

type Format = "datetime" | "date" | "time" | "weekday-date" | "visit";

type Props = {
  iso: string;
  format?: Format;
  className?: string;
  timeZone?: string;
};

function optionsFor(format: Format): Intl.DateTimeFormatOptions {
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

function formatInZone(iso: string, format: Format, timeZone: string | undefined): string {
  const date = new Date(iso);
  if (!timeZone) return date.toLocaleString([], optionsFor(format));
  const options: Intl.DateTimeFormatOptions =
    format === "datetime" || format === "time" || format === "visit" ? { ...optionsFor(format), timeZoneName: "short" } : optionsFor(format);
  try {
    return date.toLocaleString([], { ...options, timeZone });
  } catch {
    return date.toLocaleString([], options);
  }
}

export function FormattedDateTime({ iso, format = "datetime", className, timeZone }: Props) {
  const [text, setText] = useState("");

  useEffect(() => {
    if (!iso) {
      setText("");
      return;
    }
    setText(formatInZone(iso, format, timeZone));
  }, [iso, format, timeZone]);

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
  const [text, setText] = useState("");

  useEffect(() => {
    setText(new Date().toLocaleString([], optionsFor(format)));
  }, [format]);

  return (
    <span className={className} suppressHydrationWarning>
      {text}
    </span>
  );
}
