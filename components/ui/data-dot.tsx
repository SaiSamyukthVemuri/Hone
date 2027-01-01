import { DATA_COLOR, type DataTone } from "./data-tone";
import { cx } from "./control-base";

export function DataDot({ tone, className }: { tone: DataTone; className?: string }) {
  return <i aria-hidden="true" className={cx("inline-block h-2 w-2 shrink-0 rounded-full", className)} style={{ background: DATA_COLOR[tone] }} />;
}
