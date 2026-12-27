import { previewOffer, type Terms } from "./offer-preview";
import type { PlanKey } from "@/lib/subscriptions/plans";

export type Draft = Readonly<{ name: string; plan: PlanKey; terms: Readonly<Terms> }>;
export type Revision = Draft & Readonly<{ id: number; revision: number; retired: boolean }>;
export type Library = readonly Revision[];

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid local offer revision.");
}

export function moneyCents(text: string) {
  const match = /^(\d{1,4})(?:\.(\d{1,2}))?$/.exec(text.trim());
  check(match);
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

export function currentOffers(history: Library) {
  return [...new Map(history.map(row => [row.id, row])).values()].filter(row => !row.retired);
}

function append(history: Library, draft: Draft, id: number, revision: number, retired: boolean): Library {
  check(history.length < 250);
  const name = draft.name.trim();
  check(name.length > 0 && name.length <= 60 && !/[\u0000-\u001f]/.test(name));
  const terms = Object.freeze({ ...draft.terms });
  previewOffer(draft.plan, "2028-01-01", terms);
  const row = Object.freeze({ name, plan: draft.plan, terms, id, revision, retired });
  return Object.freeze([...history, row]);
}

export function saveOffer(history: Library, draft: Draft, previous?: Revision) {
  if (previous) check(currentOffers(history).includes(previous));
  return append(history, draft, previous?.id ?? history.length + 1, (previous?.revision ?? 0) + 1, false);
}

export function retireOffer(history: Library, current: Revision) {
  check(currentOffers(history).includes(current));
  return append(history, current, current.id, current.revision + 1, true);
}

export function parseLibrary(raw: string | null): Library {
  if (raw === null) return [];
  check(raw.length <= 128000);
  const data = JSON.parse(raw);
  check(Array.isArray(data) && data.length <= 250);
  let result: Library = [];
  for (const row of data) {
    check(row && typeof row === "object" && typeof row.retired === "boolean");
    const current = currentOffers(result).find(item => item.id === row.id);
    check(row.revision === (current?.revision ?? 0) + 1);
    if (row.retired) {
      check(current && current.name === row.name && current.plan === row.plan &&
        JSON.stringify(current.terms) === JSON.stringify(row.terms));
      result = retireOffer(result, current);
    } else {
      check(current || row.id === result.length + 1);
      result = saveOffer(result, row, current);
    }
  }
  return result;
}

export function firstYear(result: ReturnType<typeof previewOffer>) {
  const end = result.start.slice(5) === "02-29" ? String(Number(result.start.slice(0, 4)) + 1) + "-02-28"
    : String(Number(result.start.slice(0, 4)) + 1) + result.start.slice(4);
  const scheduled = result.charges.filter(row => row.day < end).reduce((sum, row) => sum + row.cents, 0);
  return { scheduled, difference: 12 * result.standard - scheduled };
}
