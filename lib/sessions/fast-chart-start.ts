export const FAST_CHART_PARAM = "chart";

export function landingBlockId(
  createdBlockIds: readonly string[] | null | undefined,
): string | null {
  if (!createdBlockIds || createdBlockIds.length === 0) return null;
  const first = createdBlockIds[0];
  return typeof first === "string" && first.trim() !== "" ? first : null;
}

export function fastChartUrl(
  clientId: string,
  sessionId: string,
  blockId: string,
): string {
  return (
    `/clients/${encodeURIComponent(clientId)}` +
    `/sessions/${encodeURIComponent(sessionId)}` +
    `?${FAST_CHART_PARAM}=${encodeURIComponent(blockId)}`
  );
}

export function resolveAutoEditBlockId(
  raw: string | string[] | undefined | null,
  liveBlockIds: readonly string[],
): string | null {
  if (typeof raw !== "string") return null;
  const candidate = raw.trim();
  if (candidate === "") return null;
  return liveBlockIds.includes(candidate) ? candidate : null;
}
