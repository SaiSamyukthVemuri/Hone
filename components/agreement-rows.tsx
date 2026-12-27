import type { Statement } from "@/lib/commercial/statement";

export function AgreementRows({ rows }: { rows: Statement["rows"] }) {
  return (
    <dl className="divide-y divide-line border-y border-line text-sm">
      {rows.map(({ label, value }) => (
        <div key={label} className="grid gap-x-4 gap-y-0.5 py-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
          <dt className="text-fg-muted">{label}</dt>
          <dd className="min-w-0 whitespace-pre-line break-words tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
