import { describe, expect, it } from "vitest";
import { isMissingRelationError } from "@/lib/supabase/missing-relation";

const TABLE = "client_budget_context";

const MISSING_FROM_CACHE = {
  code: "PGRST205",
  details: null,
  hint: null,
  message: `Could not find the table 'public.${TABLE}' in the schema cache`,
};

const STALE_CACHE_UNDEFINED_TABLE = {
  code: "42P01",
  details: null,
  hint: null,
  message: `relation "public.${TABLE}" does not exist`,
};

const PERMISSION_DENIED = {
  code: "42501",
  details: null,
  hint: `Grant the required privileges to the current role with: GRANT SELECT ON public.${TABLE} TO anon;`,
  message: `permission denied for table ${TABLE}`,
};

describe("isMissingRelationError: the two proven skew forms", () => {
  it("matches PGRST205 naming this relation (forward skew: migration not applied)", () => {
    expect(isMissingRelationError(MISSING_FROM_CACHE, TABLE)).toBe(true);
  });

  it("matches 42P01 naming this relation (stale cache after a rollback)", () => {
    expect(isMissingRelationError(STALE_CACHE_UNDEFINED_TABLE, TABLE)).toBe(
      true,
    );
  });
});

describe("isMissingRelationError: everything else stays FATAL", () => {
  it("does NOT match a permission denial — the most dangerous false positive", () => {
    expect(isMissingRelationError(PERMISSION_DENIED, TABLE)).toBe(false);
  });

  it("does NOT match the same missing-table codes for a DIFFERENT relation", () => {
    expect(
      isMissingRelationError(
        {
          code: "PGRST205",
          message: "Could not find the table 'public.clients' in the schema cache",
        },
        TABLE,
      ),
    ).toBe(false);
    expect(
      isMissingRelationError(
        { code: "42P01", message: 'relation "public.treatment_plans" does not exist' },
        TABLE,
      ),
    ).toBe(false);
  });

  it("does NOT match a relation whose name merely EXTENDS this one", () => {
    expect(
      isMissingRelationError(
        {
          code: "PGRST205",
          message: `Could not find the table 'public.${TABLE}_archive' in the schema cache`,
        },
        TABLE,
      ),
    ).toBe(false);
    expect(
      isMissingRelationError(
        { code: "42P01", message: `relation "public.${TABLE}_v2" does not exist` },
        TABLE,
      ),
    ).toBe(false);
  });

  it("does NOT match auth, timeout or request errors", () => {
    for (const err of [
      { code: "PGRST301", message: "JWT expired" },
      { code: "57014", message: "canceling statement due to statement timeout" },
      { code: "PGRST103", message: "Requested range not satisfiable" },
      { code: "PGRST116", message: "multiple (or no) rows returned" },
      { code: "23505", message: "duplicate key value violates unique constraint" },
    ]) {
      expect(isMissingRelationError(err, TABLE)).toBe(false);
    }
  });

  it("does NOT match the paginator's own partial-read refusal", () => {
    expect(
      isMissingRelationError(
        {
          message:
            "Export read exceeded 500 pages (500000 rows); refusing to return a partial table.",
        },
        TABLE,
      ),
    ).toBe(false);
  });

  it("does NOT match anything without a usable code or message", () => {
    for (const err of [
      null,
      undefined,
      "PGRST205",
      42,
      {},
      { code: "PGRST205" },
      { message: `relation "public.${TABLE}" does not exist` },
      { code: "PGRST205", message: "" },
      { code: 42101, message: `relation "public.${TABLE}" does not exist` },
      new Error(`relation "public.${TABLE}" does not exist`),
    ]) {
      expect(isMissingRelationError(err, TABLE)).toBe(false);
    }
  });

  it("does NOT match the right message under the WRONG code", () => {
    expect(
      isMissingRelationError(
        { code: "42501", message: `relation "public.${TABLE}" does not exist` },
        TABLE,
      ),
    ).toBe(false);
  });

  it("treats a relation name with regex metacharacters literally", () => {
    expect(
      isMissingRelationError(
        { code: "42P01", message: 'relation "public.axbxc" does not exist' },
        "a.b.c",
      ),
    ).toBe(false);
  });
});
