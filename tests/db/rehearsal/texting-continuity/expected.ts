// What each stage must do for a studio shaped like the first one to use texts: one row per person, one word per kind of text.
export const STAGES = ["1-today", "1a-today-first-step", "1b-today-workers-running", "2-today-after-migrations", "3-new", "4-rolled-back", "5-forward-again", "6-failures", "7-us-account-present", "8-us-account-on", "9-us-account-failing", "10-back-to-previous"] as const;
export type Stage = (typeof STAGES)[number];
// "previous" is the release just before this one, with the same migrations: the one an operator goes back to.
export type Release = "today" | "new" | "previous";
export const RELEASE: Record<Stage, Release> = {
  "1-today": "today",
  "1a-today-first-step": "today",
  "1b-today-workers-running": "today",
  "2-today-after-migrations": "today",
  "3-new": "new",
  "4-rolled-back": "today",
  "5-forward-again": "new",
  "6-failures": "new",
  "7-us-account-present": "new",
  "8-us-account-on": "new",
  "9-us-account-failing": "new",
  "10-back-to-previous": "previous",
};

// What a US studio with its own approved number gets for one reminder, on its own account, beside the Canadian studio's.
export const US_STUDIO_TEXTS: Partial<Record<Stage, number>> = { "7-us-account-present": 0, "8-us-account-on": 1, "9-us-account-failing": 0, "10-back-to-previous": 0 };

// The studio that texts today has its two-hour texts off; REHEARSAL_TWO_HOUR_TEXTS=off gives the made-up studio the same switches.
export const TWO_HOUR_TEXTS = process.env.REHEARSAL_TWO_HOUR_TEXTS !== "off";

export type Person =
  | "agreed"
  | "agreed_no_email"
  | "agreed_us_phone"
  | "agreed_then_changed_phone"
  | "no_consent"
  | "stopped"
  | "stopped_then_started"
  | "stopped_after_the_first_step"
  | "stopped_with_workers_running"
  | "stopped_in_the_gap"
  | "stopped_on_new"
  | "stopped_in_the_rollback"
  | "booked_after_the_first_step"
  | "booked_with_workers_running"
  | "agreed_in_the_gap"
  | "agreed_on_new"
  | "agreed_in_the_rollback"
  | "changed_phone_after_the_apply"
  | "started_on_new";

const YES = 1;
const NO = 0;
type Row = Partial<Record<Person, number>>;

const AFTER_THE_RELEASE: Row = { agreed: YES, agreed_no_email: YES, agreed_then_changed_phone: NO, no_consent: NO, stopped: NO, agreed_us_phone: NO, stopped_then_started: NO, stopped_after_the_first_step: NO, stopped_with_workers_running: NO, stopped_in_the_gap: NO, stopped_on_new: NO, stopped_in_the_rollback: NO, agreed_in_the_gap: YES, agreed_on_new: YES, agreed_in_the_rollback: YES, changed_phone_after_the_apply: NO, started_on_new: NO };
const ALWAYS: Row = { agreed: YES, agreed_no_email: YES, agreed_then_changed_phone: YES, no_consent: NO, stopped: NO };

// Texts of each kind a person gets for one appointment. 1 is sent once, 0 is not sent.
// Constraint: a START lifts only a sender stop and cannot establish a client's phone agreement.
export const EXPECTED: Record<Exclude<Stage, "6-failures">, Row> = {
  "1-today": { ...ALWAYS, agreed_us_phone: YES, stopped_then_started: NO, stopped_after_the_first_step: YES, stopped_with_workers_running: YES, stopped_in_the_gap: YES, stopped_on_new: YES, stopped_in_the_rollback: YES, changed_phone_after_the_apply: YES, started_on_new: NO },
  // Before anyone agrees again: today's application still goes by the mark on the client.
  "1a-today-first-step": { ...ALWAYS, agreed_us_phone: YES, stopped_then_started: NO, stopped_after_the_first_step: NO, stopped_with_workers_running: YES, stopped_in_the_gap: YES, stopped_on_new: YES, stopped_in_the_rollback: YES, changed_phone_after_the_apply: YES, started_on_new: NO },
  "1b-today-workers-running": { ...ALWAYS, agreed_us_phone: YES, stopped_then_started: NO, stopped_after_the_first_step: NO, stopped_with_workers_running: NO, stopped_in_the_gap: YES, stopped_on_new: YES, stopped_in_the_rollback: YES, changed_phone_after_the_apply: YES, started_on_new: NO },
  "2-today-after-migrations": { ...ALWAYS, agreed_us_phone: YES, stopped_then_started: NO, stopped_after_the_first_step: NO, stopped_with_workers_running: NO, stopped_in_the_gap: NO, stopped_on_new: YES, stopped_in_the_rollback: YES, agreed_in_the_gap: YES, changed_phone_after_the_apply: YES, started_on_new: NO },
  "3-new": { ...ALWAYS, agreed_then_changed_phone: NO, agreed_us_phone: NO, stopped_then_started: NO, stopped_after_the_first_step: NO, stopped_with_workers_running: NO, stopped_in_the_gap: NO, stopped_on_new: NO, stopped_in_the_rollback: YES, agreed_in_the_gap: YES, agreed_on_new: YES, changed_phone_after_the_apply: NO, started_on_new: NO },
  "4-rolled-back": { ...ALWAYS, agreed_us_phone: YES, stopped_then_started: NO, stopped_after_the_first_step: NO, stopped_with_workers_running: NO, stopped_in_the_gap: NO, stopped_on_new: NO, stopped_in_the_rollback: NO, agreed_in_the_gap: YES, agreed_on_new: YES, agreed_in_the_rollback: YES, changed_phone_after_the_apply: YES, started_on_new: NO },
  "5-forward-again": AFTER_THE_RELEASE,
  "7-us-account-present": AFTER_THE_RELEASE,
  "8-us-account-on": AFTER_THE_RELEASE,
  "9-us-account-failing": AFTER_THE_RELEASE,
  "10-back-to-previous": AFTER_THE_RELEASE,
};

// Today's application tries the US phone once for each kind of text that is on, and the carrier refuses it; the new one never tries.
export const REFUSED_US_TEXTS = TWO_HOUR_TEXTS ? 3 : 2;

// In stage 6 the database keeps one confirmation back for each of these reads; every one of them tells Hone once.
const UNREAD_BEFORE_A_CONFIRMATION = ["permission", "binding", "sender", "country"] as const;

// Alerts each stage may raise.
export const EXPECTED_ALERTS: Record<Stage, Record<string, number>> = {
  "1-today": { sms_delivery_failed: REFUSED_US_TEXTS },
  "1a-today-first-step": { sms_delivery_failed: REFUSED_US_TEXTS },
  "1b-today-workers-running": { sms_delivery_failed: REFUSED_US_TEXTS },
  "2-today-after-migrations": { sms_delivery_failed: REFUSED_US_TEXTS },
  "3-new": {},
  "4-rolled-back": { sms_delivery_failed: REFUSED_US_TEXTS },
  "5-forward-again": {},
  "6-failures": { sms_active_studio_not_allowlisted: 1, sms_send_failed: UNREAD_BEFORE_A_CONFIRMATION.length, sms_studio_allowlist_unset: 1 },
  "7-us-account-present": {},
  "8-us-account-on": {},
  "9-us-account-failing": { sms_send_failed: 1 },
  "10-back-to-previous": { sms_send_failed: 1 },
};

export type WaitlistPerson = "answered_yes" | "recorded_by_studio" | "answered_no";
export const EXPECTED_WAITLIST: Record<Exclude<Stage, "6-failures">, Record<WaitlistPerson, number>> = {
  "1-today": { answered_yes: YES, recorded_by_studio: YES, answered_no: NO },
  "1a-today-first-step": { answered_yes: YES, recorded_by_studio: NO, answered_no: NO },
  "1b-today-workers-running": { answered_yes: YES, recorded_by_studio: NO, answered_no: NO },
  "2-today-after-migrations": { answered_yes: YES, recorded_by_studio: NO, answered_no: NO },
  "3-new": { answered_yes: YES, recorded_by_studio: NO, answered_no: NO },
  "4-rolled-back": { answered_yes: YES, recorded_by_studio: NO, answered_no: NO },
  "5-forward-again": { answered_yes: YES, recorded_by_studio: NO, answered_no: NO },
  "7-us-account-present": { answered_yes: YES, recorded_by_studio: NO, answered_no: NO },
  "8-us-account-on": { answered_yes: YES, recorded_by_studio: NO, answered_no: NO },
  "9-us-account-failing": { answered_yes: YES, recorded_by_studio: NO, answered_no: NO },
  "10-back-to-previous": { answered_yes: YES, recorded_by_studio: NO, answered_no: NO },
};
