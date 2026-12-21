import { PendingLink } from "@/components/pending-link";
import { CONTROL_MIN_TOUCH, FOCUS_RING, cx } from "@/components/ui/control-base";
import { TEXT_MESSAGES_HREF, TEXT_NUMBER_HREF } from "@/lib/sms/texting-overview";

const PARTS = [
  { id: "number", label: "Your number", href: TEXT_NUMBER_HREF },
  { id: "messages", label: "What gets sent", href: TEXT_MESSAGES_HREF },
] as const;

export type TextMessagesPart = (typeof PARTS)[number]["id"];

export function TextMessagesParts({ current }: { current: TextMessagesPart }) {
  return (
    <nav aria-label="Text messages" className="grid grid-cols-2 gap-1 rounded-lg border border-line bg-surface-sunken p-1 sm:inline-grid sm:self-start">
      {PARTS.map((part) => (
        <PendingLink
          key={part.id}
          href={part.href}
          pendingLabel="Loading settings…"
          aria-current={part.id === current ? "page" : undefined}
          className={cx(
            CONTROL_MIN_TOUCH,
            FOCUS_RING,
            "rounded-md border px-4 text-center text-sm",
            part.id === current ? "border-line-strong bg-surface font-medium text-fg" : "border-transparent text-fg-muted hover:text-fg hover:underline",
          )}
        >
          {part.label}
        </PendingLink>
      ))}
    </nav>
  );
}
