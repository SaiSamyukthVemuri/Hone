import { readCard } from "./card";
import { readInsurance } from "./insurance";
import { readMachine } from "./machine";
import { readReceipt } from "./receipt";
import type { SelectedMachine } from "./supported";
import type { Review, ScanKind } from "./types";

const readers = { card: readCard, insurance: readInsurance, machine: readMachine, receipt: readReceipt };

export function reviewText(kind: ScanKind, text: string, selected?: SelectedMachine): Review {
  if (!text.trim() || /[\u202a-\u202e\u2066-\u2069]/u.test(text)) {
    return { fields: [], warnings: ["Enter clear text for one document."] };
  }
  return readers[kind](text, selected);
}
