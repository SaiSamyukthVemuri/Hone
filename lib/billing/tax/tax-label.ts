const TAX_ACRONYM = /\b(hst|gst|pst|qst|rst|tvh|tps|tvq)\b/gi;

export function displayTaxLabel(label: string): string {
  return label.replace(TAX_ACRONYM, (code) => code.toUpperCase());
}
