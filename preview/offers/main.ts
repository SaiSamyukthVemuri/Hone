import { currentOffers, firstYear, moneyCents, parseLibrary, retireOffer, saveOffer, type Library, type Revision } from "../../lib/admin/offer-library";
import { OFFERS, previewOffer, type OfferId, type Terms } from "../../lib/admin/offer-preview";

const offer = document.querySelector<HTMLSelectElement>("#offer")!;
const plan = document.querySelector<HTMLSelectElement>("#plan")!;
const start = document.querySelector<HTMLInputElement>("#start")!;
const table = document.querySelector("table")!;
const body = document.querySelector("tbody")!;
const summary = document.querySelector<HTMLElement>("#summary")!;
const note = document.querySelector("#note")!;
const usd = (n: number) => "$" + (n / 100).toFixed(2);

for (const [key, item] of Object.entries(OFFERS)) offer.add(new Option(item.label, key));
const el = (id: string) => document.getElementById(id)!;
const field = (id: string) => document.querySelector<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("#" + id)!;
const storageKey = "hone.offerPreview.v1";
let raw: string | null = null;
let history: Library = [];
let blocked = false;
let editing: Revision | undefined;
const save = document.querySelector<HTMLButtonElement>("#save")!;
try {
  raw = localStorage.getItem(storageKey);
  history = parseLibrary(raw);
} catch {
  blocked = true;
  el("saved").textContent = "Local storage is unavailable or invalid. Preview only.";
}

offer.add(new Option("Custom offer", "custom"));
function refreshList() {
  offer.querySelectorAll("[data-local]").forEach(item => item.remove());
  for (const item of currentOffers(history)) {
    const option = new Option(item.name + " · v" + item.revision, "local-" + item.id);
    option.dataset.local = "true";
    offer.add(option);
  }
}
refreshList();

function customTerms(): Terms {
  const kind = field("kind").value;
  const amount = field("amount").value;
  const length = field("length").value.trim();
  const n = /^\d+$/.test(length) ? Number(length) : NaN;
  if (kind === "free" || kind === "standard") return { kind };
  if (kind === "trial") return { kind, days: n, card: field("requireCard").value === "yes" };
  if (kind === "percent") return { kind, percent: /^\d+$/.test(amount.trim()) ? Number(amount) : NaN, months: n };
  if (kind === "founding") return { kind, cents: moneyCents(amount) };
  if (kind === "fixed" || kind === "intro") return { kind, cents: moneyCents(amount), months: n };
  throw new Error("Unknown pricing.");
}

function selectOffer() {
  editing = currentOffers(history).find(item => offer.value === "local-" + item.id);
  if (!blocked) el("saved").textContent = "";
  if (!editing && offer.value !== "custom") return;
  const terms = editing?.terms ?? OFFERS.half.terms;
  if (editing) plan.value = editing.plan;
  field("label").value = editing?.name ?? "";
  field("kind").value = terms.kind;
  field("amount").value = "percent" in terms ? String(terms.percent) : "cents" in terms ? (terms.cents / 100).toFixed(2) : "";
  field("length").value = "months" in terms ? String(terms.months) : "days" in terms ? String(terms.days) : "";
  field("requireCard").value = terms.kind === "trial" && !terms.card ? "no" : "yes";
}
offer.addEventListener("input", selectOffer);
field("kind").addEventListener("input", () => {
  field("amount").value = "";
  field("length").value = "";
  field("requireCard").value = "yes";
});

function persist(action: "save" | "copy" | "retire") {
  try {
    if (blocked || localStorage.getItem(storageKey) !== raw) {
      el("saved").textContent = "The local library changed. Reload before editing.";
      return;
    }
    const updated = action === "retire" && editing ? retireOffer(history, editing)
      : saveOffer(history, { name: field("label").value + (action === "copy" ? " copy" : ""),
        plan: plan.value === "solo" ? "solo" : "studio", terms: customTerms() }, action === "save" ? editing : undefined);
    const serialized = JSON.stringify(updated);
    localStorage.setItem(storageKey, serialized);
    raw = serialized;
    history = updated;
    refreshList();
    offer.value = action === "retire" ? "custom" : "local-" + updated[updated.length - 1]!.id;
    selectOffer();
    el("saved").textContent = action === "retire" ? "Retired from this browser." : "Saved locally.";
    render();
  } catch {
    el("saved").textContent = "Could not save. Check the label, terms and local storage.";
  }
}
save.onclick = () => persist("save");
el("copy").onclick = () => persist("copy");
el("retire").onclick = () => persist("retire");

function render() {
  const id = offer.value as OfferId;
  const custom = offer.value === "custom" || !!editing;
  const item = custom ? OFFERS.half : OFFERS[id];
  const kind = field("kind").value;
  el("custom").hidden = !custom;
  el("amountBox").hidden = ["trial", "standard", "free"].includes(kind);
  el("unit").textContent = kind === "percent" ? "Percent off (1–99)" : kind === "fixed" ? "Monthly savings (USD)" : kind === "intro" ? "One-time price (USD)" : "Monthly price (USD)";
  el("lengthBox").hidden = ["founding", "standard", "free"].includes(kind);
  el("duration").textContent = kind === "trial" ? "Days (1–365)" : "Months (1–24)";
  el("cardBox").hidden = kind !== "trial";
  el("copy").hidden = el("retire").hidden = !editing;
  save.disabled = true;
  field("copy").disabled = true;
  el("comparison").hidden = true;
  plan.disabled = "plan" in item;
  if ("plan" in item) plan.value = item.plan;
  body.replaceChildren();
  table.hidden = true;
  summary.hidden = true;
  try {
    const result = previewOffer(plan.value === "solo" ? "solo" : "studio", start.value, custom ? customTerms() : id);
    save.disabled = field("copy").disabled = blocked || !field("label").value.trim();
    const year = firstYear(result);
    el("comparison").textContent = "First year scheduled · " + usd(year.scheduled) + " before tax. Difference from twelve standard payments · " + usd(year.difference) + ".";
    el("comparison").hidden = false;
    document.querySelector("#now")!.textContent = usd(result.dueNow);
    document.querySelector("#monthly")!.textContent = usd(result.recurringAtStart);
    document.querySelector("#card")!.textContent = result.cardRequired ? "Yes" : "No";
    summary.hidden = false;
    if (result.trialEnds) {
      note.textContent = result.cardRequired ? "First monthly payment on " + result.trialEnds + "."
        : "Trial ends on " + result.trialEnds + ". No automatic charge. A new agreement and card are needed to start billing.";
    } else if (result.charges.length === 0) note.textContent = "No scheduled payments or automatic conversion.";
    else if (result.charges[0]?.phase === "intro") note.textContent = "One introductory payment. Monthly billing starts on " + result.charges[1]!.day + ".";
    else if (result.charges.some(row => row.cents !== result.dueNow)) {
      const reset = result.charges.find(row => row.cents === result.standard)!;
      note.textContent = "Standard monthly pricing of " + usd(reset.cents) + " starts on " + reset.day + ".";
    }
    else note.textContent = "The monthly price stays at " + usd(result.dueNow) + ".";
    for (const payment of result.charges) {
      const row = body.insertRow();
      row.insertCell().textContent = payment.day;
      row.insertCell().textContent = payment.phase === "intro" ? "One-time" : "Monthly";
      row.insertCell().textContent = usd(payment.cents);
    }
    table.hidden = result.charges.length === 0;
  } catch {
    note.textContent = start.validity.valid ? "Check the duration and price. Use whole percentages or USD with up to two decimals within the plan price." : "Choose a valid start date.";
  }
}
document.querySelector("form")!.addEventListener("input", render);
document.querySelector("form")!.addEventListener("submit", event => event.preventDefault());
render();
