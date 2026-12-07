import Link from "next/link";
import { redirect } from "next/navigation";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { PendingButton } from "@/components/pending-button";
import { SPLIT_PAYMENTS_ROLLOUT_KEY } from "@/lib/rollouts/admin-commands";
import { enrolSplitPaymentsStudioAction, unenrolSplitPaymentsStudioAction, type SplitPilotActionResult } from "./actions";

export const dynamic = "force-dynamic";

type Row = { mode: string; studio_id: string | null; studio_name: string | null; added_at: string | null };

export default async function SplitPaymentsPilotPage({ searchParams }: { searchParams: Promise<{ notice?: string; ok?: string }> }) {
  await requirePlatformAdmin();
  const sp = await searchParams;
  const admin = createAdminClient();
  const read = await admin.rpc("list_platform_rollout", { p_key: SPLIT_PAYMENTS_ROLLOUT_KEY });
  const rows = read.error || !Array.isArray(read.data) || read.data.length === 0 ? null : (read.data as Row[]);
  const mode = rows?.[0]?.mode ?? null;
  const pilots = (rows ?? []).filter((r) => r.studio_id);
  const studiosRead = await admin.from("studios").select("id, name").order("name", { ascending: true }).limit(500);
  const inPilot = new Set(pilots.map((p) => p.studio_id));
  const choices = studiosRead.error ? null : ((studiosRead.data ?? []) as { id: string; name: string }[]).filter((s) => !inPilot.has(s.id));

  async function finish(result: SplitPilotActionResult): Promise<never> {
    "use server";
    redirect(`/admin/rollouts/split-payments?ok=${result.ok ? "1" : "0"}&notice=${encodeURIComponent(result.message)}`);
  }
  async function enrol(fd: FormData) { "use server"; await finish(await enrolSplitPaymentsStudioAction(fd)); }
  async function unenrol(fd: FormData) { "use server"; await finish(await unenrolSplitPaymentsStudioAction(fd)); }

  return (
    <main className="mx-auto max-w-3xl px-5 py-8 md:px-8">
      <p className="text-sm"><Link href="/admin/rollouts" className="underline">Rollouts</Link></p>
      <h1 className="mt-2 text-2xl font-semibold">Split payments pilot</h1>
      <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
        A studio in the pilot can take part of a visit&apos;s payment now and the rest later, by card and recorded methods. Enrolling only changes what the app offers that studio. It never charges, refunds or moves money. Removing a studio stops split payments for every visit at once, including visits that already have a bill: their payments panel still shows what was paid, but new payments, card payments and refunds through it are refused until the studio is enrolled again. A card payment or card refund already in progress can still complete.
      </p>
      {sp.notice ? <p role="status" className={`mt-4 rounded border px-3 py-2 text-sm ${sp.ok === "1" ? "border-green-600" : "border-red-600"}`}>{sp.notice.slice(0, 200)}</p> : null}
      {rows === null ? (
        <p role="alert" className="mt-6 rounded border border-red-600 px-3 py-2 text-sm">The pilot could not be read. Nothing is shown as enrolled. Reload to try again.</p>
      ) : (
        <>
          <section className="mt-6">
            <h2 className="text-lg font-medium">Mode: <span data-testid="split-rollout-mode">{mode}</span></h2>
            {mode === "off" ? (
              <p role="note" className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">The pilot is off, so enrolled studios do not see split payments yet. The mode is not changed from this page.</p>
            ) : (
              <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">Only the studios listed below see split payments. The mode is not changed from this page.</p>
            )}
          </section>
          <section className="mt-8">
            <h2 className="text-lg font-medium">Enrolled studios</h2>
            {pilots.length === 0 ? <p className="mt-2 text-sm">None.</p> : (
              <ul className="mt-2 divide-y" data-testid="split-pilot-studios">
                {pilots.map((p) => (
                  <li key={p.studio_id} className="flex items-center justify-between gap-3 py-2 text-sm">
                    <span>{p.studio_name} <span className="text-neutral-500">{p.added_at ? `since ${p.added_at.slice(0, 10)}` : ""}</span></span>
                    <form action={unenrol}>
                      <input type="hidden" name="studioId" value={p.studio_id ?? ""} />
                      <PendingButton aria-label={`Remove ${p.studio_name ?? "this studio"} from the split payments pilot`}>Remove</PendingButton>
                    </form>
                  </li>
                ))}
              </ul>
            )}
            {choices === null ? (
              <p role="alert" className="mt-4 rounded border border-red-600 px-3 py-2 text-sm">The studio list could not be read. Reload to try again.</p>
            ) : (
            <form action={enrol} className="mt-4 flex flex-wrap items-end gap-3">
              <label className="text-sm">Enrol a studio
                <select name="studioId" className="ml-2 rounded border px-2 py-1" defaultValue="">
                  <option value="" disabled>Choose a studio</option>
                  {choices.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </label>
              <PendingButton variant="primary">Enrol</PendingButton>
            </form>
            )}
          </section>
        </>
      )}
    </main>
  );
}
