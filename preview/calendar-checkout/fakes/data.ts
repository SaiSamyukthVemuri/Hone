import { utcInstantFromLocal } from "@/lib/booking/tz";

const TZ = "America/Toronto";
const at = (day: string, time: string) => utcInstantFromLocal(day, time, TZ).toISOString();

export const PEOPLE = [
  { id: "p-1", display_name: "Robin Sample", color: "teal", role: "owner", active: true, studio_id: "s" },
  { id: "p-2", display_name: "Jules Example", color: "violet", role: "practitioner", active: true, studio_id: "s" },
  { id: "p-3", display_name: "Kit Placeholder", color: "amber", role: "practitioner", active: true, studio_id: "s" },
];
const SERVICES = [
  { id: "v-1", name: "Electrolysis 60 min", default_duration_minutes: 60, price_cents: 9000, modality: "electrolysis", calendar_color: "teal", active: true, sort_order: 0 },
  { id: "v-2", name: "Electrolysis 30 min", default_duration_minutes: 30, price_cents: 5000, modality: "electrolysis", calendar_color: "sky", active: true, sort_order: 1 },
  { id: "v-3", name: "Laser underarm", default_duration_minutes: 45, price_cents: 12000, modality: "laser", calendar_color: "violet", active: true, sort_order: 2 },
  { id: "v-4", name: "Consultation", default_duration_minutes: 30, price_cents: 0, modality: "consultation", calendar_color: "amber", active: true, sort_order: 3 },
];
const CLIENTS = ["Avery Sample", "Blake Example", "Casey Placeholder", "Devon Specimen", "Emery Sample", "Frankie Example", "Gray Placeholder", "Harper Specimen", "Indigo Sample", "Jordan Example"].map((name, i) => ({ id: `c-${i}`, name, email: `client${i}@example.test`, phone: null, pronouns: null, preferred_name: null }));

type Row = [day: string, start: string, end: string, person: number, client: number, service: number, status?: string];
const ROWS: Row[] = [
  ["2026-11-17", "09:00", "10:00", 0, 0, 0, "completed"], ["2026-11-17", "10:15", "11:15", 0, 1, 0], ["2026-11-17", "11:30", "12:00", 0, 2, 1], ["2026-11-17", "13:30", "14:30", 0, 3, 0], ["2026-11-17", "15:00", "15:45", 0, 4, 2],
  ["2026-11-17", "09:00", "09:30", 1, 5, 3, "completed"], ["2026-11-17", "09:45", "10:30", 1, 6, 2, "no_show"], ["2026-11-17", "11:00", "12:00", 1, 7, 0], ["2026-11-17", "11:30", "12:00", 1, 8, 1], ["2026-11-17", "14:00", "14:45", 1, 9, 2],
  ["2026-11-17", "09:15", "10:15", 2, 8, 0], ["2026-11-17", "12:30", "13:00", 2, 0, 3], ["2026-11-17", "13:15", "14:15", 2, 5, 0], ["2026-11-17", "15:30", "16:00", 2, 2, 1],
  ["2026-11-16", "09:30", "10:30", 0, 3, 0, "completed"], ["2026-11-16", "11:00", "11:30", 1, 4, 1, "completed"], ["2026-11-16", "14:00", "14:45", 0, 6, 2, "no_show"], ["2026-11-16", "15:00", "16:00", 2, 1, 0],
  ["2026-11-18", "09:00", "10:00", 0, 5, 0], ["2026-11-18", "10:30", "11:15", 0, 7, 2], ["2026-11-18", "13:00", "13:30", 1, 9, 3], ["2026-11-18", "14:00", "15:00", 2, 0, 0],
  ["2026-11-19", "10:00", "11:00", 0, 2, 0], ["2026-11-19", "11:30", "12:15", 1, 3, 2], ["2026-11-19", "15:00", "15:30", 0, 8, 1],
  ["2026-11-20", "09:00", "09:45", 1, 1, 2], ["2026-11-20", "12:00", "13:00", 0, 6, 0], ["2026-11-20", "13:30", "14:30", 2, 4, 0],
  ["2026-11-21", "10:00", "11:00", 0, 9, 0], ["2026-11-03", "10:00", "11:00", 0, 0, 0, "completed"], ["2026-11-05", "13:00", "13:45", 1, 1, 2, "completed"], ["2026-11-10", "09:00", "10:00", 0, 2, 0, "no_show"], ["2026-11-12", "11:00", "11:30", 2, 3, 1, "completed"], ["2026-11-25", "10:00", "11:00", 0, 4, 0], ["2026-11-26", "14:00", "14:45", 1, 5, 2],
];
const APPOINTMENTS = ROWS.map(([day, start, end, person, client, service, status], i) => {
  const s = SERVICES[service]!;
  const p = PEOPLE[person]!;
  const starts_at = at(day, start);
  const ends_at = at(day, end);
  return {
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, studio_id: "s", status: status ?? "confirmed", starts_at, ends_at, blocked_ends_at: ends_at, buffer_minutes_snapshot: 0,
    duration_minutes: (Date.parse(ends_at) - Date.parse(starts_at)) / 60000, practitioner_id: p.id, client_id: CLIENTS[client]!.id, service_id: s.id, notes: null,
    created_at: starts_at, updated_at: starts_at, practitioner: { id: p.id, color: p.color, display_name: p.display_name }, client: { id: CLIENTS[client]!.id, name: CLIENTS[client]!.name }, service: { id: s.id, name: s.name, modality: s.modality, calendar_color: s.calendar_color },
  };
});
const inRange = <T extends { starts_at: string }>(rows: T[], from: string, to: string) => rows.filter((r) => Date.parse(r.starts_at) >= Date.parse(from) && Date.parse(r.starts_at) < Date.parse(to));

export const solo = () => location.hash.includes("solo=1");
export const requirePractitionerWithStudio = async () => ({ practitioner: PEOPLE[0], studio: { id: "s", timezone: TZ, time_format: "12h", practitioner_capacity_enabled: !solo() } });
export const getCurrentPractitionerWithStudio = requirePractitionerWithStudio;
export const getPractitionersForStudio = async () => (solo() ? PEOPLE.slice(0, 1) : PEOPLE);
export const getClientsForStudio = async () => CLIENTS;
export const getActiveServices = async () => SERVICES;
export const getAppointmentsForRange = async (_studio: string, from: string, to: string) => inRange(APPOINTMENTS, from, to).filter((a) => !solo() || a.practitioner_id === "p-1");
export const getAvailabilityDefaults = async () =>
  [1, 2, 3, 4, 5, 6].flatMap((day_of_week) => [null, ...(solo() ? [] : PEOPLE.map((p) => p.id))].map((practitioner_id) => ({
    id: `d-${day_of_week}-${practitioner_id}`, studio_id: "s", day_of_week, practitioner_id, is_open: true, open_time: "09:00:00", close_time: practitioner_id === "p-2" ? "15:00:00" : "17:00:00",
  })));
export const getOverridesForRange = async () => [];
export const getBlockouts = async () => [{ id: "b", studio_id: "s", starts_on: "2026-11-20", ends_on: "2026-11-20", reason: "Training day", created_at: "" }].filter(() => location.hash.includes("closed=1"));
export const getTimedBlocksForRange = async (_studio: string, from: string, to: string) =>
  inRange([
    { id: "t-1", studio_id: "s", starts_at: at("2026-11-17", "12:15"), ends_at: at("2026-11-17", "13:15"), category: "lunch", private_note: null, practitioner_id: "p-1", created_at: "", updated_at: "" },
    { id: "t-2", studio_id: "s", starts_at: at("2026-11-19", "13:00"), ends_at: at("2026-11-19", "14:00"), category: "meeting", private_note: null, practitioner_id: null, created_at: "", updated_at: "" },
  ], from, to);
export const getRecurringBreakOccurrencesForRange = async () => [];
export const getCalendarRebookSource = async () => null;
export const calendarFingerprint = () => "preview";
export const loadDashboardRebook = async () => null;
export const shouldShowReviewLink = async () => false;
export const timed = async <T>(_name: string, run: () => Promise<T>) => run();
export const startPerfSpan = () => ({ end() {} });
export const createClient = async () => {
  throw new Error("The preview has no database.");
};
