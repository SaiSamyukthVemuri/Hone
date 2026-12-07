import type { ButtonHTMLAttributes } from "react";

import {
  CONTROL_COMPACT_FINE_POINTER,
  CONTROL_DISABLED,
  CONTROL_MIN_TOUCH,
  LEAF_CONTROL_PRESS,
  FOCUS_RING,
  cx,
} from "./control-base";
import { Spinner } from "./spinner";

export type ButtonVariant = "primary" | "secondary" | "quiet" | "danger";
export type ButtonSize = "sm" | "md";

// A DISABLED (or pending) button must not react: every variant restores its RESTING fill under `disabled:hover:` / `disabled:active:`, because CONTROL_DISABLED only dims
// the control and the hover and pressed fills below would otherwise still paint on it.
const VARIANT: Record<ButtonVariant, string> = {
  primary:
    "bg-accent text-on-accent hover:bg-accent-hover active:bg-accent-active disabled:hover:bg-accent disabled:active:bg-accent",
  secondary:
    "border border-line-strong bg-surface text-fg hover:bg-surface-sunken active:bg-line disabled:hover:bg-surface disabled:active:bg-surface",
  quiet:
    "text-fg-muted hover:bg-surface-sunken hover:text-fg active:bg-line active:text-fg disabled:hover:bg-transparent disabled:hover:text-fg-muted disabled:active:bg-transparent disabled:active:text-fg-muted",
  danger:
    "bg-danger-solid text-on-accent hover:bg-danger-solid-hover active:bg-danger-solid-active disabled:hover:bg-danger-solid disabled:active:bg-danger-solid",
};

const SIZE: Record<ButtonSize, string> = {
  sm: cx("px-3 text-xs", CONTROL_COMPACT_FINE_POINTER),
  md: "px-4 text-sm",
};

export function buttonClasses(options?: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  className?: string;
}): string {
  const {
    variant = "secondary",
    size = "md",
    fullWidth = false,
    className,
  } = options ?? {};
  return cx(
    CONTROL_MIN_TOUCH,
    "relative cursor-pointer rounded-md font-medium",
    // The TACTILE press, opted into deliberately. Button satisfies the leaf
    // contract LEAF_CONTROL_PRESS documents: it is `relative` above, and its
    // only positioned descendant is the pending mark, which is `absolute
    // inset-0` INSIDE it and therefore already resolves against this element.
    // It carries PRESS_TRANSITION itself, so the marker is not emitted twice.
    LEAF_CONTROL_PRESS,
    FOCUS_RING,
    CONTROL_DISABLED,
    SIZE[size],
    VARIANT[variant],
    fullWidth && "w-full",
    className,
  );
}

export type ButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "className"
> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  /**
   * In-flight state for a server action or transition. Disables the control
   * (so a consequential action cannot be double-submitted), marks it
   * `aria-busy`, and swaps the label when `busyLabel` is supplied — which is
   * the behaviour 57 hand-rolled `{pending ? "Saving…" : "Save"}` ternaries
   * across 47 files currently each re-implement.
   */
  pending?: boolean;
  busyLabel?: string;
  className?: string;
};

export function Button({
  variant = "secondary",
  size = "md",
  fullWidth,
  pending = false,
  busyLabel,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      data-pending={pending ? "true" : undefined}
      className={buttonClasses({ variant, size, fullWidth, className })}
    >
      {pending && busyLabel ? (
        busyLabel
      ) : pending ? (
        <>
          {/* NOT aria-hidden. The first draft of UI-R01 put aria-hidden="true"
              here and it contradicted the sentence directly above it: hiding
              the label collapses the button's ACCESSIBLE NAME to empty for
              exactly the duration it is busy, so a screen-reader user is told
              "busy" about a control that no longer says what it is.

              This is the trap pending-link.tsx already documents — it chose
              `opacity-0` over `visibility:hidden` for this precise reason, and
              adding aria-hidden re-created the defect that choice avoided.
              opacity-0 alone keeps BOTH the box and the name. */}
          <span className="opacity-0">
            {children}
          </span>
          <span
            data-pending-mark="true"
            className="pointer-events-none absolute inset-0 m-auto flex items-center justify-center"
          >
            <Spinner size={size === "sm" ? "sm" : "md"} />
          </span>
        </>
      ) : (
        children
      )}
    </button>
  );
}
