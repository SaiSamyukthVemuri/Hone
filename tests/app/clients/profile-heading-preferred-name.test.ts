import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { clientDisplayName } from "@/lib/clients/identity";

const page = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");

describe("the client profile heading shows the preferred name", () => {
  it("the heading and the initials read the display name, never the stored name", () => {
    expect(page).toMatch(/const clientDisplay = clientDisplayName\(client\);/);
    const h1 = page.slice(page.indexOf("<h1"), page.indexOf("</h1>"));
    expect(h1).toMatch(/\{clientDisplay\}/);
    expect(h1).not.toMatch(/client\.name|client\.preferred_name/);
    expect(page).toMatch(/clientAvatarInitials\(clientDisplay\)/);
  });
  it("the display name is the preferred name when there is one, else the stored name", () => {
    expect(clientDisplayName({ name: "Synthetic Stored", preferred_name: "Synthetic Preferred" })).toBe("Synthetic Preferred");
    expect(clientDisplayName({ name: "Synthetic Stored", preferred_name: null })).toBe("Synthetic Stored");
    expect(clientDisplayName({ name: "Synthetic Stored", preferred_name: "  " })).toBe("Synthetic Stored");
  });
});
