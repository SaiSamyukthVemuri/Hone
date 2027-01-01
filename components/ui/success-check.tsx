import { cx } from "./control-base";

export type SuccessCheckSize = "sm" | "md" | "lg";

const SIZE: Record<SuccessCheckSize, string> = {
  sm: "size-4",
  md: "size-5",
  lg: "size-6",
};

export function SuccessCheck({
  size = "sm",
  still = false,
  className,
}: {
  size?: SuccessCheckSize;
  still?: boolean;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cx("inline-block shrink-0 text-data-positive", SIZE[size], className)}
    >
      <path d="M3.5 8.5 6.5 11.5 12.5 5" pathLength={1} className={still ? undefined : "hone-check-draw"} />
    </svg>
  );
}
