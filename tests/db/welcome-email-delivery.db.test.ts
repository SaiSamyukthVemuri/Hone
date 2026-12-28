import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool } from "./helpers/harness";
const hoisted = vi.hoisted(() => ({ sends: 0 }));
vi.mock("@/lib/email/client", () => ({
  FROM_ADDRESS: "Hone <hello@hone.care>",
  getResendTransport: () => ({
    emails: {
      send: async () => {
        hoisted.sends += 1;
        await new Promise((r) => setTimeout(r, 250));
        return { error: null };
      },
    },
  }),
}));
import { deliverWelcomeEmail } from "@/lib/email/send-welcome";
afterAll(async () => {
  await closePool();
});
beforeEach(() => {
  hoisted.sends = 0;
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const admin: any = {
  rpc: async (fn: string, params: Record<string, unknown>) => {
    if (fn === "claim_welcome_email_attempt") {
      const r = await adminQuery(
        `select public.claim_welcome_email_attempt($1) as v`,
        [params.p_studio_id],
      );
      return { data: r.rows[0].v ?? null, error: null };
    }
    if (fn === "record_welcome_email_result") {
      const r = await adminQuery(
        `select public.record_welcome_email_result($1, $2, $3) as v`,
        [params.p_studio_id, params.p_attempt_id, params.p_status],
      );
      return { data: r.rows[0].v, error: null };
    }
    throw new Error(`unexpected rpc ${fn}`);
  },
};
async function seedBareStudio(): Promise<string> {
  const studioId = randomUUID();
  await adminQuery(
    `insert into public.studios (id, name, owner_email) values ($1, $2, $3)`,
    [studioId, "Delivery Race", `owner-${studioId.slice(0, 8)}@harness.local`],
  );
  return studioId;
}
function deliver(studioId: string) {
  return deliverWelcomeEmail(admin, {
    studioId,
    ownerDisplayName: null,
    // A resend.dev test inbox: outside the production origin the welcome sender mails nothing else (#1878 recipient guard).
    // The transport is mocked above, so nothing leaves the process.
    ownerEmail: "delivered+race@resend.dev",
    studioName: "Delivery Race",
    plan: null,
    invited: true,
    origin: "http://localhost:3000",
  });
}
describe("deliverWelcomeEmail — one provider delivery under concurrency", () => {
  it("two concurrent deliveries -> ONE provider send, one 'sent', one 'already_in_progress'", async () => {
    const studioId = await seedBareStudio();
    const [a, b] = await Promise.all([deliver(studioId), deliver(studioId)]);
    expect(hoisted.sends).toBe(1);
    expect([a, b].filter((x) => x === "sent")).toHaveLength(1);
    expect([a, b].filter((x) => x === "already_in_progress")).toHaveLength(1);
    const st = await adminQuery(
      `select welcome_email_status, welcome_email_last_sent_at
         from public.studio_onboarding where studio_id=$1`,
      [studioId],
    );
    expect(st.rows[0].welcome_email_status).toBe("sent");
    expect(st.rows[0].welcome_email_last_sent_at).not.toBeNull();
  });
});
