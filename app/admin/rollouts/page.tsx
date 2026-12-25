import type { ReactNode } from "react";
import { actionClass, AdminHeader, FIELD, Notice, SectionHead, Tag } from "@/components/admin/kit";
import { redirect } from "next/navigation";
import { PendingButton } from "@/components/pending-button";
import { cx } from "@/components/ui/control-base";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { ADMIN_ROLLOUTS, type AdminRollout } from "@/lib/rollouts/rollout-keys";
import { ALL_CONFIRM_PHRASE } from "@/lib/rollouts/admin-commands";
import { addPilotStudioAction, removePilotStudioAction, setRolloutModeAction, type RolloutActionResult } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Feature rollouts · Admin", robots: { index: false, follow: false } };

type Row = { mode: string; updated_by: string | null; updated_at: string | null; studio_id: string | null; studio_name: string | null; added_by: string | null; added_at: string | null };

async function operatorLabel(admin: ReturnType<typeof createAdminClient>, id: string | null): Promise<string> {
  if (!id) return "unknown";
  try {
    const { data } = await admin.auth.admin.getUserById(id);
    const meta = (data?.user?.user_metadata ?? {}) as Record<string, unknown>;
    const name = typeof meta.full_name === "string" && meta.full_name.trim() ? meta.full_name.trim() : null;
    return name ?? data?.user?.email ?? "unknown";
  } catch {
    return "unknown";
  }
}

type Admin = ReturnType<typeof createAdminClient>;
type Studio = { id: string; name: string };
type Read = { kind: "failed" } | { kind: "missing" } | { kind: "ok"; rows: Row[]; lastBy: string; addedBy: Map<string, string> };

const FIELD_CLASS = cx(FIELD, "h-11 w-full min-w-0 sm:w-64");
const MODE_LABELS: Record<string, string> = { off: "Off", pilot: "Pilot studios only", all: "All studios" };

async function readRollout(admin: Admin, key: string): Promise<Read> {
  try {
    const read = await admin.rpc("list_platform_rollout", { p_key: key });
    if (read.error || !Array.isArray(read.data)) return { kind: "failed" };
    const rows = read.data as Row[];
    if (rows.length === 0) return { kind: "missing" };
    const lastBy = await operatorLabel(admin, rows[0]?.updated_by ?? null);
    const addedBy = new Map<string, string>();
    for (const id of new Set(rows.map((p) => p.added_by).filter((x): x is string => !!x))) addedBy.set(id, await operatorLabel(admin, id));
    return { kind: "ok", rows, lastBy, addedBy };
  } catch {
    return { kind: "failed" };
  }
}

type Actions = { setMode: (fd: FormData) => Promise<void>; add: (fd: FormData) => Promise<void>; remove: (fd: FormData) => Promise<void> };

function RolloutSection({ rollout, read, studios, actions }: { rollout: AdminRollout; read: Read; studios: Studio[]; actions: Actions }) {
  const key = <input type="hidden" name="key" value={rollout.key} />;
  return (
    <section data-rollout-key={rollout.key} className="mt-8 break-words">
      <SectionHead title={rollout.title} />
      <p className="max-w-[65ch] pt-3 text-sm text-fg-muted">{rollout.description}</p>
      {read.kind === "failed" ? (
        <div role="alert"><Notice tone="danger" title="The current setting could not be read.">Nothing is shown as on. Reload to try again.</Notice></div>
      ) : read.kind === "missing" ? (
        <p className="py-4 text-sm">Not available yet (migration pending).</p>
      ) : (
        <RolloutControls rollout={rollout} read={read} studios={studios} actions={actions} keyInput={key} />
      )}
    </section>
  );
}

function RolloutControls({ rollout, read, studios, actions, keyInput }: { rollout: AdminRollout; read: Extract<Read, { kind: "ok" }>; studios: Studio[]; actions: Actions; keyInput: ReactNode }) {
  const { rows, lastBy, addedBy } = read;
  const mode = rows[0]?.mode ?? null;
  const pilots = rows.filter((r) => r.studio_id);
  const inPilot = new Set(pilots.map((p) => p.studio_id));
  const choices = studios.filter((s) => !inPilot.has(s.id));
  const offersAll = (rollout.modes as readonly string[]).includes("all");
  return (
    <>
      <div className="mt-4">
        <h3 className="flex items-center gap-2 text-[0.9375rem] font-bold">Now <span data-testid="rollout-mode"><Tag tone={mode === "off" ? "neutral" : "success"}>{MODE_LABELS[mode ?? ""] ?? "Not known"}</Tag></span></h3>
        <p className="pt-1 text-sm text-fg-muted">Last changed by {lastBy}{rows[0]?.updated_at ? ` on ${rows[0].updated_at.slice(0, 10)}` : ""}.</p>
        <form action={actions.setMode} className="mt-3 flex flex-wrap items-end gap-3">
          {keyInput}
          <label className="flex flex-col gap-1 text-sm">Set to
            <select name="mode" defaultValue={mode ?? "off"} className={FIELD_CLASS}>
              {rollout.modes.map((m) => <option key={m} value={m}>{MODE_LABELS[m]}</option>)}
            </select>
          </label>
          {offersAll ? (
            <label className="flex flex-col gap-1 text-sm">To choose All, type {ALL_CONFIRM_PHRASE}
              <input name="confirm" autoComplete="off" className={FIELD_CLASS} />
            </label>
          ) : null}
          <PendingButton className={actionClass("dark")} busyLabel="Saving…">Save</PendingButton>
        </form>
      </div>
      {rollout.key !== "studio_taxes" && <div className="mt-6">
        <h3 className="text-[0.9375rem] font-bold">Pilot studios</h3>
        {pilots.length === 0 ? <p className="pt-1 text-sm text-fg-muted">None.</p> : (
          <ul className="mt-2 divide-y divide-line border-y border-line">
            {pilots.map((p) => (
              <li key={p.studio_id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span>{p.studio_name} <span className="text-fg-muted">added by {p.added_by ? addedBy.get(p.added_by) ?? "unknown" : "unknown"}{p.added_at ? ` on ${p.added_at.slice(0, 10)}` : ""}</span></span>
                <form action={actions.remove}>{keyInput}<input type="hidden" name="studioId" value={p.studio_id ?? ""} /><PendingButton className={actionClass("light", "px-4")} busyLabel="Removing…">Remove</PendingButton></form>
              </li>
            ))}
          </ul>
        )}
        <form action={actions.add} className="mt-3 flex flex-wrap items-end gap-3">
          {keyInput}
          <label className="flex min-w-0 flex-col gap-1 text-sm">Add a studio
            <select name="studioId" className={FIELD_CLASS} defaultValue="">
              <option value="" disabled>Choose a studio</option>
              {choices.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <PendingButton className={actionClass("light")} busyLabel="Adding…">Add</PendingButton>
        </form>
      </div>}
    </>
  );
}

export default async function RolloutsPage({ searchParams }: { searchParams: Promise<{ notice?: string; ok?: string }> }) {
  await requirePlatformAdmin();
  const sp = await searchParams;
  const admin = createAdminClient();
  const reads: Read[] = [];
  for (const rollout of ADMIN_ROLLOUTS) reads.push(await readRollout(admin, rollout.key));
  let studios: Studio[] = [];
  let studiosFailed = false;
  try {
    const { data, error } = await admin.from("studios").select("id, name").order("name", { ascending: true }).limit(500);
    if (error || !Array.isArray(data)) studiosFailed = true;
    else studios = data as Studio[];
  } catch {
    studiosFailed = true;
  }

  async function finish(result: RolloutActionResult): Promise<never> {
    "use server";
    redirect(`/admin/rollouts?ok=${result.ok ? "1" : "0"}&notice=${encodeURIComponent(result.message)}`);
  }
  async function setMode(fd: FormData) { "use server"; await finish(await setRolloutModeAction(fd)); }
  async function add(fd: FormData) { "use server"; await finish(await addPilotStudioAction(fd)); }
  async function remove(fd: FormData) { "use server"; await finish(await removePilotStudioAction(fd)); }

  return (
    <div className="max-w-3xl">
      <AdminHeader title="Feature rollouts" facts={["Which studios have a new part of Hone", "Every change is written in Audit history"]} />
      {sp.notice ? <div role="status"><Notice tone={sp.ok === "1" ? "info" : "danger"} title={sp.notice.slice(0, 200)} /></div> : null}
      {studiosFailed ? <div role="alert" data-testid="rollout-studios-error"><Notice tone="danger" title="The studio list could not be read, so no studio can be added right now.">Reload to try again.</Notice></div> : null}
      {ADMIN_ROLLOUTS.map((rollout, i) => (
        <RolloutSection key={rollout.key} rollout={rollout} read={reads[i]!} studios={studios} actions={{ setMode, add, remove }} />
      ))}
    </div>
  );
}
