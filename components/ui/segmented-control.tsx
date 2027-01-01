import type { KeyboardEvent, ReactNode } from "react";

import { PendingLink } from "@/components/pending-link";

import { FOCUS_RING, UI_TRANSITION, cx } from "./control-base";

export const SEGMENT_TRACK = "inline-flex max-w-full flex-wrap gap-0.5 rounded-lg bg-surface-sunken p-0.5";

export const SEGMENT_COMPACT = "pointer-fine:min-h-9";

export function segmentClass(selected: boolean, className?: string): string {
  return cx(
    "inline-flex min-h-[44px] items-center justify-center rounded-md px-3 text-center text-sm font-medium",
    FOCUS_RING,
    UI_TRANSITION,
    selected ? "bg-surface text-fg shadow-[0_1px_3px_rgb(23_33_31/0.16)] forced-colors:underline" : "text-fg-muted hover:text-fg active:bg-line",
    className,
  );
}

type Segment<K extends string> = { key: K; label: ReactNode; [data: `data-${string}`]: string | undefined };

type Links<K extends string> = {
  kind: "links";
  current: K | null;
  as?: "nav" | "group";
  currentIs?: "page" | "true";
  pendingLabel?: string;
  items: ReadonlyArray<Segment<K> & { href: string; scroll?: boolean }>;
};
type Buttons<K extends string> = {
  kind: "buttons";
  value: K;
  onChange: (key: K) => void;
  items: ReadonlyArray<Segment<K> & { disabled?: boolean }>;
};
type Tabs<K extends string> = {
  kind: "tabs";
  value: K;
  onChange: (key: K) => void;
  items: ReadonlyArray<Segment<K> & { id: string; controls: string }>;
};

export type SegmentedControlProps<K extends string> = { label: string; className?: string; compact?: boolean; "data-testid"?: string } & (Links<K> | Buttons<K> | Tabs<K>);

const STEP: Record<string, (at: number, count: number) => number> = {
  ArrowRight: (at, count) => (at + 1) % count,
  ArrowLeft: (at, count) => (at - 1 + count) % count,
  Home: () => 0,
  End: (_at, count) => count - 1,
};

export function SegmentedControl<K extends string>(props: SegmentedControlProps<K>) {
  const root = { "aria-label": props.label, "data-testid": props["data-testid"], className: cx(SEGMENT_TRACK, props.className) };
  const segment = (selected: boolean, className?: string) => segmentClass(selected, cx(className, props.compact && SEGMENT_COMPACT));

  if (props.kind === "links") {
    const { as: container = "nav", current, currentIs = "page", pendingLabel = "Loading…", items } = props;
    const links = items.map(({ key, label, ...link }) => (
      <PendingLink key={key} {...link} pendingLabel={pendingLabel} aria-current={key === current ? currentIs : undefined} className={segment(key === current)}>
        {label}
      </PendingLink>
    ));
    return container === "nav" ? <nav {...root}>{links}</nav> : <div {...root} role="group">{links}</div>;
  }

  if (props.kind === "buttons") {
    const { value, onChange, items } = props;
    return (
      <div {...root} role="group">
        {items.map(({ key, label, disabled, ...data }) => (
          <button key={key} {...data} type="button" disabled={disabled} aria-pressed={key === value} onClick={() => onChange(key)} className={segment(key === value, "cursor-pointer disabled:cursor-not-allowed disabled:opacity-50")}>
            {label}
          </button>
        ))}
      </div>
    );
  }

  const { value, onChange, items } = props;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = STEP[event.key];
    if (!step) return;
    event.preventDefault();
    const next = step(items.findIndex((t) => t.key === value), items.length);
    onChange(items[next]!.key);
    event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };
  return (
    <div {...root} role="tablist" onKeyDown={onKeyDown}>
      {items.map(({ key, label, id, controls, ...data }) => (
        <button key={key} {...data} id={id} type="button" role="tab" aria-selected={key === value} aria-controls={controls} tabIndex={key === value ? 0 : -1} onClick={() => onChange(key)} className={segment(key === value, "cursor-pointer")}>
          {label}
        </button>
      ))}
    </div>
  );
}
