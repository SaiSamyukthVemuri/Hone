// Constraint: Supabase sets the length and judges the code; supabase/config.toml holds the same number.
export const EMAIL_CODE_DIGITS = 8;
export const EMAIL_CODE_WORDS = "eight-digit code";

export const EMAIL_CODE_FIELD = {
  type: "text",
  inputMode: "numeric",
  autoComplete: "one-time-code",
  pattern: "[0-9 ]{6,12}",
  maxLength: 12,
  placeholder: "12345678",
  title: "Enter the eight digits from the email",
} as const;

// Constraint: six to ten digits, so a project with another code length does not lock anybody out.
export function parseEmailCode(raw: unknown): string | null {
  const code = String(raw ?? "").replace(/\s+/g, "");
  return /^\d{6,10}$/.test(code) ? code : null;
}
