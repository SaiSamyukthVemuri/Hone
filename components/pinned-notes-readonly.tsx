import type { ClientPinnedNote } from "@/lib/types/database";

export function PinnedNotesReadonly({ notes }: { notes: ClientPinnedNote[] }) {
  if (notes.length === 0) return null;
  return (
    <section className="rounded-lg border-l-4 border-amber-400 bg-amber-50 px-5 py-4 dark:border-amber-500 dark:bg-amber-950/30">
      <h2 className="text-xs font-semibold uppercase tracking-wider text-amber-900 dark:text-amber-200">
        Pinned notes
      </h2>
      <ul className="mt-2 flex min-w-0 flex-col gap-1.5 text-sm text-amber-950 dark:text-amber-100">
        {notes.map((n) => (
          <li key={n.id} className="min-w-0 whitespace-pre-wrap break-words">
            {n.text}
          </li>
        ))}
      </ul>
    </section>
  );
}
