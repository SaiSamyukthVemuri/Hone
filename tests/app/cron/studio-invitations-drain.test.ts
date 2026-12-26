import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ drain: vi.fn(async () => 1), welcome: vi.fn(async () => 2) }));
vi.mock("@/lib/email/send-studio-invitation", () => ({ drainStudioMessages: h.drain, studioMailDeps: () => ({}) }));
vi.mock("@/lib/email/send-studio-welcome", () => ({ drainStudioWelcomes: h.welcome, studioWelcomeDeps: () => ({}) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://twin.example.test" }));
vi.mock("@/lib/cron/auth", () => ({ isAuthorizedCronRequest: (req: Request) => req.headers.get("authorization") === "Bearer right" }));
import { GET } from "@/app/api/cron/subscription-emails/route";

const call = (key: string) => GET(new Request("https://twin.example.test/api/cron/subscription-emails", { headers: { authorization: "Bearer " + key } }));
beforeEach(() => { vi.clearAllMocks(); vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", ""); vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", ""); vi.stubEnv("HONE_BILLING_ACCEPTANCE_EMAILS", ""); });

describe("invitations that wait to be sent", () => {
  it("leave with the five-minute job, also while card billing is off", async () => {
    expect(await (await call("right")).json()).toEqual({ enabled: false, welcomes: 2 });
    expect(h.drain).toHaveBeenCalledTimes(1);
  });
  it("never leave for a caller without the job's key", async () => {
    expect((await call("wrong")).status).toBe(401);
    expect(h.drain).not.toHaveBeenCalled();
  });
  it("a failure there does not stop the rest of the job", async () => {
    h.drain.mockRejectedValueOnce(new Error("down"));
    expect((await call("right")).status).toBe(200);
  });
});
