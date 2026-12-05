import { test, expect, type Page, type Locator } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eMember,
  seedE2eClient,
  setStudioCapacityEnabled,
  setStudioCapacityBookingEnabled,
  seedPractitionerDefault,
  seedStudioWideDefault,
  seedServiceEligibility,
  getE2eServiceId,
  getOwnerPractitionerId,
  getSourceReservationKeys,
  setStudioTimezone,
  sql,
  type E2eSeed,
} from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";

// HON-48 team day view: one column per working practitioner, each under a
// header bar in that practitioner's colour, with their own appointments and
// their own off-hours, breaks and blocks greyed in their own column.
//
// Five SYNTHETIC practitioners in America/Los_Angeles on a fresh local studio.
// Synthetic names only; no real reference layout, client or invitation.
//
// What this proves, per column, against the rendered page AND the rows:
//   * five simultaneous appointments, one per practitioner, each in its own
//     column at the same height;
//   * each practitioner's individual hours, scoped lunch block and scoped
//     sterilization break greyed in that column only;
//   * a late-evening appointment whose UTC instant is on the NEXT date stays on
//     its Los Angeles date, at its local time, and is absent from the next day;
//   * a conflicting booking for the same practitioner is refused by the
//     database while the other four practitioners hold the same time;
//   * a click in a column drafts a booking for that column's practitioner; a
//     member sees the same columns and may create only in their own.

test.describe.configure({ mode: "serial" });

const TZ = "America/Los_Angeles";
const GRID_START_HOUR = 6; // calendar-constants HOUR_START; 1px = 1 minute.

type Practitioner = {
  key: "ana" | "bo" | "cy" | "di" | "ed";
  id: string;
  name: string;
  color: string;
  open: string;
  close: string;
  email?: string;
};

let seed: E2eSeed;
let day: string;
let nextDay: string;
let roster: Practitioner[];
const booking = new Map<string, { id: string; clientName: string }>();
let late: { id: string; clientName: string };

const byKey = (key: Practitioner["key"]) => roster.find((p) => p.key === key)!;

async function insertAppointment(practitionerId: string, clientId: string, serviceId: string, date: string, local: string) {
  const [row] = await sql<{ id: string }>(
    "insert into public.appointments " +
    "(id,studio_id,client_id,practitioner_id,service_id,starts_at,ends_at,duration_minutes,buffer_minutes_snapshot,blocked_ends_at,status) " +
    "select gen_random_uuid(),$1,$2,$3,$4,start_at,start_at+interval '30 minutes',30,0,start_at+interval '30 minutes','confirmed' " +
    "from (select ($5::date + $6::time) at time zone $7 as start_at) t returning id",
    [seed.studioId, clientId, practitionerId, serviceId, date, local, TZ],
  );
  return row.id;
}

async function clientName(clientId: string): Promise<string> {
  const [row] = await sql<{ name: string }>("select name from public.clients where studio_id=$1 and id=$2", [seed.studioId, clientId]);
  return row.name;
}

function column(page: Page, practitionerId: string): Locator {
  return page.locator(`[data-testid="team-day-column"][data-practitioner-id="${practitionerId}"]`);
}
function header(page: Page, practitionerId: string): Locator {
  return page.locator(`[data-testid="team-day-column-header"][data-practitioner-id="${practitionerId}"]`);
}
function card(scope: Locator, name: string): Locator {
  return scope.getByRole("button").filter({ hasText: name });
}
async function tints(scope: Locator): Promise<string[]> {
  return scope.locator("[data-availability-tint]").evaluateAll((els) =>
    els.map((el) => `${(el as HTMLElement).style.top}+${(el as HTMLElement).style.height}`),
  );
}
// Grid offset of the start of a local "HH:MM", in px (= minutes).
const offset = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h - GRID_START_HOUR) * 60 + m;
};

test.beforeAll(async () => {
  seed = await seedE2eStudio();
  await setStudioTimezone(seed.studioId, TZ);
  await setStudioCapacityEnabled(seed.studioId, true);
  await setStudioCapacityBookingEnabled(seed.studioId, true);
  // A week ahead, so every appointment is upcoming and the break rule
  // materializes; the date is derived from the clock, never hard-coded.
  const [d] = await sql<{ day: string; next: string; dow: number }>(
    "select ((now() at time zone $1)::date+7)::text as day, ((now() at time zone $1)::date+8)::text as next, " +
    "extract(dow from ((now() at time zone $1)::date+7))::int as dow",
    [TZ],
  );
  day = d.day;
  nextDay = d.next;

  const ownerId = await getOwnerPractitionerId(seed.studioId);
  const members = [];
  for (let i = 0; i < 4; i++) members.push(await seedE2eMember(seed));
  roster = [
    { key: "ana", id: ownerId, name: `Synthetic Ana ${seed.runId}`, color: "teal", open: "09:00", close: "17:00" },
    { key: "bo", id: members[0].practitionerId, email: members[0].email, name: `Synthetic Bo ${seed.runId}`, color: "amber", open: "12:00", close: "22:00" },
    { key: "cy", id: members[1].practitionerId, email: members[1].email, name: `Synthetic Cy ${seed.runId}`, color: "violet", open: "07:00", close: "13:00" },
    { key: "di", id: members[2].practitionerId, email: members[2].email, name: `Synthetic Di ${seed.runId}`, color: "sky", open: "10:00", close: "18:00" },
    { key: "ed", id: members[3].practitionerId, email: members[3].email, name: `Synthetic Ed ${seed.runId}`, color: "rose", open: "09:00", close: "17:00" },
  ];
  const serviceId = await getE2eServiceId(seed.studioId);
  for (const p of roster) {
    await sql("update public.practitioners set display_name=$3, color=$4 where studio_id=$1 and id=$2", [seed.studioId, p.id, p.name, p.color]);
    await seedPractitionerDefault(seed.studioId, p.id, d.dow, true, p.open, p.close);
    await seedServiceEligibility(seed.studioId, serviceId, p.id);
    // Five simultaneous 12:00 appointments, one per practitioner.
    const { clientId } = await seedE2eClient(seed);
    booking.set(p.id, { id: await insertAppointment(p.id, clientId, serviceId, day, "12:00"), clientName: await clientName(clientId) });
  }
  // Bo's late-evening appointment: 21:00 Los Angeles is the next UTC date.
  const { clientId: lateClient } = await seedE2eClient(seed);
  late = { id: await insertAppointment(byKey("bo").id, lateClient, serviceId, day, "21:00"), clientName: await clientName(lateClient) };
  // Di's own lunch block and Ed's own sterilization break.
  await sql(
    "insert into public.studio_timed_blocks (studio_id,practitioner_id,created_by,starts_at,ends_at,category,private_note) " +
    "select $1,$2,$2,s,s+interval '1 hour','lunch',$3 from (select ($4::date + time '13:00') at time zone $5 as s) t",
    [seed.studioId, byKey("di").id, `team-day-lunch-${seed.runId}`, day, TZ],
  );
  await sql(
    "select public.create_recurring_break_rule_and_materialize($1,'Sterilization',$2::int[],'15:00','15:30',true,$3,$4::date,$5)",
    [seed.studioId, `{${d.dow}}`, ownerId, nextDay, byKey("ed").id],
  );
  // BLOCK-SCOPE F3: a studio-wide block (practitioner_id NULL), the row today's
  // calendar drag-to-block writes. It closes 16:00-16:30 for every practitioner.
  await sql(
    "insert into public.studio_timed_blocks (studio_id,practitioner_id,created_by,starts_at,ends_at,category,private_note) " +
    "select $1,null,$2,s,s+interval '30 minutes','other',null from (select ($3::date + time '16:00') at time zone $4 as s) t",
    [seed.studioId, ownerId, day, TZ],
  );
});

test("the rows the view must show: five simultaneous, one late across UTC midnight, scoped block and break", async () => {
  const rows = await sql<{ practitioner_id: string; local: string; utc_date: string }>(
    "select practitioner_id, to_char(starts_at at time zone $2, 'YYYY-MM-DD HH24:MI') as local, " +
    "to_char(starts_at at time zone 'UTC', 'YYYY-MM-DD') as utc_date from public.appointments where studio_id=$1 order by starts_at, practitioner_id",
    [seed.studioId, TZ],
  );
  expect(rows).toHaveLength(6);
  expect(rows.filter((r) => r.local === `${day} 12:00`).map((r) => r.practitioner_id).sort()).toEqual(roster.map((p) => p.id).sort());
  const lateRow = rows.find((r) => r.local === `${day} 21:00`)!;
  expect(lateRow.practitioner_id).toBe(byKey("bo").id);
  expect(lateRow.utc_date).toBe(nextDay); // the UTC instant is on the next date
  const [scope] = await sql<{ block: string; brk: string }>(
    "select (select practitioner_id::text from public.studio_timed_blocks where studio_id=$1 and category='lunch') as block, " +
    "(select string_agg(distinct practitioner_id::text, ',') from public.studio_recurring_break_occurrences where studio_id=$1 and occurrence_date=$2::date) as brk",
    [seed.studioId, day],
  );
  expect(scope).toEqual({ block: byKey("di").id, brk: byKey("ed").id });
});

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 1000 } });

  test("five practitioner columns with coloured headers, correct attribution, own off-time, LA times", async ({ page }) => {
    await loginAsOwner(page, seed);
    await page.goto(`/calendar?view=day&day=${day}`);
    await expect(page.getByTestId("team-day-view")).toHaveAttribute("data-date", day);
    await expect(page.getByTestId("calendar-view-day")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("team-day-column")).toHaveCount(5);
    await expect(page.getByTestId("team-day-not-working")).toHaveCount(0);

    // Headers: name printed on a bar in the practitioner's own colour.
    const backgrounds = new Set<string>();
    for (const p of roster) {
      const h = header(page, p.id);
      await expect(h).toContainText(p.name);
      await expect(h).toHaveAttribute("data-color", new RegExp(p.color, "i"));
      backgrounds.add(await h.evaluate((el) => getComputedStyle(el).backgroundColor));
    }
    expect(backgrounds.size).toBe(5);
    await expect(header(page, byKey("bo").id)).toContainText("12:00 PM – 10:00 PM");
    await expect(header(page, byKey("cy").id)).toContainText("7:00 AM – 1:00 PM");

    // Attribution: each client in exactly its practitioner's column, all five
    // simultaneous cards at the same height (12:00 local).
    const tops: number[] = [];
    for (const p of roster) {
      const own = booking.get(p.id)!;
      const col = column(page, p.id);
      await expect(card(col, own.clientName)).toHaveCount(1);
      for (const other of roster.filter((o) => o.id !== p.id)) {
        await expect(card(column(page, other.id), own.clientName)).toHaveCount(0);
      }
      const colBox = (await col.boundingBox())!;
      const cardBox = (await card(col, own.clientName).boundingBox())!;
      tops.push(Math.round(cardBox.y - colBox.y));
      // In-card practitioner tag is dropped: the header names the column.
      await expect(card(col, own.clientName).locator("[data-practitioner-tag]")).toHaveCount(0);
    }
    expect(new Set(tops)).toEqual(new Set([offset("12:00")]));

    // Late evening: 21:00 Los Angeles, in Bo's column at 21:00 on the grid.
    const bo = column(page, byKey("bo").id);
    const lateCard = card(bo, late.clientName);
    await expect(lateCard).toHaveCount(1);
    await expect(lateCard).toContainText("9:00");
    const boBox = (await bo.boundingBox())!;
    expect(Math.round((await lateCard.boundingBox())!.y - boBox.y)).toBe(offset("21:00"));

    // Individual off-time: each column greys its own hours outside open-close.
    for (const p of roster) {
      const before = offset(p.open);
      const after = offset(p.close);
      const expected = [...(before > 0 ? [`0px+${before}px`] : []), `${after}px+${1020 - after}px`];
      expect(await tints(column(page, p.id))).toEqual(expected);
    }
    // Scoped lunch only in Di's column; scoped sterilization only in Ed's.
    for (const p of roster) {
      await expect(column(page, p.id).getByTitle(/^Lunch/)).toHaveCount(p.key === "di" ? 1 : 0);
      await expect(column(page, p.id).getByTitle(/^Sterilization/)).toHaveCount(p.key === "ed" ? 1 : 0);
      // BLOCK-SCOPE F3: scoped blocks say whose they are; the studio-wide
      // block greys EVERY column and says so.
      if (p.key === "di") await expect(column(page, p.id).getByTitle(/^Lunch/)).toHaveAttribute("title", new RegExp(`· Only ${p.name}$`));
      if (p.key === "ed") await expect(column(page, p.id).getByTitle(/^Sterilization/)).toHaveAttribute("title", `Sterilization · Only ${p.name}`);
      await expect(column(page, p.id).getByTitle("Unavailable · All practitioners", { exact: true })).toHaveCount(1);
    }

    await page.screenshot({ path: test.info().outputPath("team-day-desktop.png"), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    // The next Los Angeles day does not show the late appointment, even
    // though its UTC instant falls on that date.
    await page.getByTestId("calendar-next").click();
    await expect(page.getByTestId("team-day-view")).toHaveAttribute("data-date", nextDay);
    await expect(page.getByRole("button").filter({ hasText: late.clientName })).toHaveCount(0);
  });

  test("a conflicting booking for the same practitioner is refused; the other columns hold the same time", async ({ page }) => {
    const ana = byKey("ana");
    const serviceId = await getE2eServiceId(seed.studioId);
    const { clientId } = await seedE2eClient(seed);
    const count = async () => Number((await sql<{ n: number }>(
      "select count(*)::int as n from public.appointments where studio_id=$1 and practitioner_id=$2 and status='confirmed'",
      [seed.studioId, ana.id],
    ))[0].n);
    const before = await count();
    // 12:15 overlaps Ana's own 12:00-12:30: the per-practitioner reservation
    // exclusion refuses it (23P01), while Bo..Ed hold 12:00 in the same studio.
    await expect(insertAppointment(ana.id, clientId, serviceId, day, "12:15")).rejects.toMatchObject({ code: "23P01" });
    expect(await count()).toBe(before);
    // Control: the same insert for Ana at a free time is accepted, so the
    // refusal above is the overlap and nothing else.
    const { clientId: controlClient } = await seedE2eClient(seed);
    await insertAppointment(ana.id, controlClient, serviceId, day, "14:00");
    expect(await count()).toBe(before + 1);

    await loginAsOwner(page, seed);
    await page.goto(`/calendar?view=day&day=${day}`);
    await expect(card(column(page, ana.id), await clientName(clientId))).toHaveCount(0);
    for (const p of roster) await expect(card(column(page, p.id), booking.get(p.id)!.clientName)).toHaveCount(1);
  });

  test("a click in a practitioner's column drafts a booking for that practitioner", async ({ page }) => {
    const di = byKey("di");
    await loginAsOwner(page, seed);
    await page.goto(`/calendar?view=day&day=${day}`);
    const col = column(page, di.id);
    const box = (await col.boundingBox())!;
    // 15:00 local in Di's open, empty afternoon.
    await col.scrollIntoViewIfNeeded();
    const target = col.getByRole("button", { name: `Open quick-book draft for ${di.name} on ${day}` });
    await target.click({ position: { x: box.width / 2, y: offset("15:00") + 5 } });
    const drawer = page.getByRole("dialog", { name: "New appointment", exact: true });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("combobox", { name: "Practitioner", exact: true })).toHaveValue(di.id);
  });

  // Members read every appointment in their studio today (0172
  // appointments_member_select = is_studio_member), so the day view shows a
  // member the same five columns the week view already shows them.
  test("a member sees the same columns and may create only in their own column", async ({ page }) => {
    const bo = byKey("bo");
    await loginByMagicLink(page, bo.email!);
    await page.goto(`/calendar?view=day&day=${day}`);
    await expect(page.getByTestId("team-day-column")).toHaveCount(5);
    for (const p of roster) {
      await expect(card(column(page, p.id), booking.get(p.id)!.clientName)).toHaveCount(1);
      await expect(column(page, p.id).getByRole("button", { name: /^Open quick-book draft for / })).toHaveCount(p.id === bo.id ? 1 : 0);
    }
  });
});

// HON-48 (Sam decision 17): Day is the INITIAL view for a team studio. Only an
// entry with no calendar parameter is affected; every explicit link keeps its
// meaning, which is how a user's remembered view survives. Permissions are
// untouched, so a member lands on the same columns as the owner.
test.describe("initial view", () => {
  test.use({ viewport: { width: 1280, height: 1000 } });
  const todayLA = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());

  test("a bare /calendar opens the team Day view for the owner and for a member", async ({ page }) => {
    await loginAsOwner(page, seed);
    await page.goto("/calendar");
    await expect(page.getByTestId("team-day-view")).toHaveAttribute("data-date", todayLA());
    await expect(page.getByTestId("calendar-view-day")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("team-day-column")).toHaveCount(5);
  });

  test("a member's bare /calendar shows the same five columns as the owner", async ({ page }) => {
    const bo = byKey("bo");
    await loginByMagicLink(page, bo.email!);
    await page.goto("/calendar");
    await expect(page.getByTestId("team-day-view")).toBeVisible();
    await expect(page.getByTestId("team-day-column")).toHaveCount(5);
  });

  test("explicit links keep their meaning: ?view=week, ?week=, ?day= and ?view=month are not sent to Day", async ({ page }) => {
    await loginAsOwner(page, seed);
    for (const url of ["/calendar?view=week", `/calendar?week=${day}`, `/calendar?day=${day}`, "/calendar?view=month"]) {
      await page.goto(url);
      await expect(page.getByTestId("calendar-view-day"), url).not.toHaveAttribute("aria-current", "page");
      await expect(page.getByTestId("team-day-view"), url).toHaveCount(0);
    }
  });

  test("Day, then Week, then Today stays on the week (Today does not re-enter the default)", async ({ page }) => {
    await loginAsOwner(page, seed);
    await page.goto("/calendar");
    await expect(page.getByTestId("team-day-view")).toBeVisible();
    await page.getByTestId("calendar-view-week").click();
    await expect(page.getByTestId("calendar-view-week")).toHaveAttribute("aria-current", "page");
    await page.getByTestId("calendar-today").click();
    await expect(page.getByTestId("calendar-view-week")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("team-day-view")).toHaveCount(0);
  });

  test("a studio that is not a team calendar still OPENS on the week, and a lone practitioner has a one-column Day view", async ({ page }) => {
    const solo = await seedE2eStudio();
    await loginAsOwner(page, solo);
    await page.goto("/calendar");
    await expect(page.getByTestId("calendar-view-week")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("team-day-view")).toHaveCount(0);
    // The Day tab is offered (capacity off, exactly one active practitioner), not only reachable by URL.
    await expect(page.getByTestId("calendar-view-day")).toHaveCount(1);
    // HON-48: one active practitioner has the Day view, one compact column, capacity off or on.
    await page.goto("/calendar?view=day");
    await expect(page.getByTestId("team-day-view")).toHaveAttribute("data-column-count", "1");
    await setStudioCapacityEnabled(solo.studioId, true);
    await page.goto("/calendar");
    await expect(page.getByTestId("calendar-view-week")).toHaveAttribute("aria-current", "page");
    await page.goto("/calendar?view=day");
    await expect(page.getByTestId("team-day-view")).toHaveAttribute("data-column-count", "1");
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("columns scroll inside the day view, never the page; each card still opens", async ({ page }) => {
    await loginAsOwner(page, seed);
    await page.goto(`/calendar?view=day&day=${day}`);
    const view = page.getByTestId("team-day-view");
    await expect(view).toBeVisible();
    await expect(page.getByTestId("team-day-column-header")).toHaveCount(5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await view.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath("team-day-phone.png") });

    const ed = byKey("ed");
    await header(page, ed.id).scrollIntoViewIfNeeded();
    await expect(header(page, ed.id)).toBeInViewport();
    const edCard = card(column(page, ed.id), booking.get(ed.id)!.clientName);
    await edCard.scrollIntoViewIfNeeded();
    await edCard.tap();
    const preview = page.getByRole("dialog", { name: /appointment preview/i });
    await expect(preview.getByRole("heading", { name: booking.get(ed.id)!.clientName, exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
});

// HON-48 F1 (held for Sam's rule): who a NEW calendar quick block applies to
// under practitioner capacity. The owner states it ("All practitioners" or
// "Only <name>"); a member's block closes only their own time. Times avoid
// every seeded row: Di 17:00-17:30 (Di works to 18:00), Bo 18:00-18:30.
//
// The MEMBER case needs the member insert policy widened to allow
// practitioner_id = self (unnumbered artifact
// machines/HON48-F1-member-scoped-block-insert-policy.UNNUMBERED.sql). Without
// it the database refuses the row and the drawer shows "This block could not
// be saved for you only. Ask the studio owner to add it." It ships together
// with that migration or not at all.
test.describe("F1: quick block scope", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  const blockDrawer = (page: Page) => page.getByRole("dialog", { name: "Block time" });
  const blockAt = async (local: string) =>
    sql<{ id: string; practitioner_id: string | null }>(
      "select id, practitioner_id from public.studio_timed_blocks where studio_id=$1 and starts_at = ($2::date + $3::time) at time zone $4",
      [seed.studioId, day, local, TZ],
    );
  async function openBlockDrawer(page: Page) {
    await page.goto(`/calendar?day=${day}&layout=grid`); // the phone's "+" belongs to the time-grid layout (#1764)
    await page.getByRole("button", { name: "Add appointment or block time" }).tap();
    await page.getByRole("dialog", { name: "Choose action for selected time" }).getByRole("button", { name: "Block time" }).tap();
    const drawer = blockDrawer(page);
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText(day, { exact: true })).toBeVisible();
    return drawer;
  }

  test("By practitioner week and Month: the owner can still block time, and must choose who it blocks", async ({ page }) => {
    await loginAsOwner(page, seed);
    for (const url of [`/calendar?view=week&day=${day}`, `/calendar?view=month&month=${day.slice(0, 8)}01&day=${day}`]) {
      await page.goto(url);
      await page.getByRole("button", { name: "Block time", exact: true }).tap();
      const drawer = blockDrawer(page);
      await expect(drawer).toBeVisible();
      await expect(drawer.getByText(day, { exact: true })).toBeVisible();
      await expect(drawer.getByLabel("Applies to").locator("option")).toHaveText(["Choose who this blocks", "All practitioners", ...roster.map((p) => `Only ${p.name}`)]);
      await drawer.getByRole("button", { name: "Save block" }).tap();
      await expect(drawer.getByRole("alert")).toHaveText("Choose who this block applies to.");
      await page.keyboard.press("Escape");
    }
  });

  test("the owner must choose; Only Di closes Di's time alone", async ({ page }) => {
    const di = byKey("di");
    await loginAsOwner(page, seed);
    const drawer = await openBlockDrawer(page);
    await drawer.getByLabel("Start", { exact: true }).fill("17:00");
    await drawer.getByLabel("End", { exact: true }).fill("17:30");
    const appliesTo = drawer.getByLabel("Applies to");
    await expect(appliesTo).toHaveValue("");
    await expect(appliesTo.locator("option")).toHaveText(["Choose who this blocks", "All practitioners", ...roster.map((p) => `Only ${p.name}`)]);

    await drawer.getByRole("button", { name: "Save block" }).tap();
    await expect(drawer.getByRole("alert")).toHaveText("Choose who this block applies to.");
    expect(await blockAt("17:00")).toHaveLength(0);

    await appliesTo.selectOption({ label: `Only ${di.name}` });
    await drawer.getByRole("button", { name: "Save block" }).tap();
    await expect(drawer).toHaveCount(0);
    await expect.poll(async () => (await blockAt("17:00")).map((r) => r.practitioner_id)).toEqual([di.id]);
    const [row] = await blockAt("17:00");
    expect(await getSourceReservationKeys("timed_block", row.id)).toEqual([di.id]);

    await page.goto(`/calendar?view=day&day=${day}`);
    for (const p of roster) {
      await expect(column(page, p.id).getByTitle(`Unavailable · Only ${di.name}`, { exact: true })).toHaveCount(p.key === "di" ? 1 : 0);
    }
  });

  test("a member's block closes only their own time; no studio-wide choice is offered", async ({ page }) => {
    const bo = byKey("bo");
    await loginByMagicLink(page, bo.email!);
    const drawer = await openBlockDrawer(page);
    await expect(drawer.getByLabel("Applies to")).toHaveCount(0);
    await expect(drawer.getByText(`Blocks only your time (${bo.name}). Other practitioners stay bookable.`)).toBeVisible();
    await drawer.getByLabel("Start", { exact: true }).fill("18:00");
    await drawer.getByLabel("End", { exact: true }).fill("18:30");
    await drawer.getByRole("button", { name: "Save block" }).tap();
    await expect(drawer).toHaveCount(0);
    await expect.poll(async () => (await blockAt("18:00")).map((r) => r.practitioner_id)).toEqual([bo.id]);
    const [row] = await blockAt("18:00");
    expect(await getSourceReservationKeys("timed_block", row.id)).toEqual([bo.id]);

    await page.goto(`/calendar?view=day&day=${day}`);
    for (const p of roster) {
      await expect(column(page, p.id).getByTitle(`Unavailable · Only ${bo.name}`, { exact: true })).toHaveCount(p.key === "bo" ? 1 : 0);
    }
  });
});

// The Block time button (by-practitioner week, day, month) must hand the drawer the SAME server-resolved acting
// practitioner and studio as the time-grid paths: a member can only block their own time, an owner must choose.
async function blockFromButton(page: Page, url: string, local: string, tap: boolean) {
  const press = (l: Locator) => (tap ? l.tap() : l.click());
  await page.goto(url);
  await press(page.getByRole("button", { name: "Block time", exact: true }));
  const drawer = page.getByRole("dialog", { name: "Block time" });
  await expect(drawer).toBeVisible();
  await drawer.getByLabel("Start", { exact: true }).fill(local);
  const [h, m] = local.split(":").map(Number);
  const end = h * 60 + m + 30;
  await drawer.getByLabel("End", { exact: true }).fill(`${String(Math.floor(end / 60)).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}`);
  return { drawer, press };
}
const rowsAt = (local: string) => sql<{ id: string; practitioner_id: string | null; studio_id: string }>(
  "select id, practitioner_id, studio_id from public.studio_timed_blocks where studio_id=$1 and starts_at = ($2::date + $3::time) at time zone $4",
  [seed.studioId, day, local, TZ],
);
function blockButtonTests(tap: boolean, times: { member: string; owner: string; day: string }) {
  test("Block time button: a member's block lands on their own column in this studio, with no studio-wide choice", async ({ page }) => {
    const cy = byKey("cy");
    await loginByMagicLink(page, cy.email!);
    // Let the practitioner start a block before the sidebar finishes restoring their own column.
    // Deliver the real navigation after the edit, so both phone and desktop exercise the same transition.
    const ownWeek = (url: URL) => url.pathname === "/calendar" && url.searchParams.get("people") === cy.id;
    let releaseNavigation!: () => void;
    const editing = new Promise<void>((resolve) => { releaseNavigation = resolve; });
    await page.route(ownWeek, async (route) => {
      await editing;
      await route.fallback();
    });
    const { drawer, press } = await blockFromButton(page, `/calendar?view=week&day=${day}`, times.member, tap)
      .finally(releaseNavigation);
    await expect(page).toHaveURL(ownWeek);
    await expect(page.getByRole("button", { name: "Block time", exact: true })).toHaveCount(0);
    await expect(drawer.getByLabel("Start", { exact: true })).toHaveValue(times.member);
    await expect(drawer.getByLabel("Applies to")).toHaveCount(0);
    await press(drawer.getByRole("button", { name: "Save block" }));
    await expect(drawer).toHaveCount(0);
    await expect.poll(async () => (await rowsAt(times.member)).map((r) => [r.practitioner_id, r.studio_id])).toEqual([[cy.id, seed.studioId]]);
  });
  test("Block time button on the day: the owner chooses Only Ed and it lands on Ed in this studio", async ({ page }) => {
    const ed = byKey("ed");
    await loginAsOwner(page, seed);
    const { drawer, press } = await blockFromButton(page, `/calendar?view=day&day=${day}`, times.owner, tap);
    await drawer.getByLabel("Applies to").selectOption({ label: `Only ${ed.name}` });
    await press(drawer.getByRole("button", { name: "Save block" }));
    await expect(drawer).toHaveCount(0);
    await expect.poll(async () => (await rowsAt(times.owner)).map((r) => [r.practitioner_id, r.studio_id])).toEqual([[ed.id, seed.studioId]]);
  });
}

test.describe("Block time follows the phone time grid's selected day", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("changing the weekday on the phone grid, then Block time, opens on THAT day (no stale-date button beside the grid)", async ({ page }) => {
    await loginAsOwner(page, seed);
    await page.goto(`/calendar?view=week&day=${day}&layout=grid`);
    // The page-level Block time button keeps the day the page loaded on, so it must not sit beside this grid.
    await expect(page.getByRole("button", { name: "Block time", exact: true })).toHaveCount(0);
    const pills = page.locator("button[data-selected]");
    const selectedIndex = await pills.evaluateAll((els) => els.findIndex((e) => e.getAttribute("data-selected") === "true"));
    expect(selectedIndex).toBeGreaterThanOrEqual(0);
    const delta = selectedIndex > 0 ? -1 : 1;
    const other = new Date(Date.parse(`${day}T12:00:00Z`) + delta * 86400000).toISOString().slice(0, 10);
    await pills.nth(selectedIndex + delta).tap();
    await expect(pills.nth(selectedIndex + delta)).toHaveAttribute("data-selected", "true");
    await page.getByRole("button", { name: "Add appointment or block time" }).tap();
    await page.getByRole("dialog", { name: "Choose action for selected time" }).getByRole("button", { name: "Block time" }).tap();
    const drawer = page.getByRole("dialog", { name: "Block time" });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText(other, { exact: true })).toBeVisible();
    await expect(drawer.getByText(day, { exact: true })).toHaveCount(0);
  });

  // The phone's week view loads on a MONDAY; the person switches to WEDNESDAY and saves a block. It must land on Wednesday, for the
  // chosen practitioner, in the row and on the screen after a refresh.
  const mondayOnOrAfter = (from: string) => {
    const d = new Date(`${from}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7));
    return d.toISOString().slice(0, 10);
  };
  const plusDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  async function mondayToWednesdayBlock(page: Page, who: { id: string; name: string }, owner: boolean, start: string) {
    const [sh, sm] = start.split(":").map(Number);
    const end = `${String(sh).padStart(2, "0")}:${String(sm + 30).padStart(2, "0")}`;
    const monday = mondayOnOrAfter(day);
    const wednesday = plusDays(monday, 2);
    const reason = `Phone check ${who.name}`;
    await page.goto(`/calendar?view=week&day=${monday}&layout=grid`);
    await expect(page.getByRole("button", { name: "Block time", exact: true })).toHaveCount(0); // no stale-day button beside the grid
    await page.locator("button[data-selected]").filter({ has: page.locator("span", { hasText: /^Wed$/i }) }).tap();
    await expect(page.locator('button[data-selected="true"]').filter({ has: page.locator("span", { hasText: /^Wed$/i }) })).toHaveCount(1);
    await page.getByRole("button", { name: "Add appointment or block time" }).tap();
    await page.getByRole("dialog", { name: "Choose action for selected time" }).getByRole("button", { name: "Block time" }).tap();
    const drawer = page.getByRole("dialog", { name: "Block time" });
    await expect(drawer.getByText(wednesday, { exact: true })).toBeVisible();
    await expect(drawer.getByText(monday, { exact: true })).toHaveCount(0);
    await drawer.getByLabel("Start", { exact: true }).fill(start);
    await drawer.getByLabel("End", { exact: true }).fill(end);
    await drawer.locator("input").nth(2).fill(reason);
    if (owner) await drawer.getByLabel("Applies to").selectOption({ label: `Only ${who.name}` });
    else await expect(drawer.getByLabel("Applies to")).toHaveCount(0);
    await drawer.getByRole("button", { name: "Save block" }).tap();
    await expect(drawer).toHaveCount(0);
    const rows = () => sql<{ d: string; practitioner_id: string | null; studio_id: string }>(
      "select to_char(starts_at at time zone $2,'YYYY-MM-DD HH24:MI') as d, practitioner_id, studio_id from public.studio_timed_blocks where studio_id=$1 and private_note=$3",
      [seed.studioId, TZ, reason],
    );
    await expect.poll(async () => (await rows()).map((r) => [r.d, r.practitioner_id, r.studio_id])).toEqual([[`${wednesday} ${start}`, who.id, seed.studioId]]);
    await page.goto(`/calendar?view=week&day=${wednesday}&layout=grid`);
    // A member's view does not carry the private note, so find the block by its time on the Wednesday timeline.
    const saved = page.locator("button[title]").filter({ hasText: new RegExp(`${sh - 12}:00 PM|${start}`) }).first();
    await saved.scrollIntoViewIfNeeded();
    await expect(saved).toBeVisible();
    await page.screenshot({ path: `${process.env.EV_DIR ?? "test-results"}/phone-monday-to-wednesday-${owner ? "owner" : "practitioner"}.png` });
    return { monday, wednesday };
  }
  test("phone week: Monday to Wednesday, the owner picks one practitioner, and the block lands on Wednesday for them", async ({ page }) => {
    const ed = byKey("ed");
    await loginAsOwner(page, seed);
    await mondayToWednesdayBlock(page, { id: ed.id, name: ed.name }, true, "15:00");
  });
  test("phone week: Monday to Wednesday, a practitioner's block lands on Wednesday on their own schedule", async ({ page }) => {
    const cy = byKey("cy");
    await loginByMagicLink(page, cy.email!);
    await mondayToWednesdayBlock(page, { id: cy.id, name: cy.name }, false, "17:00"); // a different time from the owner's test, so the two blocks never overlap
  });
});

test.describe("Block time button on desktop", () => {
  test.use({ viewport: { width: 1280, height: 1000 } });
  blockButtonTests(false, { member: "19:00", owner: "19:30", day });
});
test.describe("Block time button on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  blockButtonTests(true, { member: "20:00", owner: "20:30", day });
});

test("finds a colleague's opening on another day and books the exact previewed slot", async ({ page }) => {
  const target = byKey("bo");
  const { clientId } = await seedE2eClient(seed);
  const bookingClient = await clientName(clientId);
  const [{ id: service }] = await sql<{ id: string }>(
    `insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active)
     values ($1, 'Synthetic 45-minute session', 'electrolysis', 45, 0, true) returning id`,
    [seed.studioId],
  );
  await seedServiceEligibility(seed.studioId, service, target.id);
  const weekday = new Date(nextDay + "T12:00:00Z").getUTCDay();
  await seedPractitionerDefault(seed.studioId, target.id, weekday, true, "13:00", "13:45");
  await loginAsOwner(page, seed);
  async function previewOpening(page: Page) {
    await page.goto(`/calendar?view=day&day=${day}`);
    await expect(page.getByTestId("team-day-column-header")).toHaveCount(5);
    await page.getByRole("button", { name: "Find time", exact: true }).click();
    const sidebar = page.getByTestId("calendar-sidebar");
    await sidebar.getByRole("combobox", { name: "Service", exact: true }).selectOption(service);
    await sidebar.getByRole("combobox", { name: "Practitioner", exact: true }).selectOption(target.id);
    await sidebar.getByLabel("From", { exact: true }).fill(nextDay);
    await sidebar.getByLabel("Through", { exact: true }).fill(nextDay);
    await sidebar.getByRole("button", { name: "Search availability" }).click();
    await sidebar.getByRole("button", { name: new RegExp(target.name) }).click();

    await expect(page).toHaveURL(url => url.searchParams.get("day") === nextDay);
    const preview = column(page, target.id).getByRole("button", { name: new RegExp(`^Book .* with ${target.name}`) });
    await expect(preview).toBeVisible();
    await expect(page.getByRole("dialog", { name: "New appointment" })).toHaveCount(0);
    return preview;
  }

  const otherPage = await page.context().newPage();
  const [preview, stalePreview] = await Promise.all([previewOpening(page), previewOpening(otherPage)]);
  const drawer = page.getByRole("dialog", { name: "New appointment" });
  await preview.click();
  await expect(drawer).toBeVisible();
  await drawer.getByPlaceholder("Find existing client").fill(bookingClient);
  await drawer.getByRole("button", { name: bookingClient }).click();
  await expect(drawer.getByRole("combobox").first()).toHaveValue(service);
  await expect(drawer.getByLabel("Practitioner")).toHaveValue(target.id);

  const appointments = () => sql<{ practitioner_id: string; service_id: string; local_start: string; duration_minutes: number }>(
    "select practitioner_id, service_id, to_char(starts_at at time zone $3, 'YYYY-MM-DD HH24:MI') as local_start, duration_minutes from public.appointments where studio_id = $1 and client_id = $2",
    [seed.studioId, clientId, TZ],
  );
  expect(await appointments()).toEqual([]);
  await drawer.getByRole("button", { name: "Book appointment", exact: true }).click();
  await expect(drawer).toBeHidden();
  await expect.poll(appointments).toEqual([{
    practitioner_id: target.id, service_id: service,
    local_start: nextDay + " 13:00", duration_minutes: 45,
  }]);

  // Another staff member had previewed this same opening before confirmation.
  // The stale tab may already have refreshed and drawn the booked visit over its marker; the marker's own handler is what is under test.
  await stalePreview.dispatchEvent("click");
  const staleDrawer = otherPage.getByRole("dialog", { name: "New appointment" });
  await expect(staleDrawer.getByText(/opening is no longer available/i)).toBeVisible();
  await staleDrawer.getByPlaceholder("Find existing client").fill(bookingClient);
  await staleDrawer.getByRole("button", { name: bookingClient }).click();
  await expect(staleDrawer.getByRole("button", { name: "Book appointment", exact: true })).toBeDisabled();
  expect(await appointments()).toHaveLength(1);
  await otherPage.close();
});

// HON-48 (Sam, 4 Dec 2026): the main studio Calendar offers Day. Staging showed
// only Week and Month because the Day tab was withheld from a capacity-OFF
// studio with more than one active practitioner (the pilot shape). Here, a
// capacity-off studio with three synthetic practitioners: the tab is visible on
// the week it still opens on, Day draws one column per SELECTED practitioner in
// that practitioner's colour, and working hours (a colour band) read apart from
// unavailable time (the neutral tint). With capacity off the hours are the
// studio-wide hours, the same ones booking uses. Desktop and iPad, one and
// several practitioners; screenshots kept for the hand-off.
test.describe("Day option on a capacity-off studio with several practitioners", () => {
  let off: E2eSeed;
  let offDay: string;
  let people: Array<{ id: string; name: string; color: string; email?: string }>;

  test.beforeAll(async () => {
    off = await seedE2eStudio();
    await setStudioTimezone(off.studioId, TZ);
    const [d] = await sql<{ day: string; dow: number }>(
      "select ((now() at time zone $1)::date+7)::text as day, extract(dow from ((now() at time zone $1)::date+7))::int as dow",
      [TZ],
    );
    offDay = d.day;
    await seedStudioWideDefault(off.studioId, d.dow, true, "09:00", "17:00");
    const ownerId = await getOwnerPractitionerId(off.studioId);
    const a = await seedE2eMember(off);
    const b = await seedE2eMember(off);
    people = [
      { id: ownerId, name: `Synthetic Owner ${off.runId}`, color: "teal" },
      { id: a.practitionerId, email: a.email, name: `Synthetic Rae ${off.runId}`, color: "rose" },
      { id: b.practitionerId, email: b.email, name: `Synthetic Sol ${off.runId}`, color: "indigo" },
    ];
    for (const p of people) {
      await sql("update public.practitioners set display_name=$3, color=$4 where studio_id=$1 and id=$2", [off.studioId, p.id, p.name, p.color]);
    }
    const [flag] = await sql<{ on: boolean }>("select practitioner_capacity_enabled as on from public.studios where id=$1", [off.studioId]);
    expect(flag.on).toBe(false);
  });

  async function expectColouredColumns(page: Page, shown: typeof people) {
    await expect(page.getByTestId("team-day-view")).toHaveAttribute("data-column-count", String(shown.length));
    await expect(page.getByTestId("team-day-column")).toHaveCount(shown.length);
    const colours = new Set<string>();
    for (const p of shown) {
      const h = header(page, p.id);
      await expect(h).toContainText(p.name);
      await expect(h).toHaveAttribute("data-color", new RegExp(p.color, "i"));
      await expect(h).toContainText("9:00 AM – 5:00 PM");
      const headerBg = await h.evaluate((el) => getComputedStyle(el).backgroundColor);
      colours.add(headerBg);
      // Working hours: one band in the header's own colour, 09:00 to 17:00.
      const workingBand = column(page, p.id).getByTestId("team-day-working-band");
      await expect(workingBand).toHaveCount(1);
      expect(await workingBand.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(headerBg);
      expect(await workingBand.evaluate((el) => `${(el as HTMLElement).style.top}+${(el as HTMLElement).style.height}`))
        .toBe(`${offset("09:00")}px+${8 * 60}px`);
      // Unavailable time before 09:00 and after 17:00: the neutral tint.
      expect(await tints(column(page, p.id))).toEqual([
        `0px+${offset("09:00")}px`,
        `${offset("17:00")}px+${(23 - GRID_START_HOUR) * 60 - offset("17:00")}px`,
      ]);
    }
    expect(colours.size).toBe(shown.length);
    // The page never scrolls sideways; any overflow stays inside the day box.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }

  for (const vp of [
    { label: "desktop", viewport: { width: 1280, height: 1000 }, touch: false },
    { label: "ipad", viewport: { width: 820, height: 1180 }, touch: true },
  ]) {
    test.describe(vp.label, () => {
      test.use({ viewport: vp.viewport, hasTouch: vp.touch });

      test(`${vp.label}: Day is visible beside Week and Month and shows every selected practitioner in colour`, async ({ page }) => {
        await loginAsOwner(page, off);
        // Capacity off still OPENS on the week; the Day tab is offered there.
        await page.goto("/calendar");
        await expect(page.getByTestId("calendar-view-week")).toHaveAttribute("aria-current", "page");
        await expect(page.getByTestId("calendar-view-month")).toBeVisible();
        const dayTab = page.getByTestId("calendar-view-day");
        await expect(dayTab).toBeVisible();
        await dayTab.click();
        await expect(page.getByTestId("calendar-view-day")).toHaveAttribute("aria-current", "page");
        await expect(page.getByTestId("team-day-view")).toBeVisible();

        await page.goto(`/calendar?view=day&day=${offDay}`);
        await expectColouredColumns(page, people);
        await page.screenshot({ path: test.info().outputPath(`hon48-day-several-${vp.label}.png`) });

        // Week and Month still render from Day.
        await page.getByTestId("calendar-view-week").click();
        await expect(page.getByTestId("calendar-view-week")).toHaveAttribute("aria-current", "page");
        await page.getByTestId("calendar-view-month").click();
        await expect(page.getByTestId("calendar-view-month")).toHaveAttribute("aria-current", "page");
      });

      test(`${vp.label}: one selected practitioner is one coloured column; zero selected stays explicit`, async ({ page }) => {
        await loginAsOwner(page, off);
        const one = people[1];
        await page.goto(`/calendar?view=day&day=${offDay}&people=${one.id}`);
        await expectColouredColumns(page, [one]);
        await page.screenshot({ path: test.info().outputPath(`hon48-day-one-${vp.label}.png`) });

        await page.goto(`/calendar?view=day&day=${offDay}&people=none`);
        await expect(page.getByTestId("calendar-empty-selection")).toBeVisible();
        await expect(page.getByTestId("team-day-column")).toHaveCount(0);
        await expect(page.getByTestId("calendar-view-day")).toHaveAttribute("aria-current", "page");
      });
    });
  }

  test.describe("member", () => {
    test.use({ viewport: { width: 1280, height: 1000 } });

    // A member's booking is always their own, so only their own column offers
    // create; the owner's column-booking for anyone is covered above (capacity on).
    test("a member creates only in their own column on a capacity-off Day", async ({ page }) => {
      const rae = people[1];
      await loginByMagicLink(page, rae.email!);
      await page.goto(`/calendar?view=day&day=${offDay}`);
      await expect(page.getByTestId("team-day-column")).toHaveCount(people.length);
      for (const p of people) {
        await expect(column(page, p.id).getByRole("button", { name: /^Open quick-book draft for / })).toHaveCount(p.id === rae.id ? 1 : 0);
      }
    });

    // The owner books for others, so every active column offers create, and a
    // booking from a colleague's column starts on that colleague.
    test("the owner creates in every practitioner's column on a capacity-off Day", async ({ page }) => {
      await loginAsOwner(page, off);
      await page.goto(`/calendar?view=day&day=${offDay}`);
      for (const p of people) {
        await expect(column(page, p.id).getByRole("button", { name: `Open quick-book draft for ${p.name} on ${offDay}` })).toHaveCount(1);
      }
      const sol = people[2];
      const col = column(page, sol.id);
      await col.scrollIntoViewIfNeeded();
      const box = (await col.boundingBox())!;
      await col.getByRole("button", { name: `Open quick-book draft for ${sol.name} on ${offDay}` })
        .click({ position: { x: box.width / 2, y: offset("11:00") + 5 } });
      const drawer = page.getByRole("dialog", { name: "New appointment", exact: true });
      await expect(drawer).toBeVisible();
      await expect(drawer.getByRole("combobox", { name: "Practitioner", exact: true })).toHaveValue(sol.id);
    });
  });
});

// HON-48 (Sam, 4 Dec 2026, refined 5 Dec): each Day column shows the hours that
// actually apply. A capacity-off studio can
// only hold personal hours and scoped blocks retained from when capacity was on
// (the 0135/0137 guards refuse new ones while it is off), so the fixture replays
// that: capacity on, seed, capacity off. Booking still reads the studio-wide
// 09:00-17:00 (slots.ts OFF branch). With the owner's individual-hours switch
// OFF the saved personal hours are dormant, so every header and band shows the
// studio's hours (5 Dec: never a dormant schedule as if it applied). With the
// switch ON each column shows that practitioner's own hours, and they are the
// booking window too. The scoped block is an outlined note that does not block
// booking either way (blocks and breaks stay studio-wide without capacity).
test.describe("capacity-off Day: studio hours while individual hours are off, each practitioner's own while on", () => {
  let own: E2eSeed;
  let ownDay: string;
  let team: Array<{ id: string; name: string; color: string; open: string; close: string; source: "own" | "studio"; text: string }>;
  let blockId: string;

  test.beforeAll(async () => {
    own = await seedE2eStudio();
    await setStudioTimezone(own.studioId, TZ);
    const [d] = await sql<{ day: string; dow: number }>(
      "select ((now() at time zone $1)::date+8)::text as day, extract(dow from ((now() at time zone $1)::date+8))::int as dow",
      [TZ],
    );
    ownDay = d.day;
    const ownerId = await getOwnerPractitionerId(own.studioId);
    const a = await seedE2eMember(own);
    const b = await seedE2eMember(own);
    team = [
      { id: ownerId, name: `Synthetic Kai ${own.runId}`, color: "teal", open: "07:00", close: "13:00", source: "own", text: "7:00 AM – 1:00 PM" },
      { id: a.practitionerId, name: `Synthetic Rae ${own.runId}`, color: "rose", open: "12:00", close: "20:00", source: "own", text: "12:00 PM – 8:00 PM" },
      // No personal row: falls back to the studio's hours, labelled so.
      { id: b.practitionerId, name: `Synthetic Sol ${own.runId}`, color: "indigo", open: "09:00", close: "17:00", source: "studio", text: "9:00 AM – 5:00 PM" },
    ];
    for (const p of team) {
      await sql("update public.practitioners set display_name=$3, color=$4 where studio_id=$1 and id=$2", [own.studioId, p.id, p.name, p.color]);
    }
    await seedStudioWideDefault(own.studioId, d.dow, true, "09:00", "17:00");
    // Personal rows and a scoped block can only be written while capacity is on.
    await setStudioCapacityEnabled(own.studioId, true);
    for (const p of team.filter((x) => x.source === "own")) {
      await seedPractitionerDefault(own.studioId, p.id, d.dow, true, p.open, p.close);
    }
    const [row] = await sql<{ id: string }>(
      "insert into public.studio_timed_blocks (studio_id,practitioner_id,created_by,starts_at,ends_at,category,private_note) " +
      "select $1,$2,$2,s,s+interval '1 hour','lunch',null from (select ($3::date + time '14:00') at time zone $4 as s) t returning id",
      [own.studioId, team[1].id, ownDay, TZ],
    );
    blockId = row.id;
    await setStudioCapacityEnabled(own.studioId, false);
    const [flag] = await sql<{ on: boolean }>("select practitioner_capacity_enabled as on from public.studios where id=$1", [own.studioId]);
    expect(flag.on).toBe(false);
    const rows = await sql<{ n: number }>(
      "select count(*)::int as n from public.studio_availability_default where studio_id=$1 and practitioner_id is not null", [own.studioId]);
    expect(rows[0].n).toBe(2);
  });

  for (const vp of [
    { label: "desktop", viewport: { width: 1280, height: 1000 }, touch: false },
    { label: "ipad", viewport: { width: 820, height: 1180 }, touch: true },
  ]) {
    test.describe(vp.label, () => {
      test.use({ viewport: vp.viewport, hasTouch: vp.touch });

      test(`${vp.label}: switch off shows the studio's hours in every column; switch on shows each practitioner's own`, async ({ page }) => {
        const setSwitch = (on: boolean) =>
          sql("update public.studios set practitioner_hours_enabled=$2 where id=$1", [own.studioId, on]);
        const expectColumn = async (p: (typeof team)[number], open: string, close: string, text: string, source: "own" | "studio") => {
          const h = header(page, p.id);
          await expect(h.getByTestId("team-day-column-hours")).toHaveText(text);
          await expect(h.getByTestId("team-day-column-hours")).toHaveAttribute("data-hours-source", source);
          // The studio's hours are named on their own line, never cut by the hours beside them.
          await expect(h.getByTestId("team-day-column-hours-source")).toHaveCount(source === "studio" ? 1 : 0);
          if (source === "studio") await expect(h.getByTestId("team-day-column-hours-source")).toHaveText("Studio hours");
          // The hours shown are booking's window in both modes, so no column needs the note.
          await expect(h.getByTestId("team-day-booking-note")).toHaveCount(0);

          const band = column(page, p.id).getByTestId("team-day-working-band");
          await expect(band).toHaveCount(1);
          const span = await band.evaluate((el) => `${(el as HTMLElement).style.top}+${(el as HTMLElement).style.height}`);
          expect(span).toBe(`${offset(open)}px+${offset(close) - offset(open)}px`);
          const headerBg = await h.evaluate((el) => getComputedStyle(el).backgroundColor);
          expect(await band.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(headerBg);
          // The neutral tint is booking's window, the same one the band shows.
          expect(await tints(column(page, p.id))).toEqual([
            `0px+${offset(open)}px`,
            `${offset(close)}px+${(23 - GRID_START_HOUR) * 60 - offset(close)}px`,
          ]);
          return span;
        };

        await setSwitch(false);
        await loginAsOwner(page, own);
        await page.goto(`/calendar?view=day&day=${ownDay}`);
        await expect(page.getByTestId("team-day-column")).toHaveCount(team.length);
        // OFF: Kai's and Rae's saved hours are dormant; nobody's header or band shows them.
        for (const p of team) await expectColumn(p, "09:00", "17:00", "9:00 AM – 5:00 PM", "studio");
        await expect(page.getByText("7:00 AM – 1:00 PM")).toHaveCount(0);
        await expect(page.getByText("12:00 PM – 8:00 PM")).toHaveCount(0);

        // Rae's own block: in her column only, as a note that does not block booking.
        const rae = team[1];
        for (const p of team) {
          await expect(column(page, p.id).getByTestId("team-day-unenforced-block")).toHaveCount(p.id === rae.id ? 1 : 0);
        }
        const note = column(page, rae.id).getByTestId("team-day-unenforced-block");
        await expect(note).toContainText("Lunch · Does not block booking");
        expect(await note.evaluate((el) => (el as HTMLElement).style.top)).toBe(`${offset("14:00")}px`);
        expect(await note.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
        // It is not drawn as a blocked card, and the create control under it still answers.
        await expect(column(page, rae.id).locator('[role="button"][title^="Lunch"]')).toHaveCount(0);
        await expect(column(page, rae.id).getByRole("button", { name: `Open quick-book draft for ${rae.name} on ${ownDay}` })).toHaveCount(1);
        expect(blockId).toBeTruthy();

        // The page never scrolls sideways.
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: test.info().outputPath(`hon48-own-hours-off-${vp.label}.png`) });

        // ON: the saved rows were kept, and each column shows that practitioner's own hours.
        await setSwitch(true);
        try {
          await page.reload();
          await expect(page.getByTestId("team-day-column")).toHaveCount(team.length);
          const bands = new Set<string>();
          for (const p of team) bands.add(await expectColumn(p, p.open, p.close, p.text, p.source));
          expect(bands.size).toBe(team.length);
          await expect(column(page, rae.id).getByTestId("team-day-unenforced-block")).toHaveCount(1);
          await page.screenshot({ path: test.info().outputPath(`hon48-own-hours-on-${vp.label}.png`) });
        } finally {
          await setSwitch(false);
        }
      });
    });
  }
});

// HON-48 follow-up (Sam, 4 Dec 2026): the five-column header on desktop and
// iPad, with the practitioner list open and collapsed. Five synthetic
// practitioners whose long names share a prefix and differ only at the end, so
// a name cut to its prefix would leave the columns told apart by initials
// alone. Capacity on; the fifth has no personal row, so its header falls back
// to the studio's hours and says "Studio hours". The earliest personal hours
// start at 07:00, so the grid opens scrolled to the 7 AM row.
//   * the whole "Studio hours" label is shown, never cut by an ellipsis;
//   * every full name is printed in its header (wrapped, not truncated), and
//     also carried in its title;
//   * the first hour row starts at or below the sticky header's bottom, and no
//     hour row or hour label is painted over the header band, in particular
//     not over the corner cell above the time rail.
test.describe("five-column Day header: long names, studio hours, first hour row", () => {
  let five: E2eSeed;
  let fiveDay: string;
  let crew: Array<{ id: string; name: string; color: string; open: string | null; close: string | null }>;
  const FIRST_HOUR_LABEL = "7 AM"; // the earliest personal hours open at 07:00

  test.beforeAll(async () => {
    five = await seedE2eStudio();
    await setStudioTimezone(five.studioId, TZ);
    await setStudioCapacityEnabled(five.studioId, true);
    const [d] = await sql<{ day: string; dow: number }>(
      "select ((now() at time zone $1)::date+9)::text as day, extract(dow from ((now() at time zone $1)::date+9))::int as dow",
      [TZ],
    );
    fiveDay = d.day;
    await seedStudioWideDefault(five.studioId, d.dow, true, "09:00", "17:00");
    const ownerId = await getOwnerPractitionerId(five.studioId);
    const ids = [ownerId];
    for (let i = 0; i < 4; i++) ids.push((await seedE2eMember(five)).practitionerId);
    const shape: Array<[string, string, string | null, string | null]> = [
      ["Synthetic Studio Practitioner Ana", "rose", "07:00", "13:00"],
      ["Synthetic Studio Practitioner Bo", "teal", "09:00", "17:00"],
      ["Synthetic Studio Practitioner Cy", "amber", "12:00", "20:00"],
      ["Synthetic Studio Practitioner Di", "indigo", "08:00", "14:00"],
      // No personal row: the header shows the studio's hours and says so.
      ["Synthetic Studio Practitioner Ed", "violet", null, null],
    ];
    crew = shape.map(([name, color, open, close], i) => ({ id: ids[i], name, color, open, close }));
    for (const p of crew) {
      await sql("update public.practitioners set display_name=$3, color=$4 where studio_id=$1 and id=$2", [five.studioId, p.id, p.name, p.color]);
      if (p.open && p.close) await seedPractitionerDefault(five.studioId, p.id, d.dow, true, p.open, p.close);
    }
  });

  async function setList(page: Page, open: boolean) {
    const toggle = page.getByTestId("calendar-sidebar-toggle");
    if ((await toggle.getAttribute("aria-expanded")) !== String(open)) await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", String(open));
  }

  // Sampled points across the sticky header row: the topmost element at each
  // must belong to that row, never to an hour row or hour label scrolled under it.
  async function headerBandLeaks(page: Page): Promise<string[]> {
    return page.getByTestId("team-day-view").evaluate((view) => {
      const row = view.querySelector('[data-testid="team-day-column-header"]')!.parentElement!;
      const r = row.getBoundingClientRect();
      const v = view.getBoundingClientRect();
      const leaks: string[] = [];
      const left = Math.max(r.left, v.left) + 1;
      const right = Math.min(r.right, v.right) - 1;
      for (let x = left; x <= right; x += 8) {
        for (const y of [r.top + 2, r.top + r.height / 2, r.bottom - 2]) {
          const hit = document.elementFromPoint(x, y);
          if (hit && !row.contains(hit)) leaks.push(`${Math.round(x - v.left)},${Math.round(y - r.top)}: ${(hit.textContent ?? "").trim().slice(0, 20) || hit.tagName}`);
        }
      }
      return leaks;
    });
  }

  for (const vp of [
    { label: "desktop", viewport: { width: 1280, height: 1000 }, touch: false },
    { label: "ipad", viewport: { width: 820, height: 1180 }, touch: true },
  ]) {
    test.describe(vp.label, () => {
      test.use({ viewport: vp.viewport, hasTouch: vp.touch });

      for (const listOpen of [true, false]) {
        const state = listOpen ? "open" : "collapsed";
        test(`${vp.label}, list ${state}: full names, the whole "Studio hours" label, and the first hour row below the header`, async ({ page }) => {
          await loginAsOwner(page, five);
          await page.goto(`/calendar?view=day&day=${fiveDay}`);
          await setList(page, listOpen);
          const view = page.getByTestId("team-day-view");
          await expect(view).toHaveAttribute("data-column-count", "5");

          // Problem 3: the grid opened on the first hour; that row sits at or below the header.
          const headerRow = page.getByTestId("team-day-column-header").first().locator("xpath=..");
          const headerBottom = (await headerRow.boundingBox())!.y + (await headerRow.boundingBox())!.height;
          const firstRow = view.getByText(FIRST_HOUR_LABEL, { exact: true });
          const firstTop = (await firstRow.boundingBox())!.y;
          const scrollTop = await view.evaluate((el) => el.scrollTop);
          console.log(`[hon48 geometry] ${vp.label} ${state}: scrollTop=${scrollTop} headerBottom=${headerBottom.toFixed(1)} firstRowTop=${firstTop.toFixed(1)}`);
          expect.soft(firstTop, `the ${FIRST_HOUR_LABEL} row starts at or below the sticky header`).toBeGreaterThanOrEqual(headerBottom - 0.5);
          expect.soft(await headerBandLeaks(page), "nothing from the hour grid is painted over the header row").toEqual([]);

          for (const p of crew) {
            const h = header(page, p.id);
            await h.scrollIntoViewIfNeeded();
            // Problem 2: the full name is printed (wrapped, never cut) and carried in its title.
            const name = h.getByText(p.name, { exact: true });
            await expect(name).toBeVisible();
            const cut = await name.evaluate((el) => ({ w: el.scrollWidth > el.clientWidth, h: el.scrollHeight > el.clientHeight + 1 }));
            expect.soft(cut, `${p.name} is not clipped`).toEqual({ w: false, h: false });
            await expect.soft(h.locator(`[title="${p.name}"]`)).toHaveCount(1);
            const hb = (await h.boundingBox())!, nb = (await name.boundingBox())!;
            expect.soft(nb.x + nb.width, `${p.name} stays inside its column`).toBeLessThanOrEqual(hb.x + hb.width + 0.5);
          }

          // Problem 1: the whole "Studio hours" label is shown inside Ed's column.
          const ed = crew[4];
          const edHeader = header(page, ed.id);
          await edHeader.scrollIntoViewIfNeeded();
          await expect(edHeader.getByTestId("team-day-column-hours")).toHaveAttribute("data-hours-source", "studio");
          const label = edHeader.getByText("Studio hours");
          await expect.soft(label).toBeInViewport({ ratio: 1 });
          expect.soft(await label.evaluate((el) => el.scrollWidth <= el.clientWidth), "the Studio hours label is not cut").toBe(true);
          const hb = (await edHeader.boundingBox())!, lb = (await label.boundingBox())!;
          expect.soft(lb.x).toBeGreaterThanOrEqual(hb.x - 0.5);
          expect.soft(lb.x + lb.width, "the Studio hours label stays inside its column").toBeLessThanOrEqual(hb.x + hb.width + 0.5);
          const vb = (await view.boundingBox())!;
          expect.soft(lb.x + lb.width, "and inside the calendar box").toBeLessThanOrEqual(vb.x + vb.width + 0.5);

          // Columns never widen past the box into a page-level sideways scroll.
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          await view.evaluate((el) => { el.scrollLeft = 0; });
          await page.screenshot({ path: test.info().outputPath(`hon48-five-${vp.label}-${state}.png`) });
        });
      }
    });
  }
});
