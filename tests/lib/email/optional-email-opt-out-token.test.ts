import { beforeEach, describe, expect, it } from "vitest";
import {
  generateOptionalEmailOptOutToken,
  verifyOptionalEmailOptOutToken,
} from "@/lib/email/optional-email-opt-out-token";
import { generateCancellationToken, verifyCancellationToken } from "@/lib/booking/tokens";

const S = "11111111-1111-4111-8111-111111111111";
const C = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  process.env.APPOINTMENT_SIGNING_SECRET = "s".repeat(40);
});

describe("optional email opt-out token", () => {
  it("round-trips the studio and client", () => {
    const t = generateOptionalEmailOptOutToken(S, C)!;
    expect(verifyOptionalEmailOptOutToken(t)).toEqual({ ok: true, studioId: S, clientId: C });
  });
  it("refuses a tampered payload, a tampered signature and a different secret", () => {
    const t = generateOptionalEmailOptOutToken(S, C)!;
    const [p, sig] = t.split(".");
    const other = Buffer.from(JSON.stringify({ s: C, c: S })).toString("base64url");
    expect(verifyOptionalEmailOptOutToken(`${other}.${sig}`)).toEqual({ ok: false });
    expect(verifyOptionalEmailOptOutToken(`${p}.${sig.slice(0, -1)}A`).ok).toBe(false);
    process.env.APPOINTMENT_SIGNING_SECRET = "t".repeat(40);
    expect(verifyOptionalEmailOptOutToken(t)).toEqual({ ok: false });
  });
  it("is not interchangeable with a cancellation token signed with the same secret", () => {
    const cancel = generateCancellationToken(S, new Date(Date.now() + 60_000));
    expect(verifyOptionalEmailOptOutToken(cancel).ok).toBe(false);
    expect(verifyCancellationToken(generateOptionalEmailOptOutToken(S, C)!).ok).toBe(false);
  });
  it("issues nothing without a secret or for a non-uuid id", () => {
    expect(generateOptionalEmailOptOutToken("not-a-uuid", C)).toBeNull();
    delete process.env.APPOINTMENT_SIGNING_SECRET;
    expect(generateOptionalEmailOptOutToken(S, C)).toBeNull();
  });
});
