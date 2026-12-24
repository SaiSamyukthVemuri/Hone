import { adminQuery } from "./harness";

// Historical tax suites exercise pilot-only collection, including the unacknowledged
// path that 0499 rejects under All. Keep this fixture local to those serial suites.
export async function useTaxPilot() {
  const { rows: [prior] } = await adminQuery("select mode from public.platform_rollouts where key = 'studio_taxes'");
  await adminQuery("update public.platform_rollouts set mode = 'pilot' where key = 'studio_taxes'");
  return async () => {
    await adminQuery("update public.platform_rollouts set mode = $1 where key = 'studio_taxes'", [prior.mode]);
  };
}
