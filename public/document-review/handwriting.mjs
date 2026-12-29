function usable(text) {
  return text.length <= 160 && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ./,'’()-]*$/u.test(text)
    && !/(?:\b\p{L}\s+){3}/u.test(text);
}

function comparable(value) {
  return value.normalize("NFC").toLowerCase().replace(/\.$/, "").replace(/\s+/g, " ");
}

export async function checkedLine(readings, recognize) {
  const candidates = readings.filter(r => usable(r.text)).sort((a, b) => b.score - a.score);
  if (candidates.length === 0) return "";
  const best = candidates[0];
  if (best.score >= 80 && candidates.every(r => comparable(r.text) === comparable(best.text))) return best.text;
  const other = (await recognize()).trim();
  if (!usable(other)) return "";
  return candidates.find(r => comparable(r.text) === comparable(other))?.text ?? "";
}
