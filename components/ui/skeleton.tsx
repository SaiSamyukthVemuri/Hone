import { cx } from "./control-base";

type Props = {
  className?: string;
};

export function Skeleton({ className }: Props) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        "hone-skeleton block animate-pulse rounded-md bg-line",
        className,
      )}
    />
  );
}
