import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { drainTextingEmails } from "@/lib/email/send-texting-email";
import { buildTextingEmail } from "@/lib/email/templates/texting-setup";
import type { StudioWelcomeDeps } from "@/lib/email/send-studio-welcome";

const claim = { id: "email-1", lease: "lease-1", studio_name: "Studio <One>", kind: "ready", step: "texting_ready", title: "Your texts are on", body: "Clients now get texts.", recipient: "owner@example.test" };
let claims: unknown[];
let calls: Array<[string, Record<string, unknown>]>;
let sends: Array<[Record<string, string>, unknown]>;
let answer: () => unknown;
const deps = (over: Partial<StudioWelcomeDeps> = {}) => ({
  rpc: async (fn: string, args: Record<string, unknown>) => {
    calls.push([fn, args]);
    return { data: fn === "claim_studio_texting_email" ? (claims.shift() ?? null) : true, error: null };
  },
  transport: { emails: { send: async (mail: Record<string, string>, options: unknown) => (sends.push([mail, options]), answer()) } },
  origin: "https://hone.care", fake: false, ...over,
}) as unknown as StudioWelcomeDeps;
const finished = () => calls.filter(([fn]) => fn === "finish_studio_texting_email").map(([, args]) => args.p_sent);
const drain = (over?: Partial<StudioWelcomeDeps>) => drainTextingEmails(deps(over), { studioId: null, reminders: ["US", "CA"] });
beforeEach(() => {
  [claims, calls, sends] = [[claim], [], []];
  answer = () => ({ data: { id: "provider-id" }, error: null });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("sending", () => {
  it("sends each claimed email once, under its own delivery key, and records it", async () => {
    expect(await drain()).toEqual({ sent: 1, ok: true });
    expect(sends).toHaveLength(1);
    expect(sends[0]![0]).toMatchObject({ to: "owner@example.test", subject: "Studio <One>: Your texts are on" });
    expect(sends[0]![1]).toEqual({ idempotencyKey: "hone-texting/email-1" });
    expect(finished()).toEqual([true]);
  });
  it("an answer that never came is not recorded as sent or refused, so the next try repeats the same key", async () => {
    answer = () => { throw new Error("timeout"); };
    expect(await drain()).toEqual({ sent: 0, ok: false });
    expect(finished()).toEqual([]);
  });
  it("marks an email to the test site's one approved inbox, and never one from the live site", async () => {
    vi.stubEnv("HONE_BILLING_TEST_RECIPIENT_ALLOWLIST", claim.recipient);
    claims = [claim, claim];
    await drain({ origin: "https://hone-staging.example", testInbox: claim.recipient });
    expect(sends.map(([mail]) => mail.subject)).toEqual([expect.stringMatching(/^\[Test\] /), expect.stringMatching(/^\[Test\] /)]);
    claims = [claim];
    await drain({ testInbox: claim.recipient });
    expect(sends.at(-1)![0].subject).not.toContain("[Test]");
  });
  it("one failed email does not stop the next one", async () => {
    claims = [claim, { ...claim, id: "email-2" }];
    let first = true;
    answer = () => { if (first) { first = false; throw new Error("timeout"); } return { data: { id: "x" }, error: null }; };
    expect(await drain()).toEqual({ sent: 1, ok: false });
  });
  it("sends nothing without a mail service, and hands the email back", async () => {
    expect(await drain({ transport: null })).toEqual({ sent: 0, ok: false });
    expect(sends).toEqual([]);
    expect(finished()).toEqual([false]);
  });
  it("puts no address and no studio into the log", async () => {
    answer = () => { throw new Error("owner@example.test"); };
    await drain();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toMatch(/example\.test|Studio/);
  });
});

describe("the wording", () => {
  const build = (message: Parameters<typeof buildTextingEmail>[0]["message"]) => buildTextingEmail({ studioName: "Studio <One>", origin: "https://hone.example/", message });
  it("news repeats the notice the owner sees in Hone, escaped, with the way to the page", () => {
    const mail = build({ kind: "news", title: "Your texts are on", body: "A & B" });
    expect(mail.html).toContain("A &amp; B");
    expect(mail.html).toContain("Studio &lt;One&gt;");
    expect(mail.text).toContain("https://hone.example/settings/integrations/text-messaging");
    expect(mail.text).not.toMatch(/reminder/i);
  });
  it.each(["setup", "correction"] as const)("the %s reminder says that emails go on, how often it comes and how to stop it", (step) => {
    const { text } = build({ kind: "reminder", step });
    expect(text).toMatch(/Email reminders (still )?go out/);
    expect(text).toContain("at most three times");
    expect(text).toContain("stop it on the same page");
  });
});
