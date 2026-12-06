export interface FetchableRoute<R> {
  fetch(): Promise<R>;
}

export interface UpstreamTally {
  retriesPerFetch: number[];
}

const PLAYWRIGHT_RESET_LINE = /^(?:[\w.]+: )?read ECONNRESET$/;

export const isConnectionReset = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (code === "ECONNRESET") return true;
  return typeof message === "string" && PLAYWRIGHT_RESET_LINE.test(message.split("\n")[0]!.trim());
};

export async function fetchUpstreamOnce<R>(route: FetchableRoute<R>, tally: UpstreamTally): Promise<R> {
  try {
    const response = await route.fetch();
    tally.retriesPerFetch.push(0);
    return response;
  } catch (error) {
    if (!isConnectionReset(error)) throw error;
  }
  const response = await route.fetch();
  tally.retriesPerFetch.push(1);
  return response;
}

export const totalRetries = (tally: UpstreamTally): number => tally.retriesPerFetch.reduce((a, b) => a + b, 0);
