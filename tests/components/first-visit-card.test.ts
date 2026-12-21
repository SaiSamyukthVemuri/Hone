// @vitest-environment jsdom
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { describe,expect,it,vi } from "vitest";
import type { FirstVisitCardFieldHandle } from "@/lib/booking/card-slot-contract";

const f = vi.hoisted(()=>({begin:vi.fn(),check:vi.fn(),confirm:vi.fn()}));
vi.mock("@/app/book/[slug]/first-visit-card-actions",()=>({beginFirstVisitCard:f.begin,checkFirstVisitCard:f.check}));
vi.mock("@stripe/stripe-js",()=>({loadStripe:vi.fn()}));
vi.mock("@stripe/react-stripe-js",()=>({
  Elements:({children}:{children:unknown})=>children, CardElement:()=>null,
  useElements:()=>({getElement:()=>({})}),useStripe:()=>({confirmCardSetup:f.confirm}),
}));
import FirstVisitCardField from "@/components/booking/FirstVisitCardField";
import FirstVisitCardPolicy from "@/components/booking/FirstVisitCardPolicy";

describe("First visit Stripe field",()=>{
  it("does not save optional cards by default and coalesces duplicate submits through authentication and persistence",async()=>{
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
    const div=document.createElement("div");
    const root=createRoot(div);
    const ref=createRef<FirstVisitCardFieldHandle>();
    const onChange=vi.fn();
    try {
      await act(async()=>root.render(createElement(FirstVisitCardField,{ref,policy:"optional",disabled:false,onChange,stripeAccountId:"acct_1",publishableKey:"pk_test_example"})));
      expect(await ref.current!.confirm("h")).toEqual({ok:true});
      expect(f.begin).not.toHaveBeenCalled();
      await act(async()=>div.querySelector("input")!.click());
      expect(onChange).toHaveBeenCalledWith({selected:true,complete:false});
      f.begin.mockResolvedValue({kind:"ready",clientSecret:"test-secret",setupIntentId:"seti_X",stripeAccountId:"acct_1"});
      f.confirm.mockResolvedValueOnce({error:{code:"authentication_failed"}}).mockResolvedValue({setupIntent:{id:"seti_X",status:"succeeded"}});
      await act(async()=>{expect((await ref.current!.confirm("h")).ok).toBe(false);});
      expect(f.check).not.toHaveBeenCalled();
      f.check.mockResolvedValue("saved");
      await act(async()=>{
        const first=ref.current!.confirm("h");
        expect(ref.current!.confirm("h")).toBe(first);
        expect(await first).toEqual({ok:true});
      });
      expect(f.confirm).toHaveBeenCalledTimes(2);
      expect(f.check).toHaveBeenCalledWith("seti_X", "h");
      f.check.mockResolvedValueOnce("not_required");
      await act(async()=>{ expect(await ref.current!.confirm("h")).toEqual({ok:true}); });
      f.begin.mockResolvedValueOnce({kind:"not_required"});
      await act(async()=>{ expect(await ref.current!.confirm("other")).toEqual({ok:true}); });
      expect(f.confirm).toHaveBeenCalledTimes(2);
      await act(async()=>root.render(createElement(FirstVisitCardPolicy,{disabled:false,value:"required",ready:false,onChange})));
      expect([...div.querySelectorAll("input")].map(e=>[e.value,e.disabled,e.checked])).toEqual([["disabled",false,false],["optional",true,false],["required",true,true]]);
    }finally{await act(async()=>root.unmount());vi.unstubAllGlobals();}
  });
});
