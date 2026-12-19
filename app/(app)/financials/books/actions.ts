"use server";

import { revalidatePath } from "next/cache";

import type { SaveExpenseResult, SaveRecurringInput, UploadReceiptResult } from "@/components/practice-finance/api";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { localDateString } from "@/lib/booking/tz";
import { validateExpense, type ExpenseFormInput, type PracticeExpense } from "@/lib/practice-finance/expense";
import { checkReceiptUpload, disabledReceiptReader, receiptStorageKey, sha256Hex } from "@/lib/practice-finance/receipt-capture";
import { recurringFrequencyValid, type RecurringExpense } from "@/lib/practice-finance/recurring";
import { insertExpense, materializeRecurring, readExpenses, updateExpense, voidExpense } from "@/lib/practice-finance/repository";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REFUSED = { ok: false as const, message: "Only the studio owner can change the books." };

async function studioBooks(who: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>) {
  const j = await getStudioPaymentJurisdiction(who.studio.id);
  if (!j.ok) return null;
  return { ...who, currency: j.jurisdiction.currency.toUpperCase(), today: localDateString(new Date(), who.studio.timezone) };
}

export async function saveExpenseAction(input: { id?: string; clientRequestId: string; form: ExpenseFormInput }): Promise<SaveExpenseResult> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  if (!UUID.test(input.clientRequestId) || (input.id !== undefined && !UUID.test(input.id))) return { ok: false, message: "That request wasn't valid. Refresh and try again." };
  const v = validateExpense(input.form, who.currency, who.today);
  if (!v.ok) return { ok: false, errors: v.errors };
  const supabase = await createClient();
  const saved = input.id ? await updateExpense(supabase, who, input.id, v.draft) : await insertExpense(supabase, who, v.draft, input.clientRequestId);
  if (!saved) return { ok: false, message: "The expense couldn't be saved. Try again." };
  revalidatePath("/financials/books");
  return { ok: true, expense: saved };
}

export async function voidExpenseAction(id: string): Promise<{ ok: boolean }> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return { ok: false };
  const who = await studioBooks(signedIn);
  if (!who || !UUID.test(id)) return { ok: false };
  const ok = await voidExpense(await createClient(), who, id);
  if (ok) revalidatePath("/financials/books");
  return { ok };
}

export async function importExpensesAction(forms: ExpenseFormInput[]): Promise<{ ok: true; created: PracticeExpense[] } | { ok: false; message: string }> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  if (!Array.isArray(forms) || forms.length === 0 || forms.length > 2000) return { ok: false, message: "Import between 1 and 2,000 rows at a time." };
  const drafts = [];
  for (const [i, f] of forms.entries()) {
    const v = validateExpense({ ...f, receiptId: null, receiptSha256: null }, who.currency, who.today);
    if (!v.ok) return { ok: false, message: `Row ${i + 2}: ${Object.values(v.errors)[0]}` };
    drafts.push(v.draft);
  }
  const supabase = await createClient();
  const created: PracticeExpense[] = [];
  for (const d of drafts) {
    const e = await insertExpense(supabase, who, d, crypto.randomUUID());
    if (!e) return { ok: false, message: `Imported ${created.length} before an error. The rest weren't saved.` };
    created.push(e);
  }
  revalidatePath("/financials/books");
  return { ok: true, created };
}

export async function saveRecurringAction(input: SaveRecurringInput): Promise<{ ok: true; recurring: RecurringExpense; created: PracticeExpense[] } | { ok: false; message: string }> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  if (!recurringFrequencyValid(input.frequency)) return { ok: false, message: "Choose how often it repeats." };
  const v = validateExpense(input.form, who.currency, who.today);
  if (!v.ok) return { ok: false, message: Object.values(v.errors)[0] ?? "Check the expense." };
  const d = v.draft;
  const supabase = await createClient();
  const { data, error } = await supabase.from("practice_recurring_expenses").insert({
    studio_id: who.studio.id, frequency: input.frequency, next_date: input.firstDate, anchor_day: Number(input.firstDate.slice(8, 10)),
    end_date: input.endDate, vendor: d.vendor, category_key: d.categoryKey, total_cents: d.totalCents, tax_cents: d.taxCents,
    tax_recoverable: d.taxRecoverable, business_use_percent: d.businessUsePercent, currency: d.currency, payment_method: d.paymentMethod,
    notes: d.notes, created_by: who.practitioner.id,
  }).select("id").single();
  if (error || !data) return { ok: false, message: "The repeating expense couldn't be saved. Try again." };
  await materializeRecurring(supabase, who, who.today);
  const all = (await readExpenses(supabase, who.studio.id, input.firstDate, who.today)) ?? [];
  revalidatePath("/financials/books");
  return {
    ok: true,
    recurring: { id: data.id as string, studioId: who.studio.id, frequency: input.frequency, nextDate: null, anchorDay: null, endDate: input.endDate, occurrences: 0, paused: false, template: d },
    created: all.filter((e) => e.recurringTemplateId === data.id),
  };
}

export async function uploadReceiptAction(fd: FormData): Promise<Exclude<UploadReceiptResult, { previewUrl: unknown }> | (Omit<Extract<UploadReceiptResult, { ok: true }>, "previewUrl">)> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  const file = fd.get("file");
  if (!(file instanceof File)) return { ok: false, message: "Choose a photo or PDF." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const check = checkReceiptUpload(bytes, file.name);
  if (!check.ok) return { ok: false, message: check.reason === "too_large" ? "That file is over 10 MB." : "Use a photo (JPEG, PNG, HEIC) or a PDF." };
  const id = crypto.randomUUID();
  const sha256 = await sha256Hex(bytes);
  const supabase = await createClient();
  const path = receiptStorageKey(who.studio.id, id, check.extension);
  const up = await supabase.storage.from("practice-receipts").upload(path, bytes, { contentType: check.mediaType, upsert: false });
  if (up.error) return { ok: false, message: "The receipt couldn't be saved. Try again." };
  const { error } = await supabase.from("practice_expense_receipts").insert({ id, studio_id: who.studio.id, storage_path: path, media_type: check.mediaType, byte_size: bytes.byteLength, sha256, original_name: check.fileName, uploaded_by: who.practitioner.id });
  if (error) return { ok: false, message: "The receipt couldn't be saved. Try again." };
  // Security: only the disabled reader is wired; no receipt bytes leave Hone.
  const read = await disabledReceiptReader.read({ bytes, mediaType: check.mediaType });
  return { ok: true, receiptId: id, sha256, read };
}
