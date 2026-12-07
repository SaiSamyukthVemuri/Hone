import { randomUUID } from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COUNT = /^\d{1,9}$/;

export type ShownNumbers = { fit: number; active: number; extra: number };

export type OverInviteSubmission = {
  batchKey: string;
  confirmed: boolean;
  noTimesAcknowledged: boolean;
  entryIds: string[];
  shown: ShownNumbers | null;
  droppedMalformed: boolean;
};

export type ParsedOverInvite = { ok: true; submission: OverInviteSubmission } | { ok: false; reason: "malformed_submission" };

const text = (v: FormDataEntryValue | null): string | null => (typeof v === "string" ? v : null);

export function newBatchKey(): string {
  return randomUUID();
}

export function parseOverInviteForm(formData: FormData): ParsedOverInvite {
  const batchKey = text(formData.get("batchKey"));
  if (batchKey === null || !UUID.test(batchKey)) return { ok: false, reason: "malformed_submission" };

  const seen = new Set<string>();
  const entryIds: string[] = [];
  let droppedMalformed = false;
  for (const raw of formData.getAll("entryId")) {
    if (typeof raw !== "string" || !UUID.test(raw)) {
      droppedMalformed = true;
      continue;
    }
    const id = raw.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    entryIds.push(id);
  }

  const nums = ["shownFit", "shownActive", "shownExtra"].map((k) => text(formData.get(k)));
  const shown: ShownNumbers | null = nums.every((v) => v !== null && COUNT.test(v))
    ? { fit: Number(nums[0]), active: Number(nums[1]), extra: Number(nums[2]) }
    : null;

  return {
    ok: true,
    submission: { batchKey, confirmed: text(formData.get("confirmed")) === "on", noTimesAcknowledged: text(formData.get("ackNoTimes")) === "on", entryIds, shown, droppedMalformed },
  };
}
