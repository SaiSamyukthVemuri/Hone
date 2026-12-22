import { useId, type ChangeEventHandler, type ReactNode } from "react";

import { UI_TRANSITION, cx } from "./control-base";

export type OptionProps = {
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  disabledReason?: ReactNode;
  size?: "card" | "chip";
  className?: string;
  "aria-describedby"?: string;
  "data-testid"?: string;
} & (
  | { kind: "radio"; name: string; value: string; checked?: boolean; defaultChecked?: boolean; onChange?: ChangeEventHandler<HTMLInputElement>; required?: boolean }
  | { kind: "button"; selected: boolean; onClick: () => void }
);

const SIZE = {
  card: "flex w-full items-start gap-3 rounded-lg px-4 py-3",
  chip: "inline-flex items-center gap-2 rounded-full px-3 pointer-fine:min-h-9",
} as const;

const SHAPE = cx("group/option relative min-h-[44px] border border-line-strong bg-surface text-left text-sm text-fg", UI_TRANSITION);
const OPEN = "cursor-pointer hover:border-neutral-400 active:bg-surface-sunken";
const CLOSED = "cursor-not-allowed bg-surface-sunken text-fg-muted";
const CHOSEN = {
  radio: "has-checked:border-fg has-checked:shadow-[inset_0_0_0_1px_var(--color-fg)]",
  button: "aria-pressed:border-fg aria-pressed:shadow-[inset_0_0_0_1px_var(--color-fg)]",
} as const;
const FOCUS = {
  radio: "has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus-ring",
  button: "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
} as const;
const MARK = cx(
  "flex size-5 shrink-0 items-center justify-center rounded-full border border-neutral-400 bg-surface text-on-accent",
  "group-has-checked/option:border-accent group-has-checked/option:bg-accent group-aria-pressed/option:border-accent group-aria-pressed/option:bg-accent",
  UI_TRANSITION,
);

export function Option(props: OptionProps) {
  const { label, description, disabledReason, size = "card", className } = props;
  const id = useId();
  const closed = Boolean(props.disabled || disabledReason);
  const about = [description ? `${id}-description` : "", disabledReason ? `${id}-reason` : "", props["aria-describedby"]].filter(Boolean).join(" ") || undefined;
  const box = cx(SHAPE, SIZE[size], closed ? CLOSED : OPEN, CHOSEN[props.kind], FOCUS[props.kind], className);
  const body = (
    <>
      <span aria-hidden="true" className={MARK}>
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={cx("size-3.5 opacity-0 group-has-checked/option:opacity-100 group-aria-pressed/option:opacity-100", UI_TRANSITION)}>
          <path d="M3.5 8.5 6.5 11.5 12.5 5" />
        </svg>
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span id={`${id}-label`} className="font-medium">{label}</span>
        {description ? <span id={`${id}-description`} className="text-xs text-fg-muted">{description}</span> : null}
        {disabledReason ? <span id={`${id}-reason`} className="text-xs text-fg-muted">{disabledReason}</span> : null}
      </span>
    </>
  );
  if (props.kind === "button") {
    return (
      <button type="button" disabled={closed} aria-pressed={props.selected} aria-labelledby={`${id}-label`} aria-describedby={about} onClick={props.onClick} data-testid={props["data-testid"]} className={box}>
        {body}
      </button>
    );
  }
  const { name, value, checked, defaultChecked, onChange, required } = props;
  return (
    <label className={box}>
      <input type="radio" {...{ name, value, checked, defaultChecked, onChange, required }} disabled={closed} aria-labelledby={`${id}-label`} aria-describedby={about} data-testid={props["data-testid"]} className="absolute -inset-px z-10 m-0 size-[calc(100%+2px)] cursor-[inherit] appearance-none opacity-0" />
      {body}
    </label>
  );
}

export function OptionGroup({ legend, hideLegend = false, disabled, children, className }: { legend: ReactNode; hideLegend?: boolean; disabled?: boolean; children: ReactNode; className?: string }) {
  return (
    <fieldset disabled={disabled} className={cx("min-w-0", UI_TRANSITION, disabled && "opacity-60")}>
      <legend className={hideLegend ? "sr-only" : "pb-2 text-sm font-medium text-fg"}>{legend}</legend>
      <div className={className ?? "grid gap-2 sm:grid-cols-2"}>{children}</div>
    </fieldset>
  );
}
