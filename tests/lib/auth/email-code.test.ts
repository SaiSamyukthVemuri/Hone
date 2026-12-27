import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EMAIL_CODE_DIGITS, EMAIL_CODE_FIELD, EMAIL_CODE_WORDS, parseEmailCode } from "@/lib/auth/email-code";
const read = (f: string) => readFileSync(path.resolve(__dirname, "../../..", f), "utf8");

describe("the emailed sign-in code", () => {
  it("has the length that supabase/config.toml gives the email code", () => {
    const section = read("supabase/config.toml").split(/^(?=\[)/m).find((s) => s.startsWith("[auth.email]\n")) ?? "";
    expect(section.match(/^otp_length = (\d+)$/m)?.[1]).toBe(String(EMAIL_CODE_DIGITS));
    expect(EMAIL_CODE_DIGITS).toBe(8);
    expect(EMAIL_CODE_WORDS).toBe("eight-digit code");
  });
  it.each([["12345678", "12345678"], [" 1234 5678\n", "12345678"], ["123456", "123456"], ["1234567890", "1234567890"]])(
    "takes %j, also from a project with another length", (raw, code) => expect(parseEmailCode(raw)).toBe(code));
  it.each(["12345", "12345678901", "1234567a", "", null, undefined])("refuses %j", (raw) => expect(parseEmailCode(raw)).toBeNull());
  it("lets the browser field take what the server takes", () => {
    const pattern = new RegExp(`^(?:${EMAIL_CODE_FIELD.pattern})$`);
    for (const ok of ["12345678", "1234 5678", "123456", "1234567890"]) expect(ok).toMatch(pattern);
    for (const no of ["12345", "abcdefgh"]) expect(no).not.toMatch(pattern);
    expect(EMAIL_CODE_FIELD.placeholder).toHaveLength(EMAIL_CODE_DIGITS);
  });
  it.each(["app/(auth)/login/actions.ts", "app/signup/actions.ts"])("%s has no second rule", (file) => {
    expect(read(file)).toMatch(/parseEmailCode\(/);
    expect(read(file)).not.toMatch(/\{6,10\}/);
  });
  it.each(["app/(auth)/login/LoginForm.tsx", "app/signup/SignupForm.tsx"])("%s uses the shared field", (file) => {
    expect(read(file)).toContain("{...EMAIL_CODE_FIELD}");
    expect(read(file)).not.toMatch(/pattern="/);
  });
});
