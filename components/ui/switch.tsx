import { useId, type InputHTMLAttributes, type MouseEvent, type ReactNode } from "react";

import { FOCUS_RING, UI_TRANSITION, cx } from "./control-base";

const SWITCH = cx(
  "relative inline-block h-6 w-10 shrink-0 cursor-pointer appearance-none rounded-full border border-neutral-400 bg-surface-sunken align-middle",
  "before:absolute before:left-[3px] before:top-1/2 before:size-4 before:-translate-y-1/2 before:rounded-full before:bg-neutral-400 before:content-['']",
  "before:transition-[translate,background-color] before:duration-(--hone-duration-ui) before:ease-out motion-reduce:before:duration-[1ms]",
  "after:absolute after:-inset-x-1 after:-inset-y-[11px] after:content-['']",
  "checked:border-accent checked:bg-accent checked:before:translate-x-4 checked:before:bg-on-accent",
  "disabled:cursor-not-allowed disabled:opacity-50 aria-busy:cursor-progress aria-busy:before:animate-pulse motion-reduce:aria-busy:before:animate-none",
  "forced-colors:appearance-auto forced-colors:before:hidden",
  FOCUS_RING,
  UI_TRANSITION,
);

// Constraint: React keeps the toggled value, so without the reset the next real press is lost.
function ignorePress(event: MouseEvent<HTMLInputElement>) {
  event.preventDefault();
  event.currentTarget.checked = !event.currentTarget.checked;
}

export type SwitchProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "role" | "size" | "className"> & { pending?: boolean; className?: string };

export function Switch({ pending = false, className, onClick, onChange, ...rest }: SwitchProps) {
  return (
    <input
      {...rest}
      {...(pending ? { "aria-busy": true, "aria-disabled": true, onClick: ignorePress, onChange: () => undefined } : { onClick, onChange })}
      type="checkbox"
      role="switch"
      className={cx(SWITCH, className)}
    />
  );
}

export function SwitchRow({ label, description, className, ...rest }: SwitchProps & { label: ReactNode; description?: ReactNode }) {
  const id = useId();
  return (
    <label className={cx("flex min-h-[44px] items-center justify-between gap-4 py-2 has-disabled:cursor-not-allowed", rest.disabled ? "" : "cursor-pointer", className)}>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span id={`${id}-label`} className="text-sm font-medium text-fg">{label}</span>
        {description ? <span id={`${id}-description`} className="text-xs text-fg-muted">{description}</span> : null}
      </span>
      <Switch {...rest} aria-labelledby={`${id}-label`} aria-describedby={description ? `${id}-description` : undefined} />
    </label>
  );
}
