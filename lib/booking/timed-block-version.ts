export const STALE_BLOCK_MESSAGE =
  "This block was changed by someone else. The latest version is now shown; check it and try again.";

export type ExpectedBlockVersion =
  | { kind: "absent" }
  | { kind: "present"; value: string }
  | { kind: "invalid" };

const VERSION_SHAPE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

export function readExpectedBlockVersion(
  raw: FormDataEntryValue | null | undefined,
): ExpectedBlockVersion {
  if (typeof raw !== "string") return { kind: "absent" };
  const value = raw.trim();
  if (value.length === 0) return { kind: "absent" };
  return VERSION_SHAPE.test(value) ? { kind: "present", value } : { kind: "invalid" };
}
