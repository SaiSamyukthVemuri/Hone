import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { countVersion, fileForVersion, isRepoMax } from "./helpers/migration-state";
import { stripComments } from "./helpers/function-census";

const up = readFileSync(`supabase/migrations/${fileForVersion("0711")}`, "utf8");
const down = readFileSync("supabase/rollbacks/0711_lead_alert_review.down.sql", "utf8");
const signature = "public.review_platform_lead_alert(uuid, integer, text, uuid)";

it("0711 adds the operator decision before the admin console starts reading it", () => {
  expect(countVersion("0711")).toBe(1);
  expect(isRepoMax("0711")).toBe(true);
  expect(up).toContain("-- ORDER: apply this BEFORE the application change ships");
  for (const sql of [up, down]) {
    expect(stripComments(sql).trim()).toMatch(/^begin;\s+set local lock_timeout = '5s';[\s\S]*commit;$/);
  }
  expect(up).toContain(`revoke execute on function ${signature} from public, anon, authenticated, service_role;`);
  expect(up).toContain(`grant execute on function ${signature} to service_role;`);
});

it("rollback cannot retry an operator-confirmed message or erase the admin audit trail", () => {
  const commands = stripComments(down).trim().replace(/\s+/g, " ");
  expect(commands).toBe(
    `begin; set local lock_timeout = '5s'; drop function ${signature}; alter table public.platform_lead_alerts drop constraint platform_lead_alerts_operator_receipt_ck, drop column operator_received_at; commit;`,
  );
});
