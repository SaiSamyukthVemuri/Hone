import { beforeEach, expect, it, vi } from "vitest";
import { loadFirstVisitCardConfig, isFirstVisitCardReady } from "@/lib/booking/first-visit-card";

const f = vi.hoisted(()=>({policy:"required", template:true, enabled:true, key:"pk_test_example",platform:true}));
vi.mock("server-only",()=>({}));
vi.mock("@/lib/stripe/server",()=>({inferStripeLivemode:()=>false}));
vi.mock("@/lib/stripe/studio-platform",()=>({resolveStudioPlatform:async()=>({ok:f.platform,platform:"CA"})}));
vi.mock("@/lib/stripe/publishable-key",()=>({resolveStripePublishableKey:()=>({ok:true,key:f.key})}));
vi.mock("@/lib/supabase/admin-server",()=>({createAdminClient:()=>({
  from(table:string) {
    const filters = new Map<string,unknown>();
    return {
      select(){return this;},
      eq(k:string,v:unknown){filters.set(k,v);return this;},
      single(){return { data:{booking_card_policy:f.policy} };},
      maybeSingle(){
        if(filters.get("studio_id")!=="s")return {data:null};
        if(table==="studio_payment_settings")return {data:f.enabled && filters.get("stripe_livemode")===false &&
          filters.get("stripe_charges_enabled")===true && filters.get("stripe_account_status")==="enabled" ? {stripe_account_id:"acct_1"}:null};
        return {data:f.template && filters.get("is_live")===true && filters.get("status")==="active" &&
          filters.get("form_type")==="card_authorization" ? {id:"template"}:null};
      },
    };
  },
})}));
beforeEach(()=>{Object.assign(f,{policy:"required",template:true,enabled:true,key:"pk_test_example",platform:true});});
it.each(["required","optional"])("offers %s without using the service price",async(policy)=>{
  f.policy=policy;
  expect(await loadFirstVisitCardConfig("s")).toEqual({kind:"ready",policy,publishableKey:f.key,stripeAccountId:"acct_1"});
});
it("disabled never offers setup, including when ready for owner activation",async()=>{
  f.policy="disabled";
  expect(await loadFirstVisitCardConfig("s")).toEqual({kind:"disabled"});
  expect(await isFirstVisitCardReady("s")).toBe(true);
});
it.each([{template:false},{platform:false},{enabled:false},{key:"pk_live_wrong"}])("does not downgrade required when dependencies fail %j",async(fields)=>{
  Object.assign(f,fields);
  expect(await loadFirstVisitCardConfig("s")).toEqual({kind:"unavailable",required:true});
  expect(await isFirstVisitCardReady("s")).toBe(false);
  f.policy="optional";
  expect(await loadFirstVisitCardConfig("s")).toEqual({kind:"unavailable",required:false});
});
