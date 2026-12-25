import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { roleAccess, type AccessItemId, type LiveAccess } from "@/lib/team/role-access";
import { LIMITS, limitsProvedBy, type ProvedLimit } from "@/tests/helpers/role-access-limits";
import { adminQuery, asRole, asUser, closePool, seedMember, seedSession, seedStudio, type SeededStudio } from "./helpers/harness";

// The preview an owner reads before inviting someone, compared with what the database itself lets each role read.
// tests/security/role-access-preview.test.ts makes the same comparison for the screens.

const LIVE: LiveAccess = {
  deskOpen: true,
  gates: {
    owner: { clientBilling: true, moneyReports: true, blockTime: true, ownHours: true, studioSettings: true, team: true, studioDownload: true },
    practitioner: { clientBilling: false, moneyReports: false, blockTime: false, ownHours: false, studioSettings: false, team: false, studioDownload: false },
  },
  settingsPages: { owner: [], practitioner: [] },
};

const TABLES: Readonly<Record<string, AccessItemId>> = {
  appointments: "calendar-see",
  clients: "clients-contact",
  sessions: "clinical-chart",
  client_clinical_notes: "clinical-chart",
  record_keeping_sterile_items: "clinical-logs",
  record_keeping_exposure_incidents: "clinical-restricted",
  treatment_images: "photos-see",
  client_pricing: "payments-history",
  client_payment_methods: "payments-history",
  practice_expenses: "reports-see",
};

// The screens keep these from a practitioner, but the database would still answer them. Known since 0254.
// Closing one of them must remove it from this list.
const PRACTITIONER_CAN_STILL_READ = ["client_payment_methods", "client_pricing"];

let studio: SeededStudio;
let member: Awaited<ReturnType<typeof seedMember>>;
let memberVisit: string;
const serviceId = randomUUID();
const CONTACT = { phone: "+14165550123", email: "role-access-client@example.test" };
const DAY = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
const people: Record<"owner" | "practitioner" | "receptionist", string> = { owner: "", practitioner: "", receptionist: randomUUID() };

beforeAll(async () => {
  studio = await seedStudio("role-access");
  await adminQuery("update public.studios set timezone='UTC', buffer_minutes=0 where id=$1", [studio.studioId]);
  people.owner = studio.userId;
  member = await seedMember(studio, "role-access-m");
  people.practitioner = member.userId;
  await adminQuery("insert into auth.users (id,email) values ($1,$2)", [people.receptionist, `role-access-${people.receptionist.slice(0, 8)}@harness.local`]);
  await adminQuery("insert into public.studio_receptionists(studio_id,user_id,display_name,active) values ($1,$2,'Synthetic Front Desk',true)", [studio.studioId, people.receptionist]);
  const { studioId, clientId, practitionerId } = studio;
  const { sessionId, blockId } = await seedSession(studio);
  const account = `acct_${studioId.slice(0, 8)}`;
  await adminQuery("insert into public.client_pricing(studio_id,client_id,service_name,price_cents) values ($1,$2,'Synthetic service',12345)", [studioId, clientId]);
  await adminQuery("insert into public.studio_payment_settings(studio_id,stripe_account_id,stripe_account_status,stripe_charges_enabled,stripe_payouts_enabled,stripe_livemode) values ($1,$2,'enabled',true,true,false)", [studioId, account]);
  await adminQuery("insert into public.client_stripe_customers(client_id,studio_id,stripe_account_id,stripe_livemode,stripe_customer_id) values ($1,$2,$3,false,'cus_x')", [clientId, studioId, account]);
  await adminQuery("insert into public.client_payment_methods(studio_id,client_id,stripe_account_id,stripe_customer_id,stripe_payment_method_id,stripe_setup_intent_id,brand,last4,exp_month,exp_year) values ($1,$2,$3,'cus_x','pm_x','seti_x','visa','4242',12,2030)", [studioId, clientId, account]);
  await adminQuery("insert into public.appointments(studio_id,client_id,practitioner_id,starts_at,ends_at,duration_minutes,buffer_minutes_snapshot,blocked_ends_at) values ($1,$2,$3,now()+interval '2 days',now()+interval '2 days 1 hour',60,0,now()+interval '2 days 1 hour')", [studioId, clientId, practitionerId]);
  memberVisit = (await adminQuery("insert into public.appointments(studio_id,client_id,practitioner_id,starts_at,ends_at,duration_minutes,buffer_minutes_snapshot,blocked_ends_at) values ($1,$2,$3,now()+interval '3 days',now()+interval '3 days 1 hour',60,0,now()+interval '3 days 1 hour') returning id", [studioId, clientId, member.practitionerId])).rows[0].id;
  await adminQuery("update public.clients set phone=$2, email=$3 where id=$1", [clientId, CONTACT.phone, CONTACT.email]);
  await adminQuery("insert into public.services(id,studio_id,name,default_duration_minutes,active) values ($1,$2,'Synthetic service',60,true)", [serviceId, studioId]);
  await adminQuery("insert into public.studio_availability_default(studio_id,day_of_week,is_open,open_time,close_time) values ($1,$2,true,'11:00','15:00')", [studioId, new Date(`${DAY}T12:00:00Z`).getUTCDay()]);
  await adminQuery("insert into public.treatment_images(studio_id,client_id,session_id,session_block_id,storage_path,content_type,size_bytes) values ($1,$2,$3,$4,$5,'image/jpeg',10)", [studioId, clientId, sessionId, blockId, `${studioId}/${clientId}/synthetic.jpg`]);
  await adminQuery("insert into public.client_clinical_notes(client_id,studio_id,practitioner_id,kind,body) values ($1,$2,$3,'consultation','Synthetic clinical text')", [clientId, studioId, practitionerId]);
  await adminQuery("insert into public.record_keeping_sterile_items(studio_id,date_purchased,item_description,created_by_practitioner_id) values ($1,current_date,'Synthetic probes',$2)", [studioId, practitionerId]);
  await adminQuery("insert into public.record_keeping_exposure_incidents(studio_id,incident_date,exposed_person_full_name,exposure_details,created_by_practitioner_id) values ($1,current_date,'Synthetic Person','synthetic',$2)", [studioId, practitionerId]);
  await adminQuery("insert into public.practice_expenses(studio_id,created_by,client_request_id,incurred_on,category_key,total_cents,currency,payment_method) values ($1,$2,gen_random_uuid(),current_date,'rent',100,'CAD','cash')", [studioId, practitionerId]);
});

afterAll(async () => {
  await closePool();
});

async function readable(userId: string): Promise<string[]> {
  const found: string[] = [];
  for (const table of Object.keys(TABLES)) {
    const rows = await asRole("authenticated", async (q) => {
      await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId, role: "authenticated" })]);
      return (await q(`select 1 from public.${table} where studio_id = $1`, [studio.studioId])).rowCount ?? 0;
    });
    if (rows > 0) found.push(table);
  }
  return found.sort();
}

function promised(role: "owner" | "practitioner"): string[] {
  const allowed = new Set(roleAccess(role, LIVE).areas.flatMap((area) => area.items).filter((item) => item.level !== "no").map((item) => item.id));
  return Object.keys(TABLES).filter((table) => allowed.has(TABLES[table]!)).sort();
}

describe("the role preview and the database agree", () => {
  it("an owner reads every table the preview promises", async () => {
    expect(await readable(people.owner)).toEqual(promised("owner"));
    expect(promised("owner")).toEqual(Object.keys(TABLES).sort());
  });

  it("a practitioner reads what the preview promises, plus only the known exceptions", async () => {
    expect(await readable(people.practitioner)).toEqual([...promised("practitioner"), ...PRACTITIONER_CAN_STILL_READ].sort());
  });

  it("a receptionist reads none of it directly: the front desk commands are the only way in", async () => {
    expect(await readable(people.receptionist)).toEqual([]);
  });
});

const refusal = (attempt: Promise<unknown>) => attempt.then(() => "accepted", (error: { code?: string }) => error.code ?? String(error));

async function moveAsMember(visit: string, target: string | null = null): Promise<string> {
  const moved = await adminQuery(
    `select r.result from public.appointments a,
       lateral public.move_or_reassign_appointment(a.id, a.studio_id, $2::uuid, $3::uuid, a.starts_at, a.ends_at, a.starts_at + interval '7 days', false) r
     where a.id = $1`,
    [visit, member.practitionerId, target],
  );
  return moved.rows[0].result;
}

const blockAsMember = (practitionerId: string | null, hour: number) =>
  asUser(people.practitioner, (q) =>
    q("insert into public.studio_timed_blocks (studio_id, starts_at, ends_at, category, practitioner_id) values ($1,$2,$3,'break',$4)", [
      studio.studioId, `2031-06-10T${hour}:00:00Z`, `2031-06-10T${hour}:30:00Z`, practitionerId,
    ]));

const atDesk = (sql: string, params: unknown[]) => asUser(people.receptionist, (q) => q(sql, [studio.studioId, ...params]));

const DATABASE_CHECKS: Partial<Record<ProvedLimit, () => Promise<void>>> = {
  "calendar-see, receptionist": async () => {
    const calendar = await atDesk("select * from public.receptionist_calendar_v3($1, now(), now()+interval '31 days')", []);
    expect(calendar.rows.length).toBeGreaterThan(0);
    expect(calendar.fields.map((field) => field.name)).toEqual([
      "appointment_id", "starts_at", "ends_at", "status", "practitioner_id", "practitioner_display_name",
      "practitioner_color", "service_name", "display_name", "duration_minutes", "studio_timezone",
    ]);
  },
  "calendar-book, receptionist": async () => {
    const book = (start: string | Date, end: string | Date) =>
      atDesk("select * from public.receptionist_book_opening($1,$2,$3,$4,$5,$6)", [studio.clientId, serviceId, studio.practitionerId, start, end]);
    expect((await book(`${DAY}T03:00:00Z`, `${DAY}T04:00:00Z`)).rows[0].result).toBe("opening_unavailable");
    const open = await atDesk("select * from public.receptionist_find_openings($1,$2,$3,$4,$4)", [serviceId, studio.practitionerId, DAY]);
    expect((await book(open.rows[0].starts_at, open.rows[0].ends_at)).rows[0].result).toBe("created");
  },
  "calendar-change, practitioner": async () => {
    const colleagueVisit = (await adminQuery("select id from public.appointments where studio_id=$1 and practitioner_id=$2 order by starts_at limit 1", [studio.studioId, studio.practitionerId])).rows[0].id;
    expect(await moveAsMember(colleagueVisit)).toBe("not_authorized");
    expect(await moveAsMember(memberVisit, studio.practitionerId)).toBe("not_authorized");
    expect(await moveAsMember(memberVisit)).not.toBe("not_authorized");
  },
  "calendar-block, practitioner": async () => {
    const ownSchedules = (on: boolean) => adminQuery("update public.studios set practitioner_capacity_enabled=$2 where id=$1", [studio.studioId, on]);
    expect(await refusal(blockAsMember(null, 10))).toBe("42501");
    await ownSchedules(true);
    try {
      expect(await refusal(blockAsMember(null, 11))).toBe("42501");
      expect(await refusal(blockAsMember(studio.practitionerId, 12))).toBe("42501");
      expect(await refusal(blockAsMember(member.practitionerId, 13))).toBe("accepted");
    } finally {
      await ownSchedules(false);
    }
  },
  "clients-find, receptionist": async () => {
    const found = await atDesk("select * from public.receptionist_booking_clients_v3($1,$2,11)", [CONTACT.email]);
    expect(found.fields.map((field) => field.name)).toEqual(["client_id", "display_name", "contact_hint"]);
    expect(found.rows).toHaveLength(1);
    expect(found.rows[0].contact_hint).toContain("•••");
    for (const full of Object.values(CONTACT)) expect(JSON.stringify(found.rows)).not.toContain(full);
  },
  "clients-contact, receptionist": async () => {
    const contact = await atDesk("select * from public.receptionist_appointment_contact($1,$2)", [memberVisit]);
    expect(contact.fields.map((field) => field.name)).toEqual(["phone", "email"]);
    expect(contact.rows).toEqual([CONTACT]);
    expect((await atDesk("select * from public.receptionist_appointment_contact($1,$2)", [randomUUID()])).rows).toEqual([]);
  },
};

describe("the limits next to a line hold in the database", () => {
  it("has a check for each limit listed as proved here", () => {
    expect(Object.keys(DATABASE_CHECKS).sort()).toEqual(limitsProvedBy("database"));
  });

  it.each(limitsProvedBy("database").map((name) => [name, LIMITS[name].says] as const))("%s: %s", async (name) => {
    await DATABASE_CHECKS[name]!();
  });
});
