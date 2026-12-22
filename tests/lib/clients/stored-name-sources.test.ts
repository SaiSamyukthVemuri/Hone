import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(p, "utf8");

describe("sources that feed the legal-name print path keep the STORED name (HON-58)", () => {
  it("the client directory returns clients.name and never a resolved display name", () => {
    const src = read("lib/supabase/queries.ts");
    expect(src).toMatch(/CLIENT_DIRECTORY_COLUMNS\s*=\s*\n?\s*"[^"]*\bname\b/);
    expect(src).not.toMatch(/clientDisplayName|clientCommunicationName/);
  });

  it("record-keeping rows carry clients.name as clientName, with the preferred name beside it", () => {
    const src = read("lib/record-keeping/queries.ts");
    expect(src).not.toMatch(/clientDisplayName|clientCommunicationName/);
    expect(src.match(/clientName: client\?\.name \?\? (""|null),\n\s+clientPreferredName: client\?\.preferred_name \?\? null,/g)).toHaveLength(2);
  });
});
