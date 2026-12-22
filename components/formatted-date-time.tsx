"use client";

import { useEffect, useState } from "react";

type Format = "datetime" | "date" | "time" | "weekday-date" | "visit";

type Props = {
  iso: string;
  format?: Format;
  className?: string;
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

export function FormattedDateTime({ iso, format = "datetime", className }: Props) {
  const [text, setText] = useState("");

  useEffect(() => {
    if (!iso) {
      setText("");
      return;
    }
    setText(new Date(iso).toLocaleString([], optionsFor(format)));
  }, [iso, format]);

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
