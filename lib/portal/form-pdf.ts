import { createHash } from "node:crypto";
import { readIntakeConsentResponses } from "@/lib/intake/consent-forms";
import { readElectrolysisAcknowledgement } from "@/lib/intake/acknowledgements";
import { PDFDocument, type PDFFont } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { assertReceiptTextSupported, loadReceiptFontBytes } from "@/lib/billing/receipt-fonts";
import { wrapReceiptText } from "@/lib/billing/receipt-pdf";
import { questionnaireForRow } from "@/lib/intake/questionnaire";
import { visibleQuestionsForStep } from "@/lib/intake/questions";
import type { ClientIntakeForm } from "@/lib/types/database";

export type Line = { text: string; bold?: boolean };

export function intakeLines(row: Pick<ClientIntakeForm, "responses" | "questionnaire_snapshot" | "submitted_at">): Line[] {
  const catalogue = questionnaireForRow(row.questionnaire_snapshot);
  if (catalogue.kind === "invalid" || !row.submitted_at) throw new Error("Unavailable questionnaire");
  const lines: Line[] = [{ text: "Health intake", bold: true }, { text: new Date(row.submitted_at).toUTCString() }];
  for (const step of catalogue.steps) {
    for (const q of visibleQuestionsForStep(step.id, row.responses, catalogue.steps)) {
      const raw = row.responses[q.key];
      const answers = (Array.isArray(raw) ? raw : [raw]).map(value => {
        if (typeof value === "boolean") return value ? "Yes" : "No";
        if (typeof value !== "string") return "";
        if (value === catalogue.noneValue) return "None";
        return q.options?.find(option => option.value === value)?.label ?? value;
      }).filter(Boolean);
      if (!answers.length) continue;
      lines.push({ text: q.label, bold: true }, { text: answers.join(", ") });
      const notes = row.responses[q.key + "_notes"];
      if (q.followUpNotesPrompt && raw === "yes" && typeof notes === "string" && notes.trim()) lines.push({ text: notes });
    }
  }
  const ack = readElectrolysisAcknowledgement(row.responses,"submitted");
  if ("wording" in ack) lines.push({ text: ack.wording }, { text: ack.state === "acknowledged" ? "Acknowledged" : "Not acknowledged" });
  const consent = readIntakeConsentResponses(row.responses, "submitted");
  if (ack.state === "unreadable" || consent.state === "unreadable") throw new Error("Incomplete record");
  if (consent.state === "recorded") {
    for (const form of consent.forms) {
      lines.push({ text: form.titleSnapshot + " · v" + form.templateVersion, bold: true },
        { text: form.bodySnapshot }, { text: "Intake response · " + form.response });
    }
  }
  return lines;
}

const FORM_WIDTH = 500;
const SANS_SHA256 = "ae7b7855e115a5966d8b1b3f80f254ccc117ec86f9965e202ee2940453837280";

function formWidths(font: PDFFont, bytes: Uint8Array) {
  // Constraint: This 2048-unit face has exact size-1000 advances and no ASCII substitutions across spaces.
  if (createHash("sha256").update(bytes).digest("hex") !== SANS_SHA256) return font;
  const widths = new Map<string, number>();
  return {
    widthOfTextAtSize(text: string, size: number) {
      let total = 0;
      for (const run of text.match(/ +|[^ ]+/g) ?? []) {
        let width = widths.get(run);
        if (width === undefined) {
          if (run.length > 64 || widths.size >= 2048) return font.widthOfTextAtSize(text, size);
          width = font.widthOfTextAtSize(run, 1000);
          widths.set(run, width);
        }
        total += width;
      }
      const points = total * (size / 1000);
      return points >= FORM_WIDTH - size ? font.widthOfTextAtSize(text, size) : points;
    },
  };
}

export async function formPdf(lines: Line[]) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const bytes = loadReceiptFontBytes("sans");
  const regular = await pdf.embedFont(bytes, { subset: true });
  const widths = formWidths(regular, bytes);
  const bold = await pdf.embedFont(loadReceiptFontBytes("sansBold"), { subset: true });
  let page = pdf.addPage([612,792]);
  let y = 736;
  for (const item of lines) {
    const font = item.bold ? bold : regular;
    for (const text of item.text.replaceAll("\t", "    ").split(/\r\n?|\n/)) {
      assertReceiptTextSupported([{ text, role: item.bold ? "sansBold" : "sans" }]);
      const metrics = !item.bold && /^[ -~]+$/.test(text) ? widths : font;
      for (const line of wrapReceiptText(text, metrics, 11, FORM_WIDTH)) {
        if (y < 56) {
          page = pdf.addPage([612,792]);
          y = 736;
        }
        page.drawText(line, { x: 56, y, font, size: 11 });
        y -= 17;
      }
    }
    y -= 6;
  }
  return pdf.save();
}
