import Link from "next/link";
import type {
  NewClientBlocker,
  NewClientReadiness,
  ReadinessAuthority,
} from "@/lib/booking/new-client-readiness";

type Props = {
  readiness: NewClientReadiness;
  staffManaged?: boolean;
};

const AUTHORITY_LABEL: Record<ReadinessAuthority, string> = {
  services: "services",
  availability: "availability",
  treatment_consent: "treatment consent",
  admission: "new-client admission",
};

export function BookingSetupCard({ readiness, staffManaged = false }: Props) {
  if (readiness.status === "ready") return null;

  if (readiness.status === "unknown") {
    return (
      <Shell heading="We could not check your booking setup">
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          {unreadableSentence(readiness.unavailable)} This is a problem reading
          your settings, not something you have left undone.
        </p>
        <LaunchLink label="Open setup" />
      </Shell>
    );
  }

  return (
    <Shell
      heading={
        staffManaged ? "Before clients can book online" : "Before you can take a new client"
      }
    >
      {readiness.unavailable.length > 0 && (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          {unreadableSentence(readiness.unavailable)} There may be more to do
          than the list below.
        </p>
      )}
      <ul className="flex flex-col gap-1.5" data-testid="booking-setup-blockers">
        {readiness.blockers.map((b) => (
          <BlockerRow key={b.key} blocker={b} />
        ))}
      </ul>
    </Shell>
  );
}

function Shell({
  heading,
  children,
}: {
  heading: string;
  children: React.ReactNode;
}) {
  return (
    <section
      aria-labelledby="booking-setup-heading"
      data-testid="booking-setup-card"
      className="flex flex-col gap-5 rounded-lg border border-neutral-200 p-5 dark:border-neutral-800"
    >
      <header className="flex flex-col gap-1">
        <h2 id="booking-setup-heading" className="text-lg font-medium">
          {heading}
        </h2>
      </header>
      {children}
    </section>
  );
}

function unreadableSentence(unavailable: ReadinessAuthority[]): string {
  const names = unavailable.map((a) => AUTHORITY_LABEL[a]);
  const joined =
    names.length <= 1
      ? (names[0] ?? "some")
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `We could not read your ${joined} settings.`;
}

function LaunchLink({ label }: { label: string }) {
  return (
    <Link
      href="/settings/launch"
      className="self-start text-xs font-medium text-neutral-700 underline decoration-dotted underline-offset-2 dark:text-neutral-300"
    >
      {label}
    </Link>
  );
}

function BlockerRow({ blocker }: { blocker: NewClientBlocker }) {
  return (
    <li className="flex items-start gap-2 text-sm" data-testid={`blocker-${blocker.key}`}>
      <span
        aria-hidden
        className="mt-0.5 inline-flex h-4 w-4 flex-none items-center justify-center rounded-full bg-amber-100 text-[11px] text-amber-800 dark:bg-amber-900/40 dark:text-amber-200"
      >
        ·
      </span>
      <span className="flex flex-1 flex-wrap items-baseline gap-x-2 text-neutral-900 dark:text-neutral-100">
        <span>{blocker.label}</span>
        <Link
          href={blocker.href}
          className="text-xs font-medium text-neutral-700 underline decoration-dotted underline-offset-2 dark:text-neutral-300"
        >
          Set up
        </Link>
      </span>
    </li>
  );
}
