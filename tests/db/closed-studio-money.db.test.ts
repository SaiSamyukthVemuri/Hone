import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { adminQuery, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedEligibleQuickCheckoutScenario } from "./helpers/payment-seed";

// 0632 with 0621 and 0666: the owner of a studio that Hone closed changes no commissions and accepts no platform fee. Synthetic studio only.
const OPERATOR = [randomUUID(), "operator@example.test"];
const KEPT = ["commission_settings", "commission_agreements", "studio_platform_fee_settings", "studio_platform_fee_acceptances", "studio_platform_fee_audit"];
let studioId = "";

afterAll(async () => {
  await adminQuery("delete from public.platform_rollout_studios where rollout_key = 'commissions' and studio_id = $1", [studioId]).catch(() => undefined);
  await cleanupPaymentScenario(studioId).catch(() => undefined);
  await closePool();
});

it("a closed studio is refused both, saves nothing, and can do both once it is open again", async () => {
  const s = await seedEligibleQuickCheckoutScenario({ attempt: "ready", country: "US" });
  studioId = s.studioId;
  await adminQuery("update public.platform_rollouts set mode = 'pilot' where key = 'commissions' and mode = 'off'");
  await adminQuery("insert into public.platform_rollout_studios (rollout_key, studio_id) values ('commissions', $1) on conflict do nothing", [studioId]);
  const saveCommissions = async () =>
    (await asUser(s.practitionerUserId, (q) => q("select public.save_commission_settings($1, 0, true, '2026-01-01', 'month', '2026-01-01', false) r", [studioId]))).rows[0].r;
  const acceptFee = async () => (await adminQuery("select public.open_studio_platform_fee($1, $2, 50, '2027-01-01') r", [studioId, s.practitionerId])).rows[0].r;

  const closed = (await adminQuery("select public.close_studio_access($1, 'suspended', 'none', 'Test reason', $2, $3) r", [studioId, ...OPERATOR])).rows[0].r;
  expect(closed.status).toBe("closed");
  expect(await saveCommissions()).toBe("not_authorized");
  expect(await acceptFee()).toBe("not_owner");
  for (const table of KEPT) {
    expect((await adminQuery(`select 1 from public.${table} where studio_id = $1`, [studioId])).rowCount, table).toBe(0);
  }

  await adminQuery("select public.reopen_studio_access($1, 'Settled', $2, $3)", [closed.closure, ...OPERATOR]);
  expect(await saveCommissions()).toBe("saved");
  expect(await acceptFee()).toBe("ok");
});
