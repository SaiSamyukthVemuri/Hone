// What each stage must do for a studio shaped like the first one to use texts: one row per person, one word per kind of text.
export const STAGES = ["1-today", "2-today-after-migrations", "3-new", "4-rolled-back", "5-forward-again", "6-failures"] as const;
export type Stage = (typeof STAGES)[number];
export type Release = "today" | "new";
export const RELEASE: Record<Stage, Release> = {
  "1-today": "today",
  "2-today-after-migrations": "today",
  "3-new": "new",
  "4-rolled-back": "today",
  "5-forward-again": "new",
  "6-failures": "new",
};

export type Person =
  | "agreed"
  | "agreed_no_email"
  | "agreed_us_phone"
  | "agreed_then_changed_phone"
  | "no_consent"
  | "stopped"
  | "stopped_then_started"
  | "stopped_in_the_gap"
  | "stopped_on_new"
  | "stopped_in_the_rollback"
  | "agreed_in_the_gap"
  | "agreed_on_new"
  | "agreed_in_the_rollback"
  | "changed_phone_after_the_apply"
  | "started_on_new";

const YES = 1;
const NO = 0;
type Row = Partial<Record<Person, number>>;

const ALWAYS: Row = { agreed: YES, agreed_no_email: YES, agreed_then_changed_phone: YES, no_consent: NO, stopped: NO };

// Texts of each kind a person gets for one appointment. 1 is sent once, 0 is not sent.
// started_on_new sent STOP before the release and START after it. 0409 copies no consent over a STOP, so START alone does not
// bring texts back, as in today's application; the reply says so. A STOP taken after the release can be undone (stage 5).
export const EXPECTED: Record<Exclude<Stage, "6-failures">, Row> = {
  "1-today": { ...ALWAYS, agreed_us_phone: YES, stopped_then_started: NO, stopped_in_the_gap: YES, stopped_on_new: YES, stopped_in_the_rollback: YES, changed_phone_after_the_apply: YES, started_on_new: NO },
  "2-today-after-migrations": { ...ALWAYS, agreed_us_phone: YES, stopped_then_started: NO, stopped_in_the_gap: NO, stopped_on_new: YES, stopped_in_the_rollback: YES, agreed_in_the_gap: YES, changed_phone_after_the_apply: YES, started_on_new: NO },
  "3-new": { ...ALWAYS, agreed_us_phone: NO, stopped_then_started: NO, stopped_in_the_gap: NO, stopped_on_new: NO, stopped_in_the_rollback: YES, agreed_in_the_gap: YES, agreed_on_new: YES, changed_phone_after_the_apply: NO, started_on_new: NO },
  "4-rolled-back": { ...ALWAYS, agreed_us_phone: YES, stopped_then_started: NO, stopped_in_the_gap: NO, stopped_on_new: NO, stopped_in_the_rollback: NO, agreed_in_the_gap: YES, agreed_on_new: YES, agreed_in_the_rollback: YES, changed_phone_after_the_apply: YES, started_on_new: NO },
  "5-forward-again": { ...ALWAYS, agreed_us_phone: NO, stopped_then_started: NO, stopped_in_the_gap: NO, stopped_on_new: NO, stopped_in_the_rollback: NO, agreed_in_the_gap: YES, agreed_on_new: YES, agreed_in_the_rollback: YES, changed_phone_after_the_apply: NO, started_on_new: NO },
};

// Alerts each stage may raise. Today's application tries the US phone and the carrier refuses it; the new one never tries.
export const EXPECTED_ALERTS: Record<Stage, Record<string, number>> = {
  "1-today": { sms_delivery_failed: 3 },
  "2-today-after-migrations": { sms_delivery_failed: 3 },
  "3-new": {},
  "4-rolled-back": { sms_delivery_failed: 3 },
  "5-forward-again": {},
  "6-failures": { sms_active_studio_not_allowlisted: 1, sms_studio_allowlist_unset: 1 },
};

export type WaitlistPerson = "answered_yes" | "recorded_by_studio" | "answered_no";
export const EXPECTED_WAITLIST: Record<Exclude<Stage, "6-failures">, Record<WaitlistPerson, number>> = {
  "1-today": { answered_yes: YES, recorded_by_studio: YES, answered_no: NO },
  "2-today-after-migrations": { answered_yes: YES, recorded_by_studio: NO, answered_no: NO },
  "3-new": { answered_yes: YES, recorded_by_studio: NO, answered_no: NO },
  "4-rolled-back": { answered_yes: YES, recorded_by_studio: NO, answered_no: NO },
  "5-forward-again": { answered_yes: YES, recorded_by_studio: NO, answered_no: NO },
};
