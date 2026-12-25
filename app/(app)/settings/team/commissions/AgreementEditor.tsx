"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { SwitchRow } from "@/components/ui/switch";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { moneyText, parseMoney, parsePercent, percentText } from "@/lib/commissions/input";
import { formatLocalDateLabel } from "@/lib/booking/tz";
import type { Currency } from "@/lib/commissions/money";
import { COMMISSION_MODALITIES, commissionOn, monthProblem, ruleProblems, type AppliesTo, type CommissionModality, type Pay, type Rule } from "@/lib/commissions/rules";
import { COMMISSION_SETTINGS_PATH, COMMISSIONS_PATH, describeFor, describePay, MODALITY_LABEL, money } from "@/lib/commissions/words";
import { saveAgreementAction, type Effect } from "./actions";

type PayDraft = { type: Pay["type"]; percent: string; tiers: { from: string; percent: string }[]; amount: string; earned: "completed" | "paid" };
type RuleDraft = { id: string; target: "all" | "services" | "modalities"; services: string[]; modalities: CommissionModality[]; pay: PayDraft };
type Service = { id: string; name: string; active: boolean };

const EMPTY: PayDraft = { type: "percent", percent: "", tiers: [{ from: "0", percent: "" }, { from: "", percent: "" }], amount: "", earned: "completed" };

function toDraft(r: Rule): RuleDraft {
  const p = r.pay;
  return {
    id: r.id, target: "all" in r.for ? "all" : "services" in r.for ? "services" : "modalities", services: "services" in r.for ? r.for.services : [], modalities: "modalities" in r.for ? r.for.modalities : [],
    pay: { ...EMPTY, type: p.type, ...(p.type === "percent" ? { percent: percentText(p.bps) } : p.type === "fixed" ? { amount: moneyText(p.cents), earned: p.earned } : p.type === "tiers" ? { tiers: p.tiers.map((t) => ({ from: moneyText(t.from_cents), percent: percentText(t.bps) })) } : {}) },
  };
}

function toPay(p: PayDraft): Pay | string {
  if (p.type === "none" || p.type === "studio") return { type: p.type };
  if (p.type === "percent") { const bps = parsePercent(p.percent); return bps === null ? "Enter a rate between 0% and 100%." : { type: "percent", bps }; }
  if (p.type === "fixed") { const cents = parseMoney(p.amount); return cents === null ? "Enter the set amount, like 25.00." : { type: "fixed", cents, earned: p.earned }; }
  const tiers = p.tiers.map((t) => ({ from_cents: parseMoney(t.from), bps: parsePercent(t.percent) }));
  if (tiers.some((t) => t.from_cents === null || t.bps === null)) return "Enter a rate and a starting amount for each step.";
  return { type: "tiers", tiers: tiers as { from_cents: number; bps: number }[] };
}

function toRules(drafts: readonly RuleDraft[]): { rules: Rule[]; problem: string | null } {
  const rules: Rule[] = [];
  for (const d of drafts) {
    const pay = toPay(d.pay);
    if (typeof pay === "string") return { rules: [], problem: pay };
    const target: AppliesTo = d.target === "all" ? { all: true } : d.target === "services" ? { services: d.services } : { modalities: d.modalities };
    rules.push({ id: d.id, for: target, pay });
  }
  return { rules, problem: ruleProblems(rules)[0] ?? null };
}

type Simple = { percent: string; services: string[] | null };
function toSimple(drafts: readonly RuleDraft[]): Simple | null {
  const rest = drafts.find((d) => d.target === "all");
  const special = drafts.filter((d) => d.target !== "all");
  if (!rest || special.length > 1) return null;
  if (special.length === 1) return special[0].target === "services" && special[0].pay.type === "percent" && rest.pay.type === "none" ? { percent: special[0].pay.percent, services: special[0].services } : null;
  return rest.pay.type === "percent" ? { percent: rest.pay.percent, services: null } : rest.pay.type === "none" || rest.pay.type === "studio" ? { percent: "", services: null } : null;
}
function fromSimple(x: Simple): RuleDraft[] {
  const pay = { ...EMPTY, percent: x.percent };
  const all = { id: "all", target: "all" as const, services: [], modalities: [] };
  return x.services ? [{ id: "chosen", target: "services", services: x.services, modalities: [], pay }, { ...all, pay: { ...EMPTY, type: "none" } }] : [{ ...all, pay }];
}

function PayFields({ value, onChange, name, canUseStudio = false }: { value: PayDraft; onChange: (p: PayDraft) => void; name: string; canUseStudio?: boolean }) {
  const set = (x: Partial<PayDraft>) => onChange({ ...value, ...x });
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <FieldLabel label="How it's paid">
          <select aria-label={`How ${name} is paid`} value={value.type} onChange={(e) => set({ type: e.target.value as Pay["type"] })} className={fieldControlClass()}>
            <option value="percent">Percentage</option>
            <option value="tiers">Percentage with steps</option>
            <option value="fixed">Set amount for each visit</option>
            <option value="none">No commission</option>
            {canUseStudio && <option value="studio">The rate for everyone</option>}
          </select>
        </FieldLabel>
        {value.type === "percent" && (
          <FieldLabel label="Rate (%)" required>
            <input aria-label={`Rate for ${name}, in percent`} inputMode="decimal" autoComplete="off" value={value.percent} onChange={(e) => set({ percent: e.target.value })} className={fieldControlClass()} />
          </FieldLabel>
        )}
        {value.type === "fixed" && (
          <>
            <FieldLabel label="Amount" required hint="The same however long the visit is.">
              <input aria-label={`Set amount for ${name}`} inputMode="decimal" autoComplete="off" value={value.amount} onChange={(e) => set({ amount: e.target.value })} className={fieldControlClass()} />
            </FieldLabel>
            <FieldLabel label="Earned when">
              <select aria-label={`When ${name} is earned`} value={value.earned} onChange={(e) => set({ earned: e.target.value as "completed" | "paid" })} className={fieldControlClass()}>
                <option value="completed">The visit is finished, even if it was free</option>
                <option value="paid">The client has paid</option>
              </select>
            </FieldLabel>
          </>
        )}
      </div>
      {value.type === "tiers" && (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-fg-muted">Steps count what each calendar month brings in. Each rate applies only to the part above its starting amount.</p>
          {value.tiers.map((t, i) => (
            <div key={i} className="flex flex-wrap items-end gap-3">
              <FieldLabel label={i === 0 ? "From" : "Above"}>
                <input aria-label={`Step ${i + 1} starts at`} inputMode="decimal" autoComplete="off" disabled={i === 0} value={i === 0 ? "0" : t.from} onChange={(e) => set({ tiers: value.tiers.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)) })} className={fieldControlClass({ fullWidth: false, className: "w-32" })} />
              </FieldLabel>
              <FieldLabel label="Rate (%)">
                <input aria-label={`Step ${i + 1} rate, in percent`} inputMode="decimal" autoComplete="off" value={t.percent} onChange={(e) => set({ tiers: value.tiers.map((x, j) => (j === i ? { ...x, percent: e.target.value } : x)) })} className={fieldControlClass({ fullWidth: false, className: "w-24" })} />
              </FieldLabel>
              {i > 1 && <Button variant="quiet" size="sm" onClick={() => set({ tiers: value.tiers.filter((_, j) => j !== i) })}>Remove step</Button>}
            </div>
          ))}
          {value.tiers.length < 10 && <div><Button size="sm" onClick={() => set({ tiers: [...value.tiers, { from: "", percent: "" }] })}>Add step</Button></div>}
        </div>
      )}
    </div>
  );
}

export type AgreementEditorProps = {
  who: string | null; personName: string; people: { value: string; name: string }[]; first: boolean; version: number; initialRules: Rule[] | null; defaultFrom: string; minFrom: string | null; countsFrom: string | null;
  services: Service[]; currency: Currency; names: Record<string, string>;
};

export function AgreementEditor({ who, personName, people, first, version, initialRules, defaultFrom, minFrom, countsFrom, services, currency, names }: AgreementEditorProps) {
  const router = useRouter();
  const moreId = useId();
  const [drafts, setDrafts] = useState<RuleDraft[]>(() => initialRules?.map(toDraft) ?? fromSimple({ percent: "", services: null }));
  const [more, setMore] = useState(() => toSimple(drafts) === null);
  const [from, setFrom] = useState(defaultFrom);
  const [to, setTo] = useState("");
  const [example, setExample] = useState("150");
  const [request] = useState(() => crypto.randomUUID());
  const [error, setError] = useState<string | null>(null);
  const [effects, setEffects] = useState<Effect[] | null>(null);
  const [pending, start] = useTransition();

  const put = (next: RuleDraft[]) => { setError(null); setDrafts(next); };
  const change = (id: string, x: Partial<RuleDraft>) => put(drafts.map((d) => (d.id === id ? { ...d, ...x } : d)));
  const simple = toSimple(drafts);
  const special = drafts.filter((d) => d.target !== "all");
  const rest = drafts.find((d) => d.target === "all")!;
  const { rules, problem } = toRules(more ? drafts : fromSimple(simple!));
  const exampleCents = parseMoney(example);
  const serviceNames = new Map(services.map((s) => [s.id, s.name]));
  const offered = services.filter((s) => s.active || simple?.services?.includes(s.id));

  function save(confirmed: boolean) {
    const wrong = !more && simple?.services?.length === 0 ? "Choose at least one service." : problem ?? monthProblem(rules, from, to || null);
    if (wrong) { setError(wrong); return; }
    setError(null);
    start(async () => {
      const r = await saveAgreementAction({ who, version, from, to: to || null, rules, request, confirmed, first });
      if (r.ok) router.push(COMMISSIONS_PATH);
      else if ("effects" in r) setEffects(r.effects);
      else { setEffects(null); setError(r.error); }
    });
  }

  return (
    <form data-testid="agreement-editor" className="flex max-w-2xl flex-col gap-6" onSubmit={(e) => { e.preventDefault(); save(false); }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <FieldLabel label="Practitioner">
          <select value={who ?? "studio"} onChange={(e) => router.push(`${COMMISSION_SETTINGS_PATH}/${e.target.value}`)} className={fieldControlClass()}>
            {people.map((p) => <option key={p.value} value={p.value}>{p.name}</option>)}
          </select>
        </FieldLabel>
        {!more && (
          <FieldLabel label="Commission (%)" required>
            <input inputMode="decimal" autoComplete="off" value={simple!.percent} onChange={(e) => put(fromSimple({ ...simple!, percent: e.target.value }))} className={fieldControlClass()} />
          </FieldLabel>
        )}
      </div>

      {!more && (
        <div>
          <SwitchRow label="All services" checked={simple!.services === null} onChange={(e) => put(fromSimple({ ...simple!, services: e.target.checked ? null : [] }))} />
          {simple!.services !== null && (
            <div className="grid gap-x-4 sm:grid-cols-2" role="group" aria-label="Services with commission">
              {offered.map((s) => (
                <label key={s.id} className="flex min-h-[44px] items-center gap-2 text-sm text-fg">
                  <input type="checkbox" checked={simple!.services!.includes(s.id)} onChange={(e) => put(fromSimple({ ...simple!, services: e.target.checked ? [...simple!.services!, s.id] : simple!.services!.filter((x) => x !== s.id) }))} />
                  {s.name}
                </label>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <FieldLabel label="Starts" required hint={minFrom ? `The earliest day is ${formatLocalDateLabel(minFrom)}, after the last statement.` : countsFrom && from < countsFrom ? `Visits before ${formatLocalDateLabel(countsFrom)} aren't counted.` : undefined}>
          <input type="date" required min={minFrom ?? undefined} value={from} onChange={(e) => { setError(null); setFrom(e.target.value); }} className={fieldControlClass()} />
        </FieldLabel>
      </div>

      {(!more || (simple !== null && !to)) && (
        <div><Button variant="quiet" aria-expanded={more} aria-controls={more ? moreId : undefined} onClick={() => { setError(null); if (more) setDrafts(fromSimple(simple!)); setMore(!more); }}>{more ? "Fewer conditions" : "More conditions"}</Button></div>
      )}

      {more && (
      <div id={moreId} className="flex flex-col gap-6">
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 text-base font-medium text-fg">{special.length ? "Rate for everything else" : "Rate"}</legend>
        <PayFields name="everything else" canUseStudio={who !== null && special.length === 0} value={rest.pay} onChange={(pay) => change(rest.id, { pay })} />
      </fieldset>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 text-base font-medium text-fg">Special rates</legend>
        <p className="text-sm text-fg-muted">A rate for a service is used before a rate for a treatment type. Both are used before the rate for everything else.</p>
        {special.map((d, n) => (
          <div key={d.id} className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <FieldLabel label="Applies to">
                <select aria-label={`Special rate ${n + 1} applies to`} value={d.target} onChange={(e) => change(d.id, { target: e.target.value as RuleDraft["target"] })} className={fieldControlClass({ fullWidth: false })}>
                  <option value="services">Chosen services</option>
                  <option value="modalities">Chosen treatment types</option>
                </select>
              </FieldLabel>
              <Button variant="quiet" size="sm" onClick={() => put(drafts.filter((x) => x.id !== d.id))}>Remove rate</Button>
            </div>
            <div className="grid gap-x-4 sm:grid-cols-2" role="group" aria-label={`Special rate ${n + 1} covers`}>
              {d.target === "services"
                ? services.filter((s) => s.active || d.services.includes(s.id)).map((s) => (
                  <label key={s.id} className="flex min-h-[44px] items-center gap-2 text-sm text-fg">
                    <input type="checkbox" checked={d.services.includes(s.id)} onChange={(e) => change(d.id, { services: e.target.checked ? [...d.services, s.id] : d.services.filter((x) => x !== s.id) })} />
                    {s.name}
                  </label>))
                : COMMISSION_MODALITIES.map((m) => (
                  <label key={m} className="flex min-h-[44px] items-center gap-2 text-sm text-fg">
                    <input type="checkbox" checked={d.modalities.includes(m)} onChange={(e) => change(d.id, { modalities: e.target.checked ? [...d.modalities, m] : d.modalities.filter((x) => x !== m) })} />
                    {MODALITY_LABEL[m]}
                  </label>))}
            </div>
            <PayFields name={`special rate ${n + 1}`} value={d.pay} onChange={(pay) => change(d.id, { pay })} />
          </div>
        ))}
        <div><Button size="sm" onClick={() => put([{ id: crypto.randomUUID().slice(0, 8), target: "services", services: [], modalities: [], pay: EMPTY }, ...drafts])}>Add special rate</Button></div>
      </fieldset>

        <FieldLabel label="Ends" hint="After a temporary rate ends, the rate before it returns." className="max-w-xs">
          <input type="date" min={from} value={to} onChange={(e) => { setError(null); setTo(e.target.value); }} className={fieldControlClass()} />
        </FieldLabel>

      <section aria-labelledby="preview-heading" className="flex flex-col gap-3 rounded-lg border border-line bg-surface-sunken p-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h3 id="preview-heading" className="text-base font-medium text-fg">Preview</h3>
          <FieldLabel label="Client pays, before tax">
            <input inputMode="decimal" autoComplete="off" value={example} onChange={(e) => setExample(e.target.value)} className={fieldControlClass({ fullWidth: false, className: "w-32" })} />
          </FieldLabel>
        </div>
        {rest.pay.type === "studio" ? <p className="text-sm text-fg-muted">This person goes back to the rate for everyone without their own.</p> : problem || exampleCents === null ? <p className="text-sm text-fg-muted">{problem ?? "Enter an amount to see an example."}</p> : (
          <ul className="divide-y divide-line text-sm" data-testid="agreement-preview">
            {rules.map((r) => (
              <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
                <span className="min-w-0 text-fg">{rules.length > 1 ? `${describeFor(r.for, serviceNames)}: ` : ""}<span className="text-fg-muted">{describePay(r.pay, currency)}</span></span>
                <span className="font-medium tabular-nums text-fg">{money(r.pay.type === "fixed" && r.pay.earned === "completed" ? r.pay.cents : commissionOn(r.pay, exampleCents), currency)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" pending={pending} busyLabel="Saving…">Save</Button>
        {error && <p role="alert" className="text-sm text-danger-fg">{error}</p>}
      </div>

      <ConfirmDialog
        open={effects !== null}
        title="Change visits already counted?"
        description={`These rates for ${personName} also change visits that aren't in a statement yet. Final statements stay as they are.`}
        confirmLabel="Save"
        busyLabel="Saving…"
        pending={pending}
        error={error}
        onCancel={() => setEffects(null)}
        onConfirm={() => save(true)}
      >
        <ul className="flex flex-col gap-1 text-sm text-fg">
          {effects?.map((e) => (
            <li key={`${e.practitioner}${e.currency}`}>
              {names[e.practitioner] ?? "Former practitioner"}: {e.visits} {e.visits === 1 ? "visit" : "visits"}, from {money(e.before, e.currency)} to {money(e.after, e.currency)}
            </li>
          ))}
        </ul>
      </ConfirmDialog>
    </form>
  );
}
