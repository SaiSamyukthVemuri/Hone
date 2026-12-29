import { PostgrestClient } from "@supabase/postgrest-js";
import { expect, it, vi } from "vitest";
import { rankDrawerClients } from "@/lib/clients/drawer-matches";
import { getClientsForStudio } from "@/lib/supabase/queries";

const fetchPage = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => new PostgrestClient("https://synthetic.invalid/rest/v1", { fetch: fetchPage }),
}));

function person(id: string, name: string, preferred: string | null = null) {
  return {
    id, name, preferred_name: preferred, studio_id: "a", archived_at: null as string | null,
    phone: null as string | null, email: id + "@example.invalid", pronouns: null,
  };
}

const targets = [
  person("m1", "Alex Lake"), person("m2", "Alex Lane"), person("m3", "Alex Li"),
  person("m4", "Alex Lind"), person("m5", "Alexander Lake"),
  person("p1", "Taylor Maple", "Bee"), person("p2", "Beena Marble"),
  person("n1", "José Álvarez"), person("n2", "Rina O’Brien"),
  person("n3", "Mary-Kate Moss"), person("n4", "林 美"),
  { ...person("c1", "Parker Reed"), phone: "+1 (202) 555-0146" },
];

async function calendarDirectory(size: number) {
  const given = ["Pat", "Sam", "Ari", "Ren", "Blake", "Mila", "Quinn", "Émile", "Lian"];
  const family = ["Hall", "Patel", "Diaz", "Hunt", "Wu", "Kim", "Park", "Choi"];
  const rows = [
    { ...person("archive", "Alex Lake", "HiddenOne"), archived_at: "2026-01-01" },
    { ...person("foreign", "Alex Lake", "HiddenTwo"), studio_id: "b" },
    ...Array.from({ length: size - targets.length }, (_, i) => ({
      ...person(`d${String(i).padStart(5, "0")}`, `${given[i % given.length]} ${family[i % family.length]}`,
        i % 5 === 0 ? "Jo" : null),
      phone: `555${String(i).padStart(7, "0")}`,
    })),
    ...targets,
  ].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  fetchPage.mockImplementation(async (input) => {
    const { pathname, searchParams: params } = new URL(String(input));
    if (pathname !== "/rest/v1/clients" || params.get("order") !== "id.asc") {
      throw new Error("Unknown directory request");
    }
    const studio = params.get("studio_id");
    const cursor = params.get("id");
    const filtered = rows.filter((r) =>
      (!studio || studio === "eq." + r.studio_id)
      && (params.get("archived_at") !== "is.null" || r.archived_at === null)
      && (!cursor || r.id > cursor.slice(3)),
    );
    const columns = params.get("select")!.split(",");
    const page = filtered.slice(0, Math.min(1000, Number(params.get("limit"))));
    return new Response(JSON.stringify(page, columns), {
      headers: { "Content-Range": `${page.length ? "0-" + (page.length - 1) : "*"}/${filtered.length}` },
    });
  });
  return getClientsForStudio("a", "calendar");
}

const positives = [
  ["alex lake", "m1"], ["Alex Li", "m3"], ["Li Alex", "m3"], ["Alex", "m3"],
  ["bee", "p1"], ["bee map", "p1"], ["Maple", "p1"], ["BEENA", "p2"],
  ["jose alvarez", "n1"], ["  alv   jos ", "n1"], ["obrien", "n2"],
  ["mary kate", "n3"], ["marykate", "n3"], ["美 林", "n4"],
  ["c1@example.invalid", "c1"], ["2025550146", "c1"],
] as const;

const typos = [["beee", "p1"], ["alavrez", "n1"], ["obiren", "n2"]] as const;
const negatives = ["HiddenOne", "HiddenTwo", "absent@example.invalid", "zzzzzz"];

function quality(ranks: number[]) {
  return {
    queries: ranks.length,
    top1: ranks.filter((r) => r === 1).length,
    top3: ranks.filter((r) => r >= 1 && r <= 3).length,
    misses: ranks.filter((r) => r === 0).length,
  };
}

function latency(times: number[]) {
  const sorted = [...times].sort((a, b) => a - b);
  const at = (fraction: number) => Number(sorted[Math.ceil(fraction * sorted.length) - 1].toFixed(2));
  return {
    count: times.length, p50: at(0.5), p95: at(0.95), max: at(1),
    over100: times.filter((t) => t > 100).length,
  };
}

it("counts a missing target separately from a low rank and excludes exactly 100 ms from overruns", () => {
  expect(quality([1, 2, 3, 4, 0])).toEqual({ queries: 5, top1: 1, top3: 3, misses: 1 });
  expect(latency([103, 5, 100, 2])).toEqual({ count: 4, p50: 5, p95: 103, max: 103, over100: 1 });
});

it("scores Quick Book against labelled targets after loading only the active studio directory", async () => {
  const scale = process.env.HONE_SEARCH_BENCHMARK === "1";
  const size = scale ? 10_000 : 200;
  const clients = await calendarDirectory(size);
  expect(clients).toHaveLength(size);
  expect(clients.some((r) => r.id === "archive" || r.id === "foreign")).toBe(false);

  const times: number[] = [];
  const search = (query: string) => {
    const start = performance.now();
    const { matches } = rankDrawerClients(clients, query, 12);
    times.push(performance.now() - start);
    return matches.map((r) => r.id);
  };
  const rank = ([query, id]: readonly [string, string]) => search(query).indexOf(id) + 1;
  const supported = positives.map(rank);
  const misspellings = typos.map(rank);
  const falseHits = negatives.filter((q) => search(q).length > 0).length;
  const crowded = search("pat");

  if (scale) {
    for (let i = 0; i < 2; i++) {
      expect(positives.map(rank)).toEqual(supported);
      expect(typos.map(rank)).toEqual(misspellings);
      expect(negatives.filter((q) => search(q).length > 0)).toHaveLength(0);
      expect(search("pat")).toEqual(crowded);
    }
    console.info(JSON.stringify({
      scope: "quick-book-in-memory", clients: size,
      supported: quality(supported), typos: quality(misspellings),
      negatives: negatives.length, falseHits, latencyMs: latency(times),
    }));
  }
  for (const [i, [query]] of positives.entries()) {
    expect(supported[i]).toBeGreaterThan(0);
    expect(supported[i]).toBeLessThanOrEqual(query === "Alex" ? 3 : 1);
  }
  expect(falseHits).toBe(0);
  expect(crowded).toHaveLength(12);
  expect(new Set(crowded).size).toBe(12);
}, 30_000);
