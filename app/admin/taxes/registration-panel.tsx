"use client";

import Link from "next/link";
import { useState } from "react";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { actionClass, Card, FIELD, Tag } from "@/components/admin/kit";
import { shortDay } from "@/lib/admin/business/period";

const CHECKS = ["Selling entity", "Registration type and number", "Effective date"] as const;
export type ReviewedPlace = { place: string; entity: string; type: string; number: string; effectiveOn: string; day: string };

export function RegistrationPanel({ places, reviewed, first }: { places: { key: string; name: string }[]; reviewed: ReviewedPlace[] | null; first: string }) {
  const [place, setPlace] = useState(first);
  const [ready, setReady] = useState<string[]>([]);
  const known = reviewed?.find((r) => r.place === place);
  const name = places.find((p) => p.key === place)!.name;
  const all = ready.length === CHECKS.length;
  const facts = known ? [known.entity, `${known.type}, ${known.number}`, `${shortDay(known.effectiveOn)}, ${known.effectiveOn.slice(0, 4)}`] : [];
  return (
    <Card title="Review registration" className="flex flex-col pb-7 pt-[1rem]">
      <label className="mt-[1.6875rem] block text-[0.9375rem] font-bold leading-6">
        Where is Hone registered?
        <span className="relative mt-2.5 block font-normal"><select value={place} onChange={(e) => { setPlace(e.target.value); setReady([]); }} className={cx(FIELD, "block h-[2.9375rem] w-full cursor-pointer appearance-none pr-10")}>
          {places.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
        </select><span aria-hidden="true" className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-lg">↓</span></span>
      </label>
      <div className="mt-[1.375rem]">{known ? <Tag tone="success">Details confirmed {known.day}</Tag> : reviewed ? <Tag tone="warning">Registration unverified</Tag> : <Tag tone="danger">Reviews could not be read</Tag>}</div>
      {known ? (
        <dl className="mt-3 text-[0.9375rem]">{CHECKS.map((check, i) => <div key={check} className="flex min-h-10 items-center justify-between gap-4"><dt className="text-fg-muted">{check}</dt><dd className="m-0 text-right font-bold">{facts[i]}</dd></div>)}</dl>
      ) : (
        <fieldset className="mt-3">
          <legend className="sr-only">Details you have for {name}</legend>
          {CHECKS.map((check) => (
            <label key={check} className="flex min-h-[44px] cursor-pointer items-center gap-3 text-[0.9375rem] sm:min-h-10">
              <input type="checkbox" checked={ready.includes(check)} onChange={(e) => setReady(e.target.checked ? [...ready, check] : ready.filter((r) => r !== check))} className={cx("size-[1.0625rem] cursor-pointer accent-[var(--color-accent)]", FOCUS_RING)} />
              {check}
            </label>
          ))}
        </fieldset>
      )}
      <p className="mt-[1.6875rem] max-w-[24rem] text-[0.9375rem] leading-[1.375rem] text-fg-muted">
        {known ? "This record starts nothing. Collection starts only from Start collecting, further down." : `${all ? "" : "Tick what you have at hand. "}Confirm these details with your accountant before enabling collection in ${name}.`}
      </p>
      <div className="mt-auto pt-6">
        {known || all ? <Link href={"/admin/taxes/registration?place=" + place} className={cx(actionClass(known ? "light" : "dark"), "w-full")}>{known ? "Change these details" : "Confirm registration to continue"}</Link>
          : <button type="button" disabled className="min-h-[2.625rem] w-full cursor-not-allowed rounded-md bg-surface-sunken text-sm font-bold text-fg-muted">Confirm registration to continue</button>}
      </div>
    </Card>
  );
}
