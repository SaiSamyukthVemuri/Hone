import Link from "next/link";
import { notFound } from "next/navigation";
import { LEGAL_DRAFTS } from "../_content";
import { DRAFT_METADATA, requireKappaStaging } from "../_gate";

export const metadata = { ...DRAFT_METADATA, title: { absolute: "Legal draft (not published) | Hone" } };

export default async function LegalDraftPage({ params }: { params: Promise<{ doc: string }> }) {
  requireKappaStaging();
  const { doc } = await params;
  const draft = LEGAL_DRAFTS.find((d) => d.slug === doc);
  if (!draft) notFound();
  return (
    <main className="mx-auto max-w-4xl px-6 py-10">
      <p className="text-sm">
        <Link className="underline" href="/legal/draft">
          All legal drafts
        </Link>
      </p>
      <p className="mt-3 rounded-md border border-amber-400 bg-amber-50 p-3 text-sm">
        DRAFT — not published. Text sha256 <span className="font-mono">{draft.sha256}</span>
      </p>
      <article className="mt-6 whitespace-pre-wrap break-words text-[0.9375rem] leading-relaxed">{draft.body}</article>
    </main>
  );
}
