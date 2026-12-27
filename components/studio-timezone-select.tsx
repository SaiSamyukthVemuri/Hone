"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { browserTimezone as readBrowserTimezone } from "@/lib/studios/browser-timezone";
import { describeTimezoneChange, matchListedTimezone } from "@/lib/studios/studio-timezone";
import { filterTimezoneOptions, type TimezoneOption } from "@/lib/studios/timezone-labels";

type Props = {
  id: string;
  name: string;
  options: TimezoneOption[];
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
    if (!suggestBrowserTimezone) { setSuggestion(null); return; }
    const browser = readBrowserTimezone();
    const listed = browser ? matchListedTimezone(browser, options.map((o) => o.value)) : null;
    setSuggestion(browser && listed ? { browser, listed } : null);
  }, [options, suggestBrowserTimezone]);

  useEffect(() => {
    if (!announce.current) return;
    announce.current = false;
    select.current?.dispatchEvent(new Event("change", { bubbles: true }));
  }, [value]);

  const matches = useMemo(() => filterTimezoneOptions(options, query), [options, query]);
  const chosen = useMemo(() => options.find((o) => o.value === value) ?? null, [options, value]);
  const listed = useMemo(
    () => (chosen && !matches.includes(chosen) ? [chosen, ...matches] : matches),
    [chosen, matches],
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
        {listed.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label} ({o.value})
          </option>
        ))}
      </select>
      <p role="status" aria-live="polite" data-timezone-search-status className="text-xs text-muted-foreground">
        {matches.length === 0 ? `No timezone matches \u201c${query.trim()}\u201d.` : ""}
      </p>
      {chosen ? (
        <p className="text-xs text-muted-foreground">
          Selected: {chosen.label} ({chosen.value})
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
      <p role="status" aria-live="polite" aria-atomic="true" data-timezone-change-status
        className="text-xs text-amber-800 dark:text-amber-300">
        {changeNotice}
      </p>
    </div>
  );
}
