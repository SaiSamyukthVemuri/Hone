import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assertKappaConfig, deploymentSchedules, verifyKappaTarget } from "./kappa-targets";

describe("isolated chart acceptance", () => {
  const raw = readFileSync("vercel.json", "utf8");
  const kappa = JSON.parse(raw);

  it("uses the frozen Kappa ancestry, empty scheduler, schema and deployment guards", () => {
    verifyKappaTarget();
    expect(kappa.crons).toEqual([]);
  });

  it("rejects a single scheduled job, a missing list, an extra setting or a bypassed build", () => {
    for (const change of [
      { crons: [{ path: "/api/cron/lead-alerts", schedule: "0 13 * * *" }] },
      { crons: undefined }, { other: true }, { buildCommand: "npm run build" },
    ]) expect(() => assertKappaConfig(JSON.stringify({ ...kappa, ...change }))).toThrow();
  });

  it("keeps live production schedules distinct from the pending messaging proposal", () => {
    const { production, proposal } = deploymentSchedules(raw);
    expect(production.crons).toHaveLength(13);
    expect(proposal.crons).toHaveLength(19);
    expect(proposal.crons).toEqual(expect.arrayContaining(production.crons));
    for (const { path } of production.crons) expect(path).not.toMatch(/sms-|texting-/);
    expect(proposal.crons.filter((c) => /sms-|texting-/.test(c.path))).toHaveLength(6);
    expect(JSON.parse(readFileSync("vercel.json", "utf8")).crons).toEqual([]);
  });
});
