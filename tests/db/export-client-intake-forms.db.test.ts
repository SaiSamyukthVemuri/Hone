import { randomUUID } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL, E2E_WEB_SERVER_ENV } from "@/e2e/helpers/local-env";
import { exportSpec } from "@/lib/export/resource-registry";
import { ISSUED_QUESTIONNAIRE } from "@/lib/intake/questionnaire";
import { adminQuery, adminTx, closePool, seedStudio, type SeededStudio } from "@/tests/db/helpers/harness";
if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
const ANON = E2E_WEB_SERVER_ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/supabase/server", async () => {
  const { createServerClient: make } = await import("@supabase/ssr");
  return {
    createClient: async () =>
      make(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
        cookies: {
          getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
          setAll: (list: Array<{ name: string; value: string }>) => list.forEach(({ name, value }) => jar.set(name, value)),
        },
      }),
  };
});
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === ",") { row.push(cell); cell = ""; continue; }
    if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; continue; }
    if (ch === "\r") continue;
    cell += ch;
  }
  if (cell.length > 0 || row.length > 0) { row.push(cell); rows.push(row); }
  return rows;
}
function asTable(csv: string) {
  const parsed = parseCsv(csv).filter((r) => r.length > 1 || r[0] !== "");
  const headers = parsed[0] ?? [];
  return { headers, rows: parsed.slice(1).map((cells) => Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? ""]))) as Array<Record<string, string>> };
}
const PINNED_ANSWERS = { legal_name: "Fixture, \"Quoted\"\nName", areas_of_concern: ["face"], has_allergies: "no" };
const LEGACY_ANSWERS = { legal_name: "Legacy Fixture" };
const OTHER_STUDIO_ANSWERS = { legal_name: "Other Studio Fixture" };
let studioA: SeededStudio;
let studioB: SeededStudio;
let pinnedId = "";
let legacyId = "";
let deletedId = "";
let otherStudioId = "";
let loginEmail = "";
let loginPassword = "";
// A NULL snapshot is an intake issued before 0503, when unconfigured studios stored none; 0503's trigger now pins a copy into
// every new row, so the historic shape is written with triggers off.
async function insertIntake(studio: SeededStudio, responses: unknown, snapshot: unknown): Promise<string> {
  const insert = snapshot === null
    ? (text: string, params: unknown[]) => adminTx(async (q) => { await q(`set local session_replication_role = replica`); return q(text, params); })
    : adminQuery;
  const res = await insert(
    `insert into public.client_intake_forms (studio_id, client_id, responses, questionnaire_snapshot, practitioner_notes)
     values ($1, $2, $3::jsonb, $4::jsonb, 'fixture review note') returning id`,
    [studio.studioId, studio.clientId, JSON.stringify(responses), snapshot === null ? null : JSON.stringify(snapshot)],
  );
  return res.rows[0].id as string;
}
async function signInAsStudioAOwner() {
  jar.clear();
  const token = await fetch(`${E2E_SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "Content-Type": "application/json" },
    body: JSON.stringify({ email: loginEmail, password: loginPassword }),
  });
  if (!token.ok) throw new Error(`local sign-in failed: ${token.status}`);
  const session = (await token.json()) as { access_token: string; refresh_token: string };
  const writer = createServerClient(E2E_SUPABASE_URL, ANON, {
    cookies: {
      getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
      setAll: (list: Array<{ name: string; value: string }>) => list.forEach(({ name, value }) => jar.set(name, value)),
    },
  });
  await writer.auth.setSession({ access_token: session.access_token, refresh_token: session.refresh_token });
  if (jar.size === 0) throw new Error("no auth cookie was written");
}
async function runExport() {
  const { exportStudioDataAction } = await import("@/app/(app)/settings/data/actions");
  return exportStudioDataAction();
}
beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON;
  process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;
  studioA = await seedStudio(`hon224-a-${randomUUID().slice(0, 6)}`);
  studioB = await seedStudio(`hon224-b-${randomUUID().slice(0, 6)}`);
  pinnedId = await insertIntake(studioA, PINNED_ANSWERS, ISSUED_QUESTIONNAIRE);
  legacyId = await insertIntake(studioA, LEGACY_ANSWERS, null);
  deletedId = await insertIntake(studioA, { legal_name: "Deleted Fixture" }, null);
  await adminTx(async (q) => {
    await q(`set local session_replication_role = replica`);
    await q(`update public.client_intake_forms set deleted_at = now() where id = $1`, [deletedId]);
  });
  otherStudioId = await insertIntake(studioB, OTHER_STUDIO_ANSWERS, ISSUED_QUESTIONNAIRE);
  loginEmail = `hon224-${randomUUID().slice(0, 8)}@harness.local`;
  loginPassword = `Pw-${randomUUID()}`;
  const created = await fetch(`${E2E_SUPABASE_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: E2E_SERVICE_ROLE_KEY, Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email: loginEmail, password: loginPassword, email_confirm: true }),
  });
  if (!created.ok) throw new Error(`local GoTrue createUser failed: ${created.status}`);
  const authUser = (await created.json()) as { id: string };
  await adminQuery(
    `insert into public.practitioners (id, studio_id, user_id, display_name, email, role, active) values ($1,$2,$3,'Fixture Owner',$4,'owner',true)`,
    [randomUUID(), studioA.studioId, authUser.id, loginEmail],
  );
}, 120_000);
afterAll(async () => {
  await closePool();
});
describe("the studio export carries this studio's intake forms, pinned to the questionnaire answered on", () => {
  it("is recorded by the export audit, holds only this studio's live intakes, and decodes each against its questionnaire", async () => {
    await signInAsStudioAOwner();
    const result = await runExport();
    if (!result.ok) throw new Error(`export refused: ${result.error}`);
    const archive = await JSZip.loadAsync(Buffer.from(result.base64, "base64"));
    const spec = exportSpec("client_intake_forms");
    const entry = archive.files[spec.file];
    expect(entry, "the intake file is in the archive").toBeDefined();
    const t = asTable(await entry.async("string"));
    expect(t.headers).toEqual(spec.csvHeaders);
    expect(t.headers).not.toContain("studio_id");
    expect(t.headers).not.toContain("questionnaire_snapshot");

    const ids = t.rows.map((r) => r.id).sort();
    expect(ids).toEqual([pinnedId, legacyId].sort());
    expect(ids, "another studio's intake never appears").not.toContain(otherStudioId);
    expect(ids, "a soft-deleted intake is not exported").not.toContain(deletedId);
    expect(JSON.stringify(t.rows)).not.toContain("Other Studio Fixture");

    const pinned = t.rows.find((r) => r.id === pinnedId)!;
    expect(pinned.questionnaire_version).toBe(ISSUED_QUESTIONNAIRE.catalogue_version);
    expect(JSON.parse(pinned.responses)).toEqual(PINNED_ANSWERS);
    expect(pinned.practitioner_notes).toBe("fixture review note");
    const db = (await adminQuery(`select status, current_step from public.client_intake_forms where id=$1`, [pinnedId])).rows[0];
    expect(pinned.status).toBe(db.status);
    expect(pinned.current_step).toBe(String(db.current_step));
    expect(t.rows.find((r) => r.id === legacyId)!.questionnaire_version).toBe("legacy");

    const manifest = JSON.parse(await archive.files["manifest.json"].async("string")) as {
      files: Record<string, number>;
      not_exported: Array<{ resource: string }>;
      intake_questionnaires: { questionnaires: Array<{ questionnaire_version: string; pinned: boolean; content_digest: unknown; steps: unknown }> };
    };
    expect(manifest.files[spec.file]).toBe(2);
    expect(manifest.not_exported.map((n) => n.resource)).not.toContain("client_intake_forms");
    const versions = manifest.intake_questionnaires.questionnaires;
    expect(versions.map((v) => [v.questionnaire_version, v.pinned])).toEqual([
      [ISSUED_QUESTIONNAIRE.catalogue_version, true],
      ["legacy", false],
    ]);
    expect(versions[0].content_digest).toBe(ISSUED_QUESTIONNAIRE.content_digest);
    expect(versions[0].steps).toEqual(ISSUED_QUESTIONNAIRE.catalogue.steps);

    const audit = await adminQuery(
      `select metadata from public.audit_logs where studio_id=$1 and action='studio_export' order by created_at desc limit 1`,
      [studioA.studioId],
    );
    expect(audit.rows).toHaveLength(1);
    const meta = audit.rows[0].metadata as { files: string[]; row_counts: Record<string, number> };
    expect(meta.files).toContain(spec.file);
    expect(meta.row_counts.client_intake_forms).toBe(2);
  });
});
