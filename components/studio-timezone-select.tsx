"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { browserTimezone as readBrowserTimezone } from "@/lib/studios/browser-timezone";
import { describeTimezoneChange, matchListedTimezone } from "@/lib/studios/studio-timezone";
import { filterTimezones, timezoneLabel } from "@/lib/studios/timezone-labels";

type Props = {
  id: string;
  name: string;
  options: string[];
  current: string | null;
  suggestBrowserTimezone?: boolean;
  className?: string;
};

export function StudioTimezoneSelect({ id, name, options, current, suggestBrowserTimezone = false, className }: Props) {
  const [value, setValue] = useState(current ?? "");
  const [query, setQuery] = useState("");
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

  const matches = useMemo(() => filterTimezones(options, query), [options, query]);
  const listed = useMemo(
    () => (value && !matches.includes(value) && options.includes(value) ? [value, ...matches] : matches),
    [matches, options, value],
  );

  const changeNotice = useMemo(
    () => (current && value && value !== current ? describeTimezoneChange(current, value, new Date()) : null),
    [current, value],
  );

  return (
    <div className="flex flex-col gap-1.5">
      <input
        type="search"
        id={`${id}-search`}
        aria-label="Search timezones"
        aria-controls={id}
        placeholder="Search by city, zone, region or abbreviation"
        autoComplete="off"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.preventDefault();
        }}
        className={className}
      />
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
            {matches.length === options.length ? "Choose a timezone" : `Choose from ${matches.length} matching`}
          </option>
        )}
        {listed.map((tz) => (
          <option key={tz} value={tz}>
            {timezoneLabel(tz)} ({tz})
          </option>
        ))}
      </select>
      {matches.length === 0 ? (
        <p role="status" className="text-xs text-muted-foreground">
          No timezone matches &ldquo;{query.trim()}&rdquo;.
        </p>
      ) : null}
      {value ? (
        <p className="text-xs text-muted-foreground">
          Selected: {timezoneLabel(value)} ({value})
        </p>
      ) : null}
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
