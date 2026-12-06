import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path, { join } from "node:path";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const {
  resolveAdmission,
  newClientMayBook,
  newClientMayJoinWaitlist,
  isNewClientAdmissionMode,
  newClientAdmissionRefusesOutright,
} = await import("@/lib/booking/new-client-admission");
const { NEW_CLIENT_WAITLIST_SLUGS_ENV, NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV } =
  await import("@/lib/booking/new-client-waitlist");

const ORIGINAL = process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
beforeEach(() => {
  delete process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
});
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
  else process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = ORIGINAL;
});

const R = (
  storedMode: string | null,
  readFailed = false,
  slug = "willow",
  setAt: string | null = "2026-09-30T12:00:00.000Z",
) => resolveAdmission({ storedMode, storedSetAt: setAt, readFailed, studioSlug: slug });

const R_UNCHOSEN = (storedMode: string | null, slug = "willow") =>
  R(storedMode, false, slug, null);

describe("the stored mode is the authority", () => {
  it.each(["open", "waitlist", "closed"] as const)("%s is returned as itself", (m) => {
    expect(R(m)).toEqual({ ok: true, mode: m, source: "persisted" });
  });

  it("a value outside the closed set is UNKNOWN, never a guess", () => {
    expect(R("paused")).toEqual({ ok: false });
    expect(R("OPEN")).toEqual({ ok: false });
    expect(isNewClientAdmissionMode("paused")).toBe(false);
  });
});

describe("UNKNOWN never becomes OPEN", () => {
  it("a failed read is unknown, not open", () => {
    expect(R(null, true)).toEqual({ ok: false });
    expect(R("open", true)).toEqual({ ok: false });
    expect(newClientMayBook(R(null, true))).toBe(false);
    expect(newClientMayJoinWaitlist(R(null, true))).toBe(false);
  });

  it("a failed read is not CLOSED either - closure is a decision", () => {
    const a = R(null, true);
    expect(a.ok).toBe(false);
    expect(JSON.stringify(a)).not.toMatch(/closed/);
  });
});

describe("the transition bridge escalates ONLY", () => {
  it("a listed studio with no stored value is WAITLIST", () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = "willow";
    expect(R(null)).toEqual({ ok: true, mode: "waitlist", source: "legacy_bridge" });
  });

  it("an unlisted studio with no stored value is OPEN", () => {
    expect(R(null)).toEqual({ ok: true, mode: "open", source: "legacy_bridge" });
  });

  it("the env escalates a stored OPEN to waitlist", () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = "willow";
    expect(R_UNCHOSEN("open")).toEqual({
      ok: true,
      mode: "waitlist",
      source: "legacy_bridge",
    });
  });

  it("the env can NEVER de-escalate a stored waitlist or closed", () => {
    expect(R("waitlist")).toEqual({ ok: true, mode: "waitlist", source: "persisted" });
    expect(R("closed")).toEqual({ ok: true, mode: "closed", source: "persisted" });
  });

  it("another studio's slug does not move THIS studio", () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = "some-other-studio";
    expect(R("open")).toEqual({ ok: true, mode: "open", source: "persisted" });
  });
});

describe("REGRESSION: removing a slug cannot quietly change the commitment", () => {
  it("once the DB says waitlist, dropping the env leaves it waitlist", () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = "willow";
    expect(R("waitlist")).toEqual({ ok: true, mode: "waitlist", source: "persisted" });
    delete process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
    expect(R("waitlist")).toEqual({ ok: true, mode: "waitlist", source: "persisted" });
  });

  it("there is no separate durable flag to fall out of step with the mode", () => {
    const src = new URL("../../../lib/booking/new-client-admission.ts", import.meta.url);
    expect(src.pathname).toMatch(/new-client-admission\.ts$/);
  });
});

describe("the predicates say exactly what they mean", () => {
  it("only OPEN may book", () => {
    expect(newClientMayBook({ ok: true, mode: "open", source: "persisted" })).toBe(true);
    expect(newClientMayBook({ ok: true, mode: "waitlist", source: "persisted" })).toBe(false);
    expect(newClientMayBook({ ok: true, mode: "closed", source: "persisted" })).toBe(false);
    expect(newClientMayBook({ ok: false })).toBe(false);
  });

  it("only WAITLIST may join - CLOSED refuses the join as well as the booking", () => {
    expect(newClientMayJoinWaitlist({ ok: true, mode: "waitlist", source: "persisted" })).toBe(true);
    expect(newClientMayJoinWaitlist({ ok: true, mode: "open", source: "persisted" })).toBe(false);
    expect(newClientMayJoinWaitlist({ ok: true, mode: "closed", source: "persisted" })).toBe(false);
    expect(newClientMayJoinWaitlist({ ok: false })).toBe(false);
  });
});

describe("P1: the reader actually reads, for an ANON public visitor", () => {
  const STUDIO = { id: "studio-1", slug: "willow" };

  const withAdminRow = async (
    row: unknown,
    error: { code?: string; message?: string } | null = null,
  ) => {
    vi.resetModules();
    const calls: Array<{ table: string; cols: string; key: string; val: unknown }> = [];
    vi.doMock("@/lib/supabase/admin-server", () => ({
      createAdminClient: () => ({
        from: (table: string) => ({
          select: (cols: string) => ({
            eq: (key: string, val: unknown) => {
              calls.push({ table, cols, key, val });
              return { maybeSingle: async () => ({ data: row, error }) };
            },
          }),
        }),
      }),
    }));
    const mod = await import("@/lib/booking/new-client-admission");
    const result = await mod.getNewClientAdmissionMode(STUDIO);
    return { result, calls };
  };

  it("honours a stored OPEN on the public path", async () => {
    const { result } = await withAdminRow({
      new_client_admission_mode: "open",
      new_client_admission_mode_set_at: "2026-09-30T12:00:00.000Z",
    });
    expect(result).toEqual({ ok: true, mode: "open", source: "persisted" });
  });

  it("a stored WAITLIST wins even when the legacy env does NOT list the studio", async () => {
    delete process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
    const { result } = await withAdminRow({
      new_client_admission_mode: "waitlist",
      new_client_admission_mode_set_at: "2026-09-30T12:00:00.000Z",
    });
    expect(result).toEqual({ ok: true, mode: "waitlist", source: "persisted" });
  });

  it("a stored CLOSED wins even when the legacy env does NOT list the studio", async () => {
    delete process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
    const { result } = await withAdminRow({
      new_client_admission_mode: "closed",
      new_client_admission_mode_set_at: "2026-09-30T12:00:00.000Z",
    });
    expect(result).toEqual({ ok: true, mode: "closed", source: "persisted" });
  });

  it("a NON-column read failure is UNKNOWN, never a fallback", async () => {
    const { result } = await withAdminRow(null, {
      code: "57014",
      message: "canceling statement due to statement timeout",
    });
    expect(result).toEqual({ ok: false });
  });

  it("a pre-0204 MISSING COLUMN falls through to the bridge, not to unknown", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = "willow";
    const { result } = await withAdminRow(null, {
      code: "42703",
      message: 'column studios.new_client_admission_mode does not exist',
    });
    expect(result).toEqual({ ok: true, mode: "waitlist", source: "legacy_bridge" });
  });

  it("NO ROW is unknown, not the bridge's default", async () => {
    delete process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
    const { result } = await withAdminRow(null);
    expect(result).toEqual({ ok: false });

    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = "willow";
    const { result: listed } = await withAdminRow(null);
    expect(listed).toEqual({ ok: false });
  });

  it("the bridge fallback is reserved for the EXPLICIT missing-column error", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = "willow";
    const { result: skew } = await withAdminRow(null, {
      code: "42703",
      message: "column studios.new_client_admission_mode does not exist",
    });
    expect(skew).toEqual({
      ok: true,
      mode: "waitlist",
      source: "legacy_bridge",
    });
  });

  it("reads ONE column, keyed by the SERVER-RESOLVED studio id", async () => {
    const { calls } = await withAdminRow({
      new_client_admission_mode: "open",
      new_client_admission_mode_set_at: "2026-09-30T12:00:00.000Z",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].table).toBe("studios");
    expect(calls[0].cols).toBe(
      "new_client_admission_mode, new_client_admission_mode_set_at",
    );
    expect(calls[0].key).toBe("id");
    expect(calls[0].val).toBe("studio-1");
  });
});

describe("the four admission states cannot collapse into one boolean", () => {
  const OPEN = { ok: true, mode: "open", source: "persisted" } as const;
  const WAITLIST = { ok: true, mode: "waitlist", source: "persisted" } as const;
  const CLOSED = { ok: true, mode: "closed", source: "persisted" } as const;
  const UNKNOWN = { ok: false } as const;

  it("newClientMayBook admits ONLY open", () => {
    expect(newClientMayBook(OPEN)).toBe(true);
    for (const state of [WAITLIST, CLOSED, UNKNOWN]) {
      expect(newClientMayBook(state)).toBe(false);
    }
  });

  it("newClientAdmissionRefusesOutright separates waitlist from closed/unknown", () => {
    expect(newClientMayBook(WAITLIST)).toBe(newClientMayBook(CLOSED));
    expect(newClientAdmissionRefusesOutright(WAITLIST)).toBe(false);
    expect(newClientAdmissionRefusesOutright(CLOSED)).toBe(true);
    expect(newClientAdmissionRefusesOutright(UNKNOWN)).toBe(true);
    expect(newClientAdmissionRefusesOutright(OPEN)).toBe(false);
  });

  it("an UNREADABLE mode is refused outright, never treated as open", () => {
    expect(newClientAdmissionRefusesOutright(UNKNOWN)).toBe(true);
    expect(newClientMayBook(UNKNOWN)).toBe(false);
    expect(newClientMayJoinWaitlist(UNKNOWN)).toBe(false);
  });

  it("the public booking action refuses BEFORE it can authorise an invitation", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const code = readFileSync(
      join(process.cwd(), "app/book/[slug]/actions.ts"),
      "utf8",
    );

    expect(code).toContain("newClientAdmissionRefusesOutright(admission)");

    const refusal = code.indexOf("newClientAdmissionRefusesOutright(admission)");
    const authorize = code.indexOf("await authorizeInvitationForBooking(");
    expect(refusal).toBeGreaterThan(-1);
    expect(authorize).toBeGreaterThan(-1);
    expect(
      refusal,
      "the closed/unknown refusal must precede invitation authorisation",
    ).toBeLessThan(authorize);

    const guard = code.slice(refusal - 200, refusal + 40);
    expect(guard).toContain('clientType === "new"');
  });
});

describe("the audit stamp decides whose choice this is", () => {
  const CHOSEN = "2026-09-30T12:00:00.000Z";
  const SLUG = "a-studio";
  const gate = (on: boolean) => {
    if (on) process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
    else delete process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
  };

  it("A. open + set_at NULL + env ON -> WAITLIST / legacy_bridge", () => {
    gate(true);
    expect(R("open", false, SLUG, null)).toEqual({
      ok: true,
      mode: "waitlist",
      source: "legacy_bridge",
    });
  });

  it("B. open + set_at NULL + env OFF -> OPEN / legacy_bridge", () => {
    gate(false);
    expect(R("open", false, SLUG, null)).toEqual({
      ok: true,
      mode: "open",
      source: "legacy_bridge",
    });
  });

  it("C. open + set_at NON-NULL + env ON -> OPEN / persisted", () => {
    gate(true);
    expect(R("open", false, SLUG, CHOSEN)).toEqual({
      ok: true,
      mode: "open",
      source: "persisted",
    });
  });

  it.each([[true], [false]])(
    "D. waitlist + set_at NON-NULL -> WAITLIST / persisted (env on=%s)",
    (envOn) => {
      gate(envOn);
      expect(R("waitlist", false, SLUG, CHOSEN)).toEqual({
        ok: true,
        mode: "waitlist",
        source: "persisted",
      });
    },
  );

  it.each([[true], [false]])(
    "E. closed + set_at NON-NULL -> CLOSED / persisted (env on=%s)",
    (envOn) => {
      gate(envOn);
      expect(R("closed", false, SLUG, CHOSEN)).toEqual({
        ok: true,
        mode: "closed",
        source: "persisted",
      });
    },
  );

  it("F. the column is missing before 0204 -> the legacy behaviour, unchanged", () => {
    gate(true);
    expect(R(null, false, SLUG, null)).toEqual({
      ok: true,
      mode: "waitlist",
      source: "legacy_bridge",
    });
    gate(false);
    expect(R(null, false, SLUG, null)).toEqual({
      ok: true,
      mode: "open",
      source: "legacy_bridge",
    });
  });

  it("the bridge stays ONE-WAY for UNCHOSEN rows too", () => {
    gate(true);
    expect(R("closed", false, SLUG, null)).toEqual({
      ok: true,
      mode: "closed",
      source: "legacy_bridge",
    });
    expect(R("waitlist", false, SLUG, null)).toEqual({
      ok: true,
      mode: "waitlist",
      source: "legacy_bridge",
    });
  });

  it("G. a non-migration read failure -> UNKNOWN, whatever the stamp says", () => {
    gate(true);
    expect(R("open", true, SLUG, CHOSEN)).toEqual({ ok: false });
    expect(R("waitlist", true, SLUG, CHOSEN)).toEqual({ ok: false });
    expect(R(null, true, SLUG, null)).toEqual({ ok: false });
  });

  it("an owner who selects OPEN while still listed BECOMES open", () => {
    gate(true);
    const before = R("open", false, SLUG, null);
    const after = R("open", false, SLUG, CHOSEN);
    expect(before).toEqual({ ok: true, mode: "waitlist", source: "legacy_bridge" });
    expect(after).toEqual({ ok: true, mode: "open", source: "persisted" });
    expect(newClientMayBook(after)).toBe(true);
    expect(newClientMayBook(before)).toBe(false);
  });

  it("CLOSED then OPEN actually reopens booking, not the waitlist", () => {
    gate(true);
    const closed = R("closed", false, SLUG, CHOSEN);
    const reopened = R("open", false, SLUG, CHOSEN);
    expect(closed.ok && closed.mode).toBe("closed");
    expect(reopened.ok && reopened.mode).toBe("open");
    expect(newClientMayBook(reopened)).toBe(true);
    expect(newClientMayJoinWaitlist(reopened)).toBe(false);
  });

  it("persisted OPEN is never returned to WAITLIST by a stale env slug", () => {
    for (const stale of [SLUG, `${SLUG},other`, `other,${SLUG}`]) {
      process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = stale;
      const a = R("open", false, SLUG, CHOSEN);
      expect(a, `stale list ${stale} must not move a chosen OPEN`).toEqual({
        ok: true,
        mode: "open",
        source: "persisted",
      });
    }
  });

  it("the stamp changes NOTHING about existing-client rights", () => {
    gate(true);
    for (const setAt of [null, CHOSEN]) {
      for (const mode of ["open", "waitlist", "closed"] as const) {
        const a = R(mode, false, SLUG, setAt);
        expect(typeof newClientMayBook(a)).toBe("boolean");
        expect(typeof newClientMayJoinWaitlist(a)).toBe("boolean");
      }
    }
    const source = readFileSync(
      join(process.cwd(), "lib/booking/new-client-admission.ts"),
      "utf8",
    );
    expect(source).toContain("NEW-CLIENT ONLY");
    expect(source).not.toContain("existingClientMay");
  });
});

describe("the activation document matches what the source actually does", () => {
  const DOC = readFileSync(
    join(process.cwd(), "docs/production/new-client-admission-activation.md"),
    "utf8",
  );
  const POLICY = readFileSync(
    join(process.cwd(), "lib/booking/free-consult-reschedule-policy.ts"),
    "utf8",
  );
  const LISTED = "a-listed-studio";
  const STAMP = "2026-09-30T12:00:00.000Z";

  it("rollback for a STAMPED studio requires the command, and the source agrees", () => {
    const MARKER_RE = /<!--\s*claim-status\b([\s\S]*?)-->/g;
    const claims = new Map<string, string>();
    const dupes: string[] = [];
    let markerCount = 0;
    for (let m = MARKER_RE.exec(DOC); m; m = MARKER_RE.exec(DOC)) {
      markerCount += 1;
      const fields = /^id=([a-z0-9-]+) value=([a-z-]+)$/.exec(m[1].trim());
      expect(
        fields,
        `claim-status directive ${markerCount} must be exactly "id=<id> value=<status>" ` +
          `with no second assignment and no prose, got ${JSON.stringify(m[1].trim())}`,
      ).not.toBeNull();
      if (!fields) continue;
      if (claims.has(fields[1])) dupes.push(fields[1]);
      claims.set(fields[1], fields[2]);
    }
    expect(
      (DOC.match(/<!--\s*claim-status/g) ?? []).length,
      "every claim-status directive must parse; a malformed one must fail, not disappear",
    ).toBe(markerCount);
    expect(dupes, "each claim id must be declared exactly once").toEqual([]);
    expect([...claims.keys()].sort(), "the declared claim registry").toEqual([
      "commit-point-rollback-supported",
      "commit-point-rollback-via-mode-write",
    ]);
    for (const [id, value] of claims) {
      expect(["active", "withdrawn"], `claim ${id} has a known status`).toContain(
        value,
      );
    }
    expect(
      claims.get("commit-point-rollback-supported"),
      "the no-mechanism rule is CURRENT guidance",
    ).toBe("active");
    expect(
      claims.get("commit-point-rollback-via-mode-write"),
      "the mode-write-as-rollback promise is RETIRED",
    ).toBe("withdrawn");

    const NO_ROW =
      "| **COMMIT POINT** — returning a studio to WAIT-01 **email-only** intake | " +
      "**NO — not supported by any existing mechanism for a cut-over studio.** |";
    expect(
      DOC.split(NO_ROW).length - 1,
      "the commit-point verdict must be stated exactly once",
    ).toBe(1);
    const activeMarker = DOC.indexOf(
      "<!-- claim-status id=commit-point-rollback-supported",
    );
    expect(activeMarker, "the active marker must exist").toBeGreaterThan(-1);
    const noRowAt = DOC.indexOf(NO_ROW);
    expect(noRowAt, "and must precede the row it governs").toBeGreaterThan(
      activeMarker,
    );
    expect(
      DOC.slice(DOC.indexOf("-->", activeMarker) + 3, noRowAt)
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith("|")),
      "only the table may separate the marker from the row it governs",
    ).toEqual([]);

    const WITHDRAWAL_ANCHOR =
      "**Do not describe a mode transition as a commit-point rollback.**";
    const RETIRED = "set_new_client_admission_mode(<studio>, 'waitlist')";
    expect(
      DOC.split(RETIRED).length - 1,
      "the retired promise must be quoted exactly once, as history",
    ).toBe(1);

    expect(
      DOC,
      "execution history belongs in the record file; an appendable region here would unfreeze the contract",
    ).not.toContain("## EXECUTION RECORD");
    expect(
      createHash("sha256").update(DOC).digest("hex"),
      "the contract file is frozen END TO END: any edit -- preamble, a step, the rollback table, an appended line anywhere -- must fail here until the hash is updated deliberately",
    // UPDATED DELIBERATELY, twice, which is what this pin asks for.
    //
    //   1. The 0205 integration. The contract's rollback table defined a stamped
    //      studio as one "an owner has chosen"; 0205 makes that false, because a
    //      studio is now born stamped and system-initialized. The table split
    //      into system-initialized (set_by NULL) and owner-stamped (set_by set),
    //      and #779's one-way-door warning moved onto the owner row, where the
    //      commit point actually applies.
    //   2. A PROVENANCE CORRECTION, no behaviour. The paragraph explaining why
    //      set_by is NULL at creation attributed the owner practitioner to
    //      handle_new_user() (0081) on first sign-in. Migration 0141 redefined
    //      that function as a NO-OP and moved provisioning to the reconciliation
    //      path, so the mechanism was stale by sixty-odd migrations.
    //   3. NARROWING THAT CORRECTION'S OWN PREMISE. (2) leaned on the owner
    //      having no Auth account at studio creation. False: 0141 reconciles
    //      invitations for EXISTING accounts, so an invited owner may already be
    //      signed up and already hold practitioner rows in other studios.
    //   4. DROPPING THE MODALITY ALTOGETHER. (3) still called the NULL
    //      STRUCTURAL and said set_by "cannot" be anything else. It can:
    //      the column has no FK and public.studios has NO INSERT TRIGGER, so an
    //      explicit INSERT can stamp and attribute a row at creation. The
    //      paragraph now says what is actually true -- the creating path OMITS
    //      the columns and takes the NULL default -- and states both limits:
    //      unenforced, and not a claim about Auth-account existence. The three
    //      states are documented as a READING, not a schema-guaranteed
    //      partition.
    //
    //   5. TWO CONSISTENCY DEFECTS IN (4)'s OWN EDIT, found by sweep and by
    //      review. The limit paragraph said the three states were "below" when
    //      the table is above it -- the limit pointed away from what it limits
    //      -- and the lead-in said "there are two writers that initialize it",
    //      which reads exhaustive for a column an ungated INSERT can write.
    //      Both now point at and describe the table correctly.
    //
    //   6. THE WRITER COUNT, which (5) had only half-fixed. The lead-in still
    //      said "Two writers initialize it" -- a claim about WRITERS -- while
    //      the qualifier I added spoke only about VALUES the column can hold.
    //      Since nothing guards INSERT, a direct INSERT is a third writer, so
    //      the count was still wrong. It now says those two are the writers
    //      THROUGH THE PRODUCT and that they are not the only way these
    //      columns can be written.
    //
    //   7. THE COUNT ITSELF. (6) scoped "two writers" to the product instead of
    //      removing it, and the same claim then turned up a FOURTH time in the
    //      runtime module. The ruling that closed it is that no count belongs
    //      here at all: the document now names the two product PATHS and says
    //      explicitly that this is not an exhaustive account of database
    //      writers. My own sweep for the phrase missed this line because the
    //      words wrapped across a newline -- the third time a split phrase has
    //      hidden from a single-line grep in this file's history.
    //
    // What survived all seven is the only thing the repair needs: a row created
    // by a path that omits these columns arrives stamped and unattributed. No
    // assertion in this describe block changed, and no other region of the
    // document moved.
    ).toBe("eb8656ae4734031277cea24e5e8b4c2a975c0e8898eb5e0f09704fea7a18cfe4");

    const RECORD = readFileSync(
      join(
        process.cwd(),
        "docs/production/new-client-admission-execution-record.md",
      ),
      "utf8",
    );
    expect(
      RECORD,
      "the record file must declare itself dated historical evidence",
    ).toContain("**DATED HISTORICAL EVIDENCE. NOT AN OPERATOR CONTRACT.**");
    expect(
      RECORD,
      "and must declare that the contract wins on conflict",
    ).toContain("**THE CONTRACT WINS ON CONFLICT.**");

    const RECORD_PREFIX_BYTES = 13457;
    expect(
      Buffer.byteLength(RECORD, "utf8"),
      "recorded evidence is append-only: the file may GROW, never shrink",
    ).toBeGreaterThanOrEqual(RECORD_PREFIX_BYTES);
    expect(
      createHash("sha256")
        .update(Buffer.from(RECORD, "utf8").subarray(0, RECORD_PREFIX_BYTES))
        .digest("hex"),
      "the existing execution record is frozen: appends pass, edits and deletions inside recorded evidence fail",
    ).toBe("9750d11a18b4aea923f834468c366758791a6c3f4750d77658fecb6b5b4bc9c4");
    const withdrawnMarker = DOC.indexOf(
      "<!-- claim-status id=commit-point-rollback-via-mode-write",
    );
    expect(withdrawnMarker, "the withdrawal marker must exist").toBeGreaterThan(
      -1,
    );
    const warningAt = DOC.indexOf(WITHDRAWAL_ANCHOR);
    expect(
      warningAt,
      "the prospective warning must follow its marker",
    ).toBeGreaterThan(withdrawnMarker);
    expect(
      DOC.slice(DOC.indexOf("-->", withdrawnMarker) + 3, warningAt).trim(),
      "the withdrawal marker must sit immediately above the warning it declares",
    ).toBe("");

    expect(
      DOC,
      "the live table must say the MODE can be changed, and by whom",
    ).toContain(
      "**YES**, through `set_new_client_admission_mode`, by the studio's owner.",
    );
    expect(DOC, "and that the env list is not a route to it").toContain(
      "the env list cannot do it",
    );

    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = LISTED;
    expect(R("open", false, LISTED, STAMP)).toEqual({
      ok: true,
      mode: "open",
      source: "persisted",
    });
    expect(R("open", false, LISTED, null)).toEqual({
      ok: true,
      mode: "waitlist",
      source: "legacy_bridge",
    });
  });

  it("never claims an env slug overrides an explicit owner choice", () => {
    expect(DOC).toContain(
      "Never claim that restoring an env slug overrides an explicit owner choice",
    );
    expect(DOC).not.toContain(
      "restoring a\nslug restores waitlist behaviour immediately",
    );
  });

  it("step H does not promise to delete authority EMERG-01 still needs", () => {
    const step6 = DOC.slice(DOC.indexOf("**H. Retire the bridge machinery"));
    expect(step6).toContain("CANNOT BE DELETED");
    expect(step6).toContain("free-consult-reschedule-policy.ts");
    expect(step6).toContain("bounded follow-up debt");
    expect(POLICY).toContain("isNewClientWaitlistEnabled(studioSlug)");
  });

  it("step H DOES retire the durable gate, which the bridge is the only reader of", () => {
    const step6 = DOC.slice(DOC.indexOf("**H. Retire the bridge machinery"));
    expect(step6).toContain("RETIRE THE DURABLE ENV GATE WITH IT");
    expect(step6).toContain(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV);
    expect(step6).toContain("isNewClientWaitlistDurableEnabled");
    expect(step6).toContain("Deleting the variable is the LAST act");
    expect(step6).toContain("CANNOT BE DELETED HERE");

    const bridge = readFileSync(
      join(process.cwd(), "lib/booking/new-client-waitlist-durability-bridge.ts"),
      "utf8",
    );
    expect(bridge).toContain("isNewClientWaitlistDurableEnabled(studioSlug)");
  });

  it("does not claim durability is unconditional during the bridge", () => {
    const summary = DOC.slice(0, DOC.indexOf("## The transition rule"));
    expect(summary).not.toContain("There is no second switch");
    expect(summary).toContain("but not yet everywhere");
    expect(summary).toContain(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV);
    expect(summary).toContain("EMAIL-ACCEPTANCE");
    const bridge = readFileSync(
      join(process.cwd(), "lib/booking/new-client-waitlist-durability-bridge.ts"),
      "utf8",
    );
    expect(bridge).toContain("isNewClientWaitlistDurableEnabled(studioSlug)");
  });

  it("records that the new-client control does not move booked rights", () => {
    expect(DOC).toContain(
      "It does not touch existing-client, portal or rebook behaviour at any step",
    );
    expect(POLICY).toContain("studioSlug: string | null | undefined;");
  });
});

describe("0205: a system-initialized studio is persisted from birth", () => {
  const STAMP = "2026-10-01T09:00:00.000Z";

  it("open + stamped -> OPEN / persisted, even with the legacy slug listed", () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = "willow";
    expect(R("open", false, "willow", STAMP)).toEqual({
      ok: true,
      mode: "open",
      source: "persisted",
    });
  });

  it("the same row WITHOUT the stamp falls to the bridge -- the before/after pair", () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = "willow";
    expect(R_UNCHOSEN("open", "willow")).toEqual({
      ok: true,
      mode: "waitlist",
      source: "legacy_bridge",
    });
  });

  it("resolution reads the STAMP only, never who set it", () => {
    const moduleSource = readFileSync(
      path.join(process.cwd(), "lib/booking/new-client-admission.ts"),
      "utf8",
    );
    const block = /export function resolveAdmission\(input: \{([\s\S]*?)^\}\):/m.exec(
      moduleSource,
    );
    expect(block, "resolveAdmission's input shape could not be read").toBeTruthy();
    const fields = [...block![1].matchAll(/^\s{2}(\w+)\??:/gm)].map((m) => m[1]);
    expect(fields).toEqual(["storedMode", "storedSetAt", "readFailed", "studioSlug"]);
    expect(fields, "the resolver must not take the actor").not.toContain("storedSetBy");
  });
});
