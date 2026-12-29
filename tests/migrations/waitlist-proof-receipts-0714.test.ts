import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const up = readFileSync("supabase/migrations/0714_waitlist_proof_receipts.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0714_waitlist_proof_receipts.down.sql", "utf8");

it("0714 serializes issuance on the authoritative invitation and keeps receipts private", () => {
  expect(up).toMatch(/set search_path = pg_catalog, pg_temp/);
  expect(up).toContain("revoke all on schema waitlist_proof_internal from public, anon, authenticated, service_role");
  expect(up).toContain("revoke all on function public.begin_waitlist_invitation_proof_once(text, integer, uuid) from public, anon, authenticated, service_role");
  expect(up).toContain("grant execute on function public.begin_waitlist_invitation_proof_once(text, integer, uuid) to service_role");
  expect(up).toMatch(/for update;[\s\S]+into v_receipt[\s\S]+from public\.begin_waitlist_invitation_proof\([\s\S]+insert into waitlist_proof_internal\.receipts/);
  const fields = up.match(/create table waitlist_proof_internal\.receipts \(([\s\S]+?)\n\);/)?.[1];
  expect(fields).toContain("primary key (invitation_id, request_id)");
  expect(fields).not.toMatch(/text|bytea|token|capability|hash|raw_challenge|delivery_contact/);
  expect(down).toContain("drop function public.begin_waitlist_invitation_proof_once(text, integer, uuid)");
  expect(down).toContain("drop table waitlist_proof_internal.receipts");
});
