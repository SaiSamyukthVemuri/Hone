const TRANSPORT_FAILURE_MESSAGE =
  /^(?:Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.)(?: \([^()]*\))?$/;

export function isServerActionTransportFailure(error: unknown): boolean {
  return (
    error instanceof TypeError && TRANSPORT_FAILURE_MESSAGE.test(error.message)
  );
}

export function absorbTransportFailure(error: unknown): void {
  if (!isServerActionTransportFailure(error)) throw error;
}

// Constraint: Only for callers that reconcile a pending save. A broken response
// can follow a successful write, so it must never trigger an automatic retry.
export function isUnconfirmedActionResponse(error: unknown): boolean {
  return (
    isServerActionTransportFailure(error) ||
    (error instanceof TypeError && error.message === "network error") ||
    (error instanceof Error &&
      error.message === "An unexpected response was received from the server.")
  );
}
