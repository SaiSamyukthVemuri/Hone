type Read = (appointmentId: string) => unknown;
const OFF = { enabled: false, state: null };

/** The one checkout read, built from a test's two parts. The real one is pinned in tests/app/load-quick-checkout-action.test.ts. */
export const checkoutLoad = (context: Read, split: Read = () => OFF) => async (appointmentId: string) => {
  const [visit, bill] = await Promise.all([context(appointmentId), Promise.resolve(split(appointmentId)).catch(() => OFF)]);
  return { context: visit, split: bill };
};
