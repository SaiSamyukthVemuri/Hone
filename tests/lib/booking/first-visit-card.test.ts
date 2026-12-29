import { replayPair } from "../../helpers/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";

const stub = vi.hoisted(() => ({
  scope: vi.fn(), config: vi.fn(), auth: vi.fn(), customer: vi.fn(), setup: vi.fn(), retrieve: vi.fn(),
  rpc: vi.fn(), lookup: vi.fn(), rejected: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/booking/first-visit-capability", () => ({ getFirstVisitCapability: stub.scope }));
vi.mock("@/lib/booking/first-visit-card", () => ({ loadFirstVisitCardConfig: stub.config }));
vi.mock("@/lib/consent/current-card-authorization", () => ({ getCardAuthorizationStatus: stub.auth }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/stripe/setup-intent", () => ({ getOrCreateStripeCustomerForCardOnFile: stub.customer, createCardOnFileSetupIntent: stub.setup }));
vi.mock("@/lib/stripe/studio-platform", () => ({ requireStripeForStudio: async () => ({ setupIntents: { retrieve: stub.retrieve } }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({
  rpc: stub.rpc, from: () => ({select() {return this;}, eq() {return this;}, not() {return this;}, limit: stub.rejected, maybeSingle: stub.lookup}),
}) }));
import { beginFirstVisitCard, checkFirstVisitCard } from "@/app/book/[slug]/first-visit-card-actions";

const intent = {
  id: "seti_ABC", client_secret: "test-secret", status: "requires_payment_method", usage: "off_session",
  customer: "cus_1", livemode: false, metadata: { hone_booking_hold_id:"h", hone_studio_id:"s",
    hone_client_id:"c", hone_card_authorization_signature_id:"sig" },
};
describe("first-visit card setup", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    stub.scope.mockResolvedValue({holdId:"h", clientId:"c", studioId:"s", sessionId:"session"});
    stub.config.mockResolvedValue({kind:"ready",stripeAccountId:"acct_1",policy:"required"});
    stub.auth.mockResolvedValue({kind:"signed_current",signatureId:"sig"});
    stub.customer.mockResolvedValue({ok:true,stripeCustomerId:"cus_1"});
    stub.setup.mockResolvedValue({ok:true,setupIntentId:intent.id,stripeLivemode:false});
    stub.retrieve.mockResolvedValue(intent);
    stub.rpc.mockImplementation(async (_,p) => ({data:{intent:p.p_intent ?? null}}));
    stub.lookup.mockResolvedValue({data:{hold_id:"h",stripe_account_id:"acct_1",stripe_livemode:false}});
    stub.rejected.mockResolvedValue({data:[]});
  });

  it("accepts a disabled policy only for a current, validated hold without claiming a saved card", async () => {
    stub.config.mockResolvedValue({ kind: "disabled" });
    stub.rpc.mockResolvedValue({ data: true });
    expect(await beginFirstVisitCard("h")).toEqual({ kind: "not_required" });
    expect(await checkFirstVisitCard(intent.id, "h")).toBe("not_required");
    expect(stub.rpc).toHaveBeenCalledWith("booking_card_requirement_met", {
      p_studio_id: "s", p_client_id: "c", p_hold_id: "h",
    });
    expect(await checkFirstVisitCard(intent.id, "other")).toBe("rejected");
    expect(stub.rpc).toHaveBeenCalledTimes(2);
    stub.rpc.mockResolvedValue({ data: false });
    expect(await beginFirstVisitCard("h")).toMatchObject({ kind: "error" });
    stub.rpc.mockResolvedValue({ data: true, error: { code: "42501" } });
    expect(await checkFirstVisitCard(intent.id, "h")).toBe("rejected");
    expect(stub.setup).not.toHaveBeenCalled();
    expect(stub.customer).not.toHaveBeenCalled();
  });

  it("[seed 6364] concurrent first visit card forms target one hold and one bound intent", async () => {
    let bound: string | null = null;
    stub.rpc.mockImplementation(async (name, args) => {
      expect(name).toBe("reserve_first_visit_card");
      if (!args.p_intent) return { data: { intent: bound } };
      if (bound && args.p_intent !== bound) return { error: { code: "HN409" } };
      bound = args.p_intent;
      return { data: { intent: bound } };
    });
    const results = await replayPair(() => beginFirstVisitCard("h"));
    expect(results).toMatchObject(Array(2).fill({ kind: "ready", setupIntentId: intent.id }));
    expect(bound).toBe(intent.id);
    expect(stub.setup).toHaveBeenCalled();
    for (const [args] of stub.setup.mock.calls) expect(args).toMatchObject({ bookingHoldId: "h", cardAuthorizationSignatureId: "sig" });
    stub.setup.mockClear();
    expect(await beginFirstVisitCard("h")).toMatchObject({ kind: "ready", setupIntentId: intent.id });
    expect(stub.setup).not.toHaveBeenCalled();
  });

  it("uses only the booking capability and holds back the secret until binding succeeds",async()=>{
    expect(await beginFirstVisitCard("h")).toEqual({kind:"ready",resume:false,clientSecret:"test-secret",setupIntentId:intent.id,stripeAccountId:"acct_1"});
    expect(stub.customer).toHaveBeenCalledWith(expect.objectContaining({bookingSessionId:"session",studioId:"s",clientId:"c"}));
    expect(stub.setup).toHaveBeenCalledWith(expect.objectContaining({bookingHoldId:"h",cardAuthorizationSignatureId:"sig"}));
    expect(stub.retrieve).toHaveBeenCalledWith(intent.id,{}, {stripeAccount:"acct_1"});
    stub.rpc.mockResolvedValueOnce({data:{intent:null}}).mockResolvedValueOnce({data:null});
    expect(await beginFirstVisitCard("h")).toEqual({kind:"error",message:expect.any(String)});
  });
  it("blocks an expired scope, an unavailable account and stale authorization before Stripe",async()=>{
    expect((await beginFirstVisitCard("other")).kind).toBe("error");
    stub.scope.mockResolvedValueOnce(null);
    expect((await beginFirstVisitCard("h")).kind).toBe("error");
    stub.config.mockResolvedValueOnce({kind:"unavailable",required:true});
    expect((await beginFirstVisitCard("h")).kind).toBe("error");
    stub.auth.mockResolvedValueOnce({kind:"signed_out_of_date"});
    expect((await beginFirstVisitCard("h")).kind).toBe("error");
    expect(stub.customer).not.toHaveBeenCalled();
  });
  it.each([{customer:"cus_other"},{livemode:true},{metadata:null},{id:"seti_B"},{usage:"on_session"},
    ...Object.keys(intent.metadata).map(k=>({metadata:{...intent.metadata,[k]:"wrong"}}))])("rejects unexpected provider lineage %j",async change=>{
    stub.retrieve.mockResolvedValue({...intent,...change});
    expect(await beginFirstVisitCard("h")).toEqual({kind:"error",message:expect.any(String)});
  });
  it("distinguishes terminal webhook failure from a transient event lookup failure",async()=>{
    stub.rpc.mockResolvedValue({data:false});
    stub.rejected.mockResolvedValueOnce({error:{}}).mockResolvedValueOnce({data:[{id:"evt_1"}]});
    expect(await checkFirstVisitCard(intent.id,"h")).toBe("pending");
    expect(await checkFirstVisitCard(intent.id,"h")).toBe("rejected");
    stub.lookup.mockResolvedValueOnce({data:null});
    expect(await checkFirstVisitCard(intent.id,"h")).toBe("rejected");
    expect(stub.rejected).toHaveBeenCalledTimes(2);
  });
  it("requires a fresh start for a canceled setup without returning a secret",async()=>{
    stub.retrieve.mockResolvedValue({...intent,status:"canceled"});
    expect(await beginFirstVisitCard("h")).toEqual({kind:"error",message:expect.stringMatching(/canceled/)});
  });
  it("continues an unfinished bank challenge without creating another setup",async()=>{
    stub.rpc.mockResolvedValue({data:{intent:intent.id}});
    stub.retrieve.mockResolvedValue({...intent,status:"requires_action"});
    expect(await beginFirstVisitCard("h")).toMatchObject({kind:"ready",resume:true,setupIntentId:intent.id});
    expect(stub.setup).not.toHaveBeenCalled();
  });
  it("resumes a successful provider operation but does not confirm until persisted",async()=>{
    stub.rpc.mockResolvedValue({data:{intent:intent.id}});
    stub.retrieve.mockResolvedValue({...intent,status:"succeeded"});
    expect(await beginFirstVisitCard("h")).toEqual({kind:"waiting",setupIntentId:intent.id});
    expect(stub.setup).not.toHaveBeenCalled();
    stub.rpc.mockResolvedValueOnce({data:false}).mockResolvedValueOnce({data:true,error:{}}).mockResolvedValueOnce({data:true});
    expect(await checkFirstVisitCard(intent.id,"h")).toBe("pending");
    expect(await checkFirstVisitCard(intent.id,"h")).toBe("pending");
    expect(await checkFirstVisitCard(intent.id,"h")).toBe("saved");
    stub.lookup.mockResolvedValueOnce({data:null});
    expect(await checkFirstVisitCard(intent.id,"h")).toBe("rejected");
    expect(await checkFirstVisitCard("pi_notSetup","h")).toBe("rejected");
  });
});
