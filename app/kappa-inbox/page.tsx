import { notFound } from "next/navigation";
import { readInbox } from "@/lib/email/kappa-inbox";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" as const };
export default async function Inbox() {
  const message = await readInbox();
  if (message === null) notFound();
  const url = message.match(/https:\/\/hone-staging-kappa\.vercel\.app\/portal\/(?:signup|verify)\/[a-zA-Z0-9_-]+/)?.[0];
  return <main className="mx-auto max-w-xl p-6 space-y-6">
    <h1 className="text-xl font-semibold">Kappa test inbox</h1>
    <p>Only the latest test message in this browser is available. It expires in ten minutes.</p>
    <form method="get"><button className="underline">Refresh inbox</button></form>
    {url && <a className="block underline" href={url}>Continue to the client portal</a>}
    <p className="whitespace-pre-wrap break-words">{message || "No recent test message."}</p>
  </main>;
}
