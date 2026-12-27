import { OFFERS, previewOffer, type OfferId } from "../../lib/admin/offer-preview";

const offer = document.querySelector<HTMLSelectElement>("#offer")!;
const plan = document.querySelector<HTMLSelectElement>("#plan")!;
const start = document.querySelector<HTMLInputElement>("#start")!;
const table = document.querySelector("table")!;
const body = document.querySelector("tbody")!;
const summary = document.querySelector<HTMLElement>("#summary")!;
const note = document.querySelector("#note")!;
const usd = (n: number) => "$" + (n / 100).toFixed(2);

for (const [key, item] of Object.entries(OFFERS)) offer.add(new Option(item.label, key));
function render() {
  const id = offer.value as OfferId;
  const item = OFFERS[id];
  plan.disabled = "plan" in item;
  if ("plan" in item) plan.value = item.plan;
  body.replaceChildren();
  table.hidden = true;
  summary.hidden = true;
  try {
    const result = previewOffer(plan.value === "solo" ? "solo" : "studio", start.value, id);
    document.querySelector("#now")!.textContent = usd(result.dueNow);
    document.querySelector("#monthly")!.textContent = usd(result.recurringAtStart);
    document.querySelector("#card")!.textContent = result.cardRequired ? "Yes" : "No";
    summary.hidden = false;
    if (result.trialEnds) {
      note.textContent = result.cardRequired ? "First monthly payment on " + result.trialEnds + "."
        : "Trial ends on " + result.trialEnds + ". No automatic charge. A new agreement and card are needed to start billing.";
    } else if (result.charges.length === 0) note.textContent = "No scheduled payments or automatic conversion.";
    else if (result.charges[0]?.phase === "intro") note.textContent = "One introductory payment. Monthly billing starts on " + result.charges[1]!.day + ".";
    else if (id === "half") note.textContent = "Six reduced payments. Standard pricing starts on " + result.charges[6]!.day + ".";
    else note.textContent = "The monthly price stays at " + usd(result.dueNow) + ".";
    for (const payment of result.charges) {
      const row = body.insertRow();
      row.insertCell().textContent = payment.day;
      row.insertCell().textContent = payment.phase === "intro" ? "One-time" : "Monthly";
      row.insertCell().textContent = usd(payment.cents);
    }
    table.hidden = result.charges.length === 0;
  } catch {
    note.textContent = "Choose a valid start date.";
  }
}
document.querySelector("form")!.addEventListener("input", render);
document.querySelector("form")!.addEventListener("submit", event => event.preventDefault());
render();
