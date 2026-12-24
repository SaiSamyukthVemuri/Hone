"use server";

import { revalidatePath } from "next/cache";

import { openBook, type Source } from "@/lib/commissions/book";
import { command, isUuid, ownerStudio, TRY_AGAIN, type Outcome } from "@/lib/commissions/commands";
import { isDay, type PeriodKind } from "@/lib/commissions/periods";
import { monthProblem, ruleProblems, type Agreement, type Rule } from "@/lib/commissions/rules";
import { loadSource } from "@/lib/commissions/server";
import { COMMISSION_SETTINGS_PATH, COMMISSIONS_PATH } from "@/lib/commissions/words";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

export type SettingsInput = { revision: number; enabled: boolean; tracksFrom: string; periodKind: PeriodKind; anchor: string; practitionerAccess: boolean };

function refresh() {
  revalidatePath(COMMISSION_SETTINGS_PATH, "layout");
  revalidatePath(COMMISSIONS_PATH, "layout");
}

export async function saveCommissionSettingsAction(input: SettingsInput): Promise<Outcome> {
  const studio = await ownerStudio(await getCurrentPractitionerWithStudio());
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isDay(input.tracksFrom)) return { ok: false, error: "Enter the day to start counting from." };
  if (!isDay(input.anchor)) return { ok: false, error: "Enter the first day of a pay period." };
  const r = await command((db) => db.rpc("save_commission_settings", {
    p_studio_id: studio.id, p_expected_revision: input.revision, p_enabled: input.enabled, p_tracks_from: input.tracksFrom, p_period_kind: input.periodKind, p_period_anchor: input.anchor, p_practitioner_access: input.practitionerAccess,
  }), "saved");
  if (r.ok) refresh();
  return r.ok ? { ok: true } : r;
}

export type AgreementInput = { who: string | null; version: number; from: string; to: string | null; rules: Rule[]; request: string; confirmed: boolean; first?: boolean };
export type Effect = { practitioner: string; visits: number; before: number; after: number; currency: "cad" | "usd" };
export type AgreementOutcome = { ok: true } | { ok: false; error: string } | { ok: false; effects: Effect[] };

function effectsOf(source: Source, next: Agreement): Effect[] {
  const sum = (s: Source) => {
    const out = new Map<string, Map<string, number>>();
    for (const e of openBook(s).entries) {
      if (e.statement || e.visit === null) continue;
      const k = `${e.practitioner}|${e.currency}`;
      const visits = out.get(k) ?? new Map<string, number>();
      visits.set(e.visit, (visits.get(e.visit) ?? 0) + e.amount);
      out.set(k, visits);
    }
    return out;
  };
  const was = sum(source), now = sum({ ...source, agreements: [...source.agreements, next] });
  const effects: Effect[] = [];
  for (const k of new Set([...was.keys(), ...now.keys()])) {
    const a = was.get(k) ?? new Map<string, number>(), b = now.get(k) ?? new Map<string, number>();
    const visits = [...new Set([...a.keys(), ...b.keys()])].filter((v) => (a.get(v) ?? 0) !== (b.get(v) ?? 0)).length;
    if (visits === 0) continue;
    const [practitioner, currency] = k.split("|") as [string, "cad" | "usd"];
    const add = (m: Map<string, number>) => [...m.values()].reduce((x, y) => x + y, 0);
    effects.push({ practitioner, visits, before: add(a), after: add(b), currency });
  }
  return effects;
}

export async function saveAgreementAction(input: AgreementInput): Promise<AgreementOutcome> {
  const studio = await ownerStudio(await getCurrentPractitionerWithStudio());
  if ("error" in studio) return { ok: false, error: studio.error };
  if ((input.who !== null && !isUuid(input.who)) || !isUuid(input.request)) return { ok: false, error: TRY_AGAIN };
  if (!isDay(input.from)) return { ok: false, error: "Enter the day these rates start." };
  if (input.to !== null && (!isDay(input.to) || input.to < input.from)) return { ok: false, error: "The end date must be on or after the start date." };
  if (!Array.isArray(input.rules)) return { ok: false, error: TRY_AGAIN };
  let effects: Effect[] = [];
  let version = input.version;
  try {
    const problem = ruleProblems(input.rules)[0] ?? monthProblem(input.rules, input.from, input.to);
    if (problem) return { ok: false, error: problem };
    let source = await loadSource(studio.id);
    if (!source && input.first === true) {
      const on = await command((db) => db.rpc("save_commission_settings", { p_studio_id: studio.id, p_expected_revision: 0, p_enabled: true, p_tracks_from: input.from, p_period_kind: "month", p_period_anchor: "2024-01-01", p_practitioner_access: false }), "saved");
      if (!on.ok) return on;
      refresh();
      source = await loadSource(studio.id);
      version = Math.max(0, ...(source?.agreements ?? []).filter((a) => a.practitioner_id === input.who).map((a) => a.version));
    }
    if (!source) return { ok: false, error: "Turn on commissions first." };
    effects = effectsOf(source, { id: "next", practitioner_id: input.who, version: version + 1, effective_from: input.from, effective_to: input.to, rules: input.rules });
  } catch {
    return { ok: false, error: TRY_AGAIN };
  }
  // Constraint: the owner is asked before an amount already earned changes.
  if (!input.confirmed && effects.some((e) => e.before !== 0)) return { ok: false, effects };
  const r = await command((db) => db.rpc("add_commission_agreement", {
    p_studio_id: studio.id, p_practitioner_id: input.who, p_expected_version: version, p_effective_from: input.from, p_effective_to: input.to, p_rules: input.rules, p_recalculates: effects.length > 0, p_request_id: input.request,
  }), "saved");
  if (r.ok) refresh();
  return r.ok ? { ok: true } : r;
}
