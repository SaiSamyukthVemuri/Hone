"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { browserTimezone as readBrowserTimezone } from "@/lib/studios/browser-timezone";
import { describeTimezoneChange, matchListedTimezone } from "@/lib/studios/studio-timezone";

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
  const [suggestion, setSuggestion] = useState<{ browser: string; listed: string } | null>(null);
  const select = useRef<HTMLSelectElement>(null);
  const announce = useRef(false);

  useEffect(() => {
    if (!suggestBrowserTimezone) return;
    const browser = readBrowserTimezone();
    const listed = browser ? matchListedTimezone(browser, options) : null;
    if (browser && listed) setSuggestion({ browser, listed });
  }, [options, suggestBrowserTimezone]);

  useEffect(() => {
    if (!announce.current) return;
    announce.current = false;
    select.current?.dispatchEvent(new Event("change", { bubbles: true }));
  }, [value]);

  const changeNotice = useMemo(
    () => (current && value && value !== current ? describeTimezoneChange(current, value, new Date()) : null),
    [current, value],
  );

  return (
    <div className="flex flex-col gap-1.5">
      <select
        ref={select}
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
      {suggestion && suggestion.listed !== value ? (
        <Button
          type="button"
          variant="quiet"
          size="sm"
          className="self-start"
          onClick={() => {
            announce.current = true;
            setValue(suggestion.listed);
          }}
        >
          Use this browser&rsquo;s timezone: {suggestion.browser}
          {suggestion.listed !== suggestion.browser ? ` (listed as ${suggestion.listed})` : null}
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
