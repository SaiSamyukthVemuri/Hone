import { createClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";
import { replayPair } from "../../helpers/replay";
import { markDemoContactedAction } from "@/app/admin/actions";
import { resolveOpsAlertAction, sendTestCriticalAlertAction } from "@/app/admin/ops-alerts/actions";
import { stopSupportAction } from "@/app/admin/studios/[id]/support/actions";
import { discardStudioDraftAction } from "@/app/admin/studios/new/actions";
import { withdrawInvitationAction } from "@/app/admin/studios/[id]/agreement-actions";
import { keepAccessAction } from "@/app/admin/studios/[id]/access-ending-actions";

const id = "10000000-0000-4000-8000-000000000001";
const studioId = "10000000-0000-4000-8000-000000000002";
const operator = { id: "10000000-0000-4000-8000-000000000003", email: "ops@example.test" };
const reason = "Confirmed by operator";
const notify = vi.fn(async (_input: unknown) => undefined);

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/admin", () => ({ isAdmin: () => true }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { ...user } } }) } }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => adminClient() }));
vi.mock("@/lib/platform-leads/alert-delivery", () => ({ schedulePlatformLeadAlert: vi.fn() }));
vi.mock("@/lib/email/send-studio-invitation", () => ({ deliverStudioMessage: vi.fn() }));
vi.mock("@/lib/ops/alert-email", () => ({ notifyCriticalOpsAlert: (input: unknown) => notify(input) }));
vi.mock("@/lib/logging/safe-log", () => ({ safeLog: { error: vi.fn() } }));

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let user: typeof operator;
let updates: number;
let unavailable: boolean;
let rpc: (command: string, args: Row) => Response;
beforeEach(() => {
  user = { ...operator };
  tables = {
    practitioners: [{ user_id: operator.id, active: true, id: "member" }],
    ops_alerts: [],
    demo_requests: [],
    admin_action_events: [],
  };
  notify.mockClear();
  updates = 0;
  unavailable = false;
  rpc = (name) => { throw new Error("Unexpected command " + name); };
});

function form(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k,v] of Object.entries(fields)) fd.set(k,v);
  return fd;
}

// Each action has its own Supabase client. Only the fake database is shared.
// The admin audit writer and the alert claim run their actual application code.
function adminClient() {
  return createClient("https://db.example.test", "synthetic", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: async (url, init) => {
      const { pathname, searchParams } = new URL(String(url));
      const name = pathname.split("/").at(-1)!;
      const body = init?.body && JSON.parse(String(init.body));
      if (pathname.includes("/rpc/")) return rpc(name, body);
      const rows = tables[name];
      if (!rows) throw new Error("Unexpected table " + name);
      if (init?.method === "POST") {
        if (unavailable) return Response.json({ code: "57014" }, { status: 500 });
        if (body.id && rows.some(r => r.id === body.id)) {
          return Response.json({ code: "23505" }, { status: 409 });
        }
        rows.push({ id: String(rows.length), ...body });
        return new Response(null, { status: 201 });
      }
      const selected = rows.filter(row => Array.from(searchParams).every(([k,v]) => {
        if (k === "select") return true;
        if (k === "or" && v === "(status.is.null,status.neq.contacted)") return row.status !== "contacted";
        if (v === "is.null") return row[k] === null;
        return v === "eq." + row[k];
      }));
      if (init?.method === "PATCH") {
        updates += selected.length;
        for (const row of selected) Object.assign(row, body);
        if (!searchParams.has("select")) return new Response(null, { status: 204 });
      } else if (init?.method !== "GET") throw new Error("Unexpected method");
      return Response.json(selected);
    } },
  });
}

it.each(["new", null])("admin-01 one demo contact and audit even from status %s", async status => {
  tables.demo_requests.push({ id, status }, { id: studioId, status: "new" });
  const submit = () => markDemoContactedAction(form({ id }));
  await replayPair(submit);
  await submit();
  expect(tables.demo_requests).toEqual([{ id, status: "contacted" }, { id: studioId, status: "new" }]);
  expect(updates).toBe(1);
  expect(tables.admin_action_events).toMatchObject([{
    actor_user_id: operator.id, target_id: id, action: "demo_request_contacted", outcome: "succeeded",
  }]);
});

it("admin-02 the losing resolver cannot overwrite the note or create a success audit", async () => {
  tables.ops_alerts.push({ id, resolved_at: null });
  const submit = (note = "Checked") => resolveOpsAlertAction(form({ alert_id: id, resolution_note: note }));
  await replayPair(submit);
  await submit("Late retry");
  expect(tables.ops_alerts).toMatchObject([{
    id, resolution_note: "Checked", resolved_at: expect.any(String), resolved_by_practitioner_id: "member",
  }]);
  expect(updates).toBe(1);
  expect(tables.admin_action_events).toMatchObject([{
    actor_user_id: operator.id, target_id: id, action: "ops_alert_resolved", outcome: "succeeded",
    metadata: { has_resolution_note: true },
  }]);
  expect(JSON.stringify(tables.admin_action_events)).not.toContain("Checked");
});

const send = (nonce: string) => sendTestCriticalAlertAction(form({ submission_id: nonce }));
it("admin-03 identical smoke requests send once and explicit sends remain independent", async () => {
  await replayPair(() => send("first"));
  await send("first");
  expect(tables.ops_alerts).toMatchObject([{ severity: "critical", event: "smoke_test_critical_alert_app_path" }]);
  expect(notify).toHaveBeenCalledTimes(1);
  await send("second");
  user.id = studioId;
  await send("first");
  expect(new Set(tables.ops_alerts.map(r => r.id)).size).toBe(3);
  expect(notify).toHaveBeenCalledTimes(3);
});

it("admin-04 a failed claim or missing submission never sends an untracked test email", async () => {
  unavailable = true;
  await expect(send("first")).rejects.toThrow();
  unavailable = false;
  await expect(sendTestCriticalAlertAction(new FormData())).rejects.toThrow();
  expect(tables.ops_alerts).toEqual([]);
  expect(notify).not.toHaveBeenCalled();
  await send("first");
  expect(tables.ops_alerts).toHaveLength(1);
  expect(notify).toHaveBeenCalledTimes(1);
});

type Transition = {
  command: string;
  submit: () => Promise<string>;
  args: Row;
  winner: string;
  loser: string;
  initial: string;
  final: string;
};

const transitions: Transition[] = [
  {
    command: "stop_support_access",
    submit: async () => (await stopSupportAction(studioId, id)).ok ? "stopped" : "changed",
    args: { p_studio: studioId, p_session: id }, winner: "stopped", loser: "changed", initial: "open", final: "stopped",
  }, {
    command: "discard_studio_draft",
    submit: async () => (await discardStudioDraftAction(id)).status,
    args: { p_draft: id }, winner: "discarded", loser: "not_open", initial: "open", final: "discarded",
  }, {
    command: "withdraw_studio_invitation",
    submit: async () => (await withdrawInvitationAction(studioId, id)).status,
    args: { p_studio: studioId, p_agreement: id }, winner: "withdrawn", loser: "not_open", initial: "pending", final: "revoked",
  }, {
    command: "withdraw_access_ending",
    submit: async () => (await keepAccessAction({ studioId, endingId: id, reason })).status,
    args: { p_ending: id, p_reason: reason }, winner: "withdrawn", loser: "changed", initial: "scheduled", final: "withdrawn",
  },
];

// 0599 and 0606 condition the write and audit together in SQL. These fixtures
// verify the real operator lookup, command dispatch, arguments and responses.
it.each(transitions)("$command submits the same transition and actor on a retry", async fixture => {
  const calls: Row[] = [];
  let state = fixture.initial;
  let committed = 0;
  rpc = (command, args) => {
    calls.push({ command, ...args });
    const first = state === fixture.initial;
    if (first) {
      state = fixture.final;
      committed++;
    }
    const status = first ? fixture.winner : fixture.loser;
    return Response.json(command === "stop_support_access" ? { status } : status);
  };
  const result = await replayPair(fixture.submit);
  expect(result.sort()).toEqual([fixture.winner, fixture.loser].sort());
  expect(calls).toEqual(Array(2).fill({
    command: fixture.command, ...fixture.args, p_actor: operator.id, p_actor_email: operator.email,
  }));
  expect(state).toBe(fixture.final);
  expect(committed).toBe(1);
  expect(tables.admin_action_events).toEqual([]);
  expect(notify).not.toHaveBeenCalled();
});
