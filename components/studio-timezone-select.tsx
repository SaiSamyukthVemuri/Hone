"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { describeTimezoneChange } from "@/lib/studios/studio-timezone";

type Props = {
  id: string;
  name: string;
  options: string[];
  current: string | null;
  suggestBrowserTimezone: boolean;
  className?: string;
};

export function StudioTimezoneSelect({ id, name, options, current, suggestBrowserTimezone, className }: Props) {
  const [value, setValue] = useState(current ?? "");
  const [browserTimezone, setBrowserTimezone] = useState<string | null>(null);

  useEffect(() => {
    if (!suggestBrowserTimezone) return;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && options.includes(tz)) setBrowserTimezone(tz);
  }, [options, suggestBrowserTimezone]);

  const changeNotice = useMemo(
    () => (current && value && value !== current ? describeTimezoneChange(current, value, new Date()) : null),
    [current, value],
  );

  return (
    <div className="flex flex-col gap-1.5">
      <select
        id={id}
        name={name}
        required
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className={className}
      >
        {current ? null : (
          <option value="" disabled>
            Choose a timezone
          </option>
        )}
        {options.map((tz) => (
          <option key={tz} value={tz}>
            {tz}
          </option>
        ))}
      </select>
      {browserTimezone && browserTimezone !== value ? (
        <Button type="button" variant="quiet" size="sm" className="self-start" onClick={() => setValue(browserTimezone)}>
          Use this browser&rsquo;s timezone: {browserTimezone}
        </Button>
      ) : null}
      {changeNotice ? (
        <p role="status" className="text-xs text-amber-800 dark:text-amber-300">
          {changeNotice}
        </p>
      ) : null}
    </div>
  );
}
