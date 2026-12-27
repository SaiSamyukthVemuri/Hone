export function PreviousVersionNote({ current }: { current: "/terms" | "/privacy" }) {
  return (
    <aside className="rounded-xl border border-[color:var(--color-hairline-strong)] p-4">
      This is an earlier version, kept for reference. The current version is at{" "}
      <a className="underline" href={current}>
        hone.care{current}
      </a>
      .
    </aside>
  );
}
