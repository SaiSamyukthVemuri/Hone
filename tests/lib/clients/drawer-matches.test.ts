import { describe, expect, it, vi } from "vitest";
import { matchesClientSearch } from "@/lib/clients/name-search";
import { createDrawerRoster, rankDrawerClients } from "@/lib/clients/drawer-matches";
const MAX = 12;
const mk = (id: string, name: string, extra: Record<string, string | null> = {}) => ({ id, name, preferred_name: null, email: null, phone: null, ...extra });
describe("drawer client list ranks before it caps", () => {
  it('"kip": the exact name is first, ahead of names that merely contain it', () => {
    const clients = [mk("1", "Bankip Ota"), mk("2", "Kipling Ng"), mk("3", "Kip"), mk("4", "Skip Lee")];
    expect(rankDrawerClients(createDrawerRoster(clients), "kip", MAX).matches.map((c) => c.name)).toEqual(["Kip", "Kipling Ng", "Bankip Ota", "Skip Lee"]);
  });
  it('"zed" with 16 matches: the exact "Zed" is within the 12 shown, and the total is still 16', () => {
    const others = Array.from({ length: 15 }, (_, i) => mk(`o${i}`, `Azed${String.fromCharCode(65 + i)} Test`));
    const exact = mk("exact", "Zed");
    const { matches, total } = rankDrawerClients(createDrawerRoster([...others, exact]), "zed", MAX);
    expect(total).toBe(16);
    expect(matches).toHaveLength(MAX);
    expect(matches[0].name).toBe("Zed");
  });
  it("REVERT CONTROL: the old filter-then-slice-by-name drops the exact match from the same data", () => {
    const others = Array.from({ length: 15 }, (_, i) => mk(`o${i}`, `Azed${String.fromCharCode(65 + i)} Test`));
    const all = [...others, mk("exact", "Zed")];
    const old = all.filter((c) => matchesClientSearch(c, "zed")).sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX);
    expect(old.map((c) => c.name)).not.toContain("Zed");
    expect(rankDrawerClients(createDrawerRoster(all), "zed", MAX).matches.map((c) => c.name)).toContain("Zed");
  });
  it("ties break by name then id, so the order is stable", () => {
    const clients = [mk("b", "Zed Two"), mk("a", "Zed Two"), mk("c", "Zed One")];
    expect(rankDrawerClients(createDrawerRoster(clients), "zed", MAX).matches.map((c) => c.id)).toEqual(["c", "a", "b"]);
  });
  it("an empty query keeps the caller's order (just-added clients first) and caps", () => {
    const clients = Array.from({ length: 14 }, (_, i) => mk(`i${i}`, `Name ${14 - i}`));
    const { matches, total } = rankDrawerClients(createDrawerRoster(clients), "  ", MAX);
    expect(matches.map((c) => c.id)).toEqual(clients.slice(0, MAX).map((c) => c.id));
    expect(total).toBe(14);
  });
  it("a preferred-name exact match ranks first too (the drawer searches both names)", () => {
    const clients = [mk("1", "Zedekiah Long"), mk("2", "Legal Name", { preferred_name: "Zed" })];
    expect(rankDrawerClients(createDrawerRoster(clients), "zed", MAX).matches[0].id).toBe("2");
  });
  it("a just-added client appears once after the server list includes it, and is counted once", () => {
    const justAdded = mk("new1", "Zed Fresh");
    const serverList = [mk("s1", "Zed Other"), mk("new1", "Zed Fresh"), mk("s2", "Zedd Third")];
    const { matches, total } = rankDrawerClients(createDrawerRoster([justAdded, ...serverList]), "zed", MAX);
    expect(matches.filter((c) => c.id === "new1")).toHaveLength(1);
    expect(total).toBe(3);
  });
  it("with an empty query the just-added copy stays first and is not repeated", () => {
    const { matches } = rankDrawerClients(createDrawerRoster([mk("new1", "Fresh"), mk("s1", "Alpha"), mk("new1", "Fresh")]), "", MAX);
    expect(matches.map((c) => c.id)).toEqual(["new1", "s1"]);
  });
});

describe("searching the same Quick Book roster", () => {
  it("waits for a search and folds an unmatched name once across keystrokes and clears", () => {
    const normalize = vi.spyOn(String.prototype, "normalize");
    try {
      const client = mk("1", "Renée Stone");
      const folds = () => normalize.mock.contexts.filter((value) => String(value) === client.name).length;
      const roster = createDrawerRoster([client]);
      rankDrawerClients(roster, " ", MAX);
      expect(folds()).toBe(0);
      rankDrawerClients(roster, "q", MAX);
      expect(folds()).toBe(1);
      rankDrawerClients(roster, "qu", MAX);
      rankDrawerClients(roster, "", MAX);
      rankDrawerClients(roster, "z", MAX);
      expect(folds()).toBe(1);
    } finally {
      normalize.mockRestore();
    }
  });

  it("uses every name and contact field across edits and clears, keeping the first copy", () => {
    const first = {
      id: "1", name: "Zoë O’Neil", preferred_name: "Pip",
      legal_given_name: "Philippa", legal_middle_name: "Renée", legal_family_name: "Côté",
      email: "hello@example.test", phone: "+1 (416) 555-0101",
    };
    const other = mk("2", "Pippa");
    const roster = createDrawerRoster([other, first, mk("1", "Duplicate")]);
    for (const query of ["zoeoneil", "pip", "cote phil ren", "oneil pi", "HELLO@", "4165550101"]) {
      expect(rankDrawerClients(roster, query, MAX).matches[0], query).toBe(first);
    }
    expect(rankDrawerClients(roster, "duplicate", MAX)).toEqual({ matches: [], total: 0 });
    expect(rankDrawerClients(roster, " ", MAX)).toEqual({ matches: [other, first], total: 2 });
    expect(rankDrawerClients(roster, "pip", 1)).toEqual({ matches: [first], total: 2 });
  });

  it("uses the current fields even when a client keeps the same id", () => {
    const client = { id: "1", name: "Ava", preferred_name: "Rose", legal_family_name: "Hill" };
    const roster = createDrawerRoster([client]);
    expect(rankDrawerClients(roster, "rose", MAX).matches[0]).toBe(client);
    Object.assign(client, { name: "Bea", preferred_name: "Fern", legal_family_name: "Lake" });
    for (const old of ["ava", "rose", "hill"]) {
      expect(rankDrawerClients(roster, old, MAX).total).toBe(0);
    }
    expect(rankDrawerClients(roster, "lake be fe", MAX).matches[0]).toBe(client);
  });
});
