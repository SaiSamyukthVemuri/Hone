import { vi } from "vitest";

export type SessionRole = "owner" | "practitioner" | "receptionist";

export const IDS = {
  user: "00000000-0000-4000-8000-0000000000a1",
  practitioner: "00000000-0000-4000-8000-0000000000b1",
  studio: "00000000-0000-4000-8000-0000000000c1",
  receptionist: "00000000-0000-4000-8000-0000000000d1",
  record: "00000000-0000-4000-8000-0000000000e1",
} as const;

export const STUDIO: Record<string, unknown> = { id: IDS.studio, name: "Synthetic Studio", slug: "synthetic", new_client_admission_mode: "open", booking_all_card_mode: null, timezone: "UTC", google_calendar_connection_enabled: false };

// The signed-in person, everything the code under test reached beyond finding out who they are, and what it sent there.
// `answers` is what a table or a command replies, by name. `studio` is what is different about their studio.
export const session = { role: "owner" as SessionRole, touched: [] as string[], sent: [] as { to: string; value: unknown }[], answers: {} as Record<string, unknown>, studio: {} as Record<string, unknown> };

export function signInAs(role: SessionRole, given: { answers?: Record<string, unknown>; studio?: Record<string, unknown> } = {}): void {
  Object.assign(session, { role, touched: [], sent: [], answers: given.answers ?? {}, studio: given.studio ?? {} });
}

const isStaff = () => session.role !== "receptionist";
const practitionerRow = () => ({ id: IDS.practitioner, studio_id: IDS.studio, user_id: IDS.user, role: session.role, active: true, display_name: "Synthetic Person", email: "person@harness.local", studio: { ...STUDIO, ...session.studio } });
const receptionistRow = () => ({ id: IDS.receptionist, studio_id: IDS.studio, user_id: IDS.user, active: true, display_name: "Synthetic Desk" });

const ROW_READS = new Set(["single", "maybeSingle"]);
const WRITES = new Set(["insert", "update", "upsert"]);

function query(kind: string, label: string, rows: () => unknown[] | null) {
  const filters: Record<string, unknown> = {};
  const settle = (one: boolean) => {
    const own = filters.user_id === IDS.user ? rows() : null;
    if (!own) session.touched.push(`${kind}:${label}`);
    const found = own ?? session.answers[label] ?? (label === "studios" ? [STUDIO] : []);
    return { data: one && Array.isArray(found) ? found[0] ?? null : found, error: null, count: 0 };
  };
  const chain: unknown = new Proxy({}, {
    get(_t, prop: string) {
      if (prop === "then") return (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(settle(false)).then(ok, bad);
      if (ROW_READS.has(prop)) return async () => settle(true);
      return (column: unknown, value: unknown) => {
        if (prop === "eq" && typeof column === "string") filters[column] = value;
        if (WRITES.has(prop)) session.sent.push({ to: label, value: column });
        return chain;
      };
    },
  });
  return chain;
}

function client(kind: "session" | "admin") {
  const token = `x.${Buffer.from(JSON.stringify({ sub: IDS.user })).toString("base64url")}.x`;
  const user = { id: IDS.user, email: "person@harness.local" };
  return {
    auth: {
      getSession: async () => ({ data: { session: { access_token: token, user } }, error: null }),
      getUser: async () => ({ data: { user }, error: null }),
      getClaims: async () => ({ data: { claims: { sub: IDS.user } }, error: null }),
      updateUser: async () => (session.touched.push(`${kind}:auth.updateUser`), { data: { user }, error: null }),
    },
    from: (table: string) => query(kind, table, () =>
      kind !== "session" ? null
        : table === "practitioners" ? (isStaff() ? [practitionerRow()] : [])
          : table === "studio_receptionists" ? (isStaff() ? [] : [receptionistRow()]) : null),
    rpc: (name: string, value?: unknown) => {
      session.touched.push(`${kind}:rpc.${name}`);
      session.sent.push({ to: `rpc.${name}`, value });
      return query(kind, `rpc.${name}`, () => null);
    },
    storage: { from: (bucket: string) => (session.touched.push(`${kind}:storage.${bucket}`), query(kind, bucket, () => null)) },
  };
}

export const serverClient = async () => client("session");
export const adminClient = () => client("admin");

export class Left extends Error {}
export const navigation = {
  redirect: (to: string) => { throw new Left(`redirect ${to}`); },
  permanentRedirect: (to: string) => { throw new Left(`redirect ${to}`); },
  notFound: () => { throw new Left("not found"); },
};

export function refuseNetwork(): void {
  vi.stubGlobal("fetch", async () => {
    session.touched.push("network");
    throw new Error("the network is closed in this test");
  });
}
