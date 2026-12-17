import { cx } from "./control-base";

export type SpinnerSize = "sm" | "md";

const SIZE: Record<SpinnerSize, string> = {
  sm: "size-4",
  md: "size-5",
};

export function spinnerClasses(size: SpinnerSize = "sm", className?: string): string {
  return cx(
    SIZE[size],
    "animate-spin rounded-full border-2 border-current border-t-transparent",
    "motion-reduce:animate-none motion-reduce:border-t-current",
    className,
  );
}

export type SpinnerProps = {
  size?: SpinnerSize;
  className?: string;
  label?: string;
};

export function Spinner({ size = "sm", className, label }: SpinnerProps) {
  if (label) {
    return (
      <span role="status" className={cx("inline-flex items-center", className)}>
        <span aria-hidden="true" className={spinnerClasses(size)} />
        <span className="sr-only">{label}</span>
      </span>
    );
  }
  return <span aria-hidden="true" className={spinnerClasses(size, className)} />;
}
