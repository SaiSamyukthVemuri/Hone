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
