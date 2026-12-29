let pending: Promise<typeof import("./checkout-controls")> | undefined;

export function loadCheckoutControls() {
  pending ??= import("./checkout-controls").catch((error) => {
    pending = undefined;
    throw error;
  });
  return pending;
}

export function prefetchCheckoutControls() {
  void loadCheckoutControls().catch(() => undefined);
}
