import { FOCUS_RING, cx } from "@/components/ui/control-base";

export function LearnMore({ items }: { items: readonly string[] }) {
  return (
    <details data-testid="learn-more" className="text-sm">
      <summary className={cx("inline-flex min-h-11 cursor-pointer items-center rounded-md text-fg-muted underline underline-offset-4 pointer-fine:min-h-8", FOCUS_RING)}>
        Learn more
      </summary>
      <ul className="mt-2 flex max-w-prose list-disc flex-col gap-1 pl-5 text-fg-muted">
        {items.map((item) => <li key={item}>{item}</li>)}
      </ul>
    </details>
  );
}
