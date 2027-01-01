import { describe, expect, it } from "vitest";
import { expectedRpcPrivileges, rpcPrivilegeDrift } from "./rpc-privilege-drift";

const names = ["has_studio_permission", "set_client_portrait", "some_command"];
const recorded = { has_studio_permission: "-u-D", set_client_portrait: "---D", some_command: "--sD" };
const withEngine = { applied: new Set(["0231", "0287"]), functions: new Set(names) };
const withoutEngine = { applied: new Set(["0231", "0375"]), functions: new Set(["set_client_portrait", "some_command"]) };

describe("rpcPrivilegeDrift", () => {
  it("expects the engine command and the open portrait command where 0287 is applied and 0375 is not", () => {
    const expected = expectedRpcPrivileges(recorded, withEngine);
    expect(expected).toEqual({ has_studio_permission: "-u-D", set_client_portrait: "-u-D", some_command: "--sD" });
    expect(rpcPrivilegeDrift(names, expected, expected)).toEqual([]);
    expect(rpcPrivilegeDrift(names, { ...expected, has_studio_permission: "au-D", set_client_portrait: "---D" }, expected)).toEqual([
      "has_studio_permission: expected -u-D, database au-D",
      "set_client_portrait: expected -u-D, database ---D",
    ]);
  });
  it("expects the engine command to be absent, and the portrait command closed, on the repository history", () => {
    const expected = expectedRpcPrivileges(recorded, withoutEngine);
    expect(expected).toEqual({ has_studio_permission: "ABSENT", set_client_portrait: "---D", some_command: "--sD" });
    expect(rpcPrivilegeDrift(names, { ...expected, has_studio_permission: "-u-D" }, expected)).toEqual(["has_studio_permission: expected ABSENT, database -u-D"]);
  });
  it("never excuses a missing command whose migration is applied", () => {
    const expected = expectedRpcPrivileges(recorded, withEngine);
    expect(rpcPrivilegeDrift(names, { ...expected, some_command: "ABSENT", has_studio_permission: "ABSENT" }, expected)).toEqual([
      "has_studio_permission: expected -u-D, database ABSENT",
      "some_command: expected --sD, database ABSENT",
    ]);
  });
});
