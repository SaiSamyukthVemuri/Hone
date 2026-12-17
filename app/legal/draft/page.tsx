import Link from "next/link";
import { LEGAL_DRAFTS } from "./_content";
import { DRAFT_METADATA, requireKappaStaging } from "./_gate";

export const metadata = { ...DRAFT_METADATA, title: { absolute: "Legal drafts (not published) | Hone" } };

export default function LegalDraftIndexPage() {
  requireKappaStaging();
  return (
    <main className="mx-auto max-w-3xl px-6 py-10">
      <h1 className="text-2xl font-semibold">Legal drafts</h1>
      <p className="mt-3 rounded-md border border-amber-400 bg-amber-50 p-3 text-sm">
        DRAFT — not published. For review on staging only. Not legal advice.
      </p>
      <ul className="mt-6 list-disc pl-6">
        {LEGAL_DRAFTS.map((d) => (
          <li key={d.slug} className="mt-2">
            <Link className="underline" href={`/legal/draft/${d.slug}`}>
              {d.title}
            </Link>{" "}
            <span className="font-mono text-xs text-muted">{d.sha256.slice(0, 12)}</span>
          </li>
        ))}
      </ul>
    </main>
  );
}
