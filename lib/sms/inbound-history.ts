type ListedMessage = { direction?: unknown; body?: unknown; num_media?: unknown };

export function listedMessageKind(row: ListedMessage | null | undefined): "inbound" | "outbound" | "unreadable" {
  if (row?.direction === "outbound-api" || row?.direction === "outbound-call" || row?.direction === "outbound-reply") return "outbound";
  if (row?.direction !== "inbound" || typeof row.body !== "string") return "unreadable";
  if (row.body.trim() !== "") return "inbound";
  const count = row.num_media;
  const mediaOnly = typeof count === "string" ? /^[1-9][0-9]*$/.test(count) && Number.isSafeInteger(Number(count))
    : typeof count === "number" && Number.isSafeInteger(count) && count > 0;
  return mediaOnly ? "inbound" : "unreadable";
}
