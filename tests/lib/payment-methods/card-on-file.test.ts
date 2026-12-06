import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  getCardOnFileStatuses,
  loadCardOnFileForStudio,
  resolveCardOnFileStatus,
  shouldOfferPortalLink,
  studioOffersCardOnFile,
} from "@/lib/payment-methods/card-on-file";

const h = vi.hoisted(() => ({
  livemode: false,
  rows: [] as Array<Record<string, unknown>>,
  error: null as unknown,
  calls: [] as Array<{ table: string; selected: string }>,
  capability: { ok: true, enabled: false } as
    | { ok: true; enabled: boolean }
    | { ok: false },
  templateCalls: 0,
  throwOnAdmin: false,
}));

vi.mock("@/lib/consent/queries", () => ({
  getCardAuthorizationCapability: async () => {
    h.templateCalls += 1;
    return h.capability;
  },
}));

vi.mock("@/lib/stripe/server", () => ({
  inferStripeLivemode: () => h.livemode,
}));

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    if (h.throwOnAdmin) throw new Error("SUPABASE_SERVICE_ROLE_KEY not set");
    return {
    from: (table: string) => {
      const eqs: Array<[string, unknown]> = [];
      const ins: Array<[string, readonly unknown[]]> = [];
      const q: Record<string, unknown> = {};
      q.select = (selected: string) => {
        h.calls.push({ table, selected });
        return q;
      };
      q.eq = (col: string, val: unknown) => {
        eqs.push([col, val]);
        return q;
      };
      q.in = (col: string, vals: readonly unknown[]) => {
        ins.push([col, vals]);
        return q;
      };
      q.then = (resolve: (v: { data: unknown; error: unknown }) => unknown) => {
        if (h.error) return resolve({ data: null, error: h.error });
        return resolve({
          data: h.rows.filter(
            (r) =>
              eqs.every(([c, v]) => r[c] === v) &&
              ins.every(([c, vs]) => vs.includes(r[c])),
          ),
          error: null,
        });
      };
      return q;
    },
    };
  },
}));

const STUDIO = "studio-1";
const OTHER_STUDIO = "studio-2";
const CLIENT_A = "client-a";
const CLIENT_B = "client-b";

type Card = {
  client_id: string;
  studio_id?: string;
  stripe_livemode?: boolean;
  status?: string;
};

function scenario(cards: ReadonlyArray<Card>, deploymentLivemode = false) {
  h.livemode = deploymentLivemode;
  h.error = null;
  h.calls = [];
  h.rows = cards.map((c) => ({
    client_id: c.client_id,
    studio_id: c.studio_id ?? STUDIO,
    stripe_livemode: c.stripe_livemode ?? false,
    status: c.status ?? "active",
  }));
}

async function statusFor(clientId: string, clientIds = [CLIENT_A, CLIENT_B]) {
  const load = await getCardOnFileStatuses(STUDIO, clientIds);
  return resolveCardOnFileStatus(load, clientId);
}

beforeEach(() => {
  scenario([]);
  h.capability = { ok: true, enabled: false };
  h.templateCalls = 0;
});

const cardQueries = () =>
  h.calls.filter((c) => c.table === "client_payment_methods").length;

describe("CARD YES — a trusted active card in the CURRENT mode", () => {
  it("an active, current-mode, same-studio card reads card_on_file", async () => {
    scenario([{ client_id: CLIENT_A }]);
    expect(await statusFor(CLIENT_A)).toBe("card_on_file");
  });
});

describe("CARD NO — a SUCCESSFUL query with no active card", () => {
  it("no rows at all → no_card", async () => {
    scenario([]);
    expect(await statusFor(CLIENT_A)).toBe("no_card");
  });

  it("a client without a card is no_card even when another client has one", async () => {
    scenario([{ client_id: CLIENT_A }]);
    expect(await statusFor(CLIENT_B)).toBe("no_card");
  });

  it("a REMOVED card is not a card on file", async () => {
    scenario([{ client_id: CLIENT_A, status: "removed" }]);
    expect(await statusFor(CLIENT_A)).toBe("no_card");
  });
});

describe("WRONG STRIPE MODE must never read as a card on file", () => {
  it("a TEST card while the deployment runs LIVE does not count", async () => {
    scenario([{ client_id: CLIENT_A, stripe_livemode: false }], true);
    expect(await statusFor(CLIENT_A)).not.toBe("card_on_file");
    expect(await statusFor(CLIENT_A)).toBe("no_card");
  });

  it("a LIVE card while the deployment runs TEST does not count", async () => {
    scenario([{ client_id: CLIENT_A, stripe_livemode: true }], false);
    expect(await statusFor(CLIENT_A)).not.toBe("card_on_file");
    expect(await statusFor(CLIENT_A)).toBe("no_card");
  });

  it("the SAME client's current-mode card still counts alongside a stale-mode one", async () => {
    scenario(
      [
        { client_id: CLIENT_A, stripe_livemode: false },
        { client_id: CLIENT_A, stripe_livemode: true },
      ],
      true,
    );
    expect(await statusFor(CLIENT_A)).toBe("card_on_file");
  });
});

describe("CROSS-STUDIO — another studio's card is not this studio's fact", () => {
  it("a card belonging to a different studio never counts", async () => {
    scenario([{ client_id: CLIENT_A, studio_id: OTHER_STUDIO }]);
    expect(await statusFor(CLIENT_A)).toBe("no_card");
  });

  it("only the requested client ids are ever asked for", async () => {
    scenario([{ client_id: "client-not-today" }]);
    const load = await getCardOnFileStatuses(STUDIO, [CLIENT_A]);
    expect(load.ok && load.clientsWithActiveCard.size).toBe(0);
  });
});

describe("READ ERROR is UNAVAILABLE — it is never 'No card'", () => {
  it("a failed query yields unavailable for every client in the batch", async () => {
    scenario([{ client_id: CLIENT_A }]);
    h.error = { code: "42501", message: "permission denied" };
    const load = await getCardOnFileStatuses(STUDIO, [CLIENT_A, CLIENT_B]);
    expect(load.ok).toBe(false);
    for (const c of [CLIENT_A, CLIENT_B]) {
      const status = resolveCardOnFileStatus(load, c);
      expect(status).toBe("unavailable");
      expect(status).not.toBe("no_card");
    }
  });

  it("the failure is not silently swallowed into an empty answer", async () => {
    scenario([]);
    h.error = { code: "PGRST301", message: "JWT expired" };
    const load = await getCardOnFileStatuses(STUDIO, [CLIENT_A]);
    expect(load).toEqual({ ok: false });
  });
});

describe("ONE CLIENT / TWO APPOINTMENTS — no N+1", () => {
  it("duplicate client ids collapse to ONE bounded query serving both rows", async () => {
    scenario([{ client_id: CLIENT_A }]);
    const load = await getCardOnFileStatuses(STUDIO, [
      CLIENT_A,
      CLIENT_A,
      CLIENT_B,
    ]);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].table).toBe("client_payment_methods");
    expect(resolveCardOnFileStatus(load, CLIENT_A)).toBe("card_on_file");
    expect(resolveCardOnFileStatus(load, CLIENT_B)).toBe("no_card");
  });

  it("an empty day issues NO query at all", async () => {
    scenario([]);
    const load = await getCardOnFileStatuses(STUDIO, []);
    expect(h.calls).toHaveLength(0);
    expect(load).toEqual({ ok: true, clientsWithActiveCard: new Set() });
  });
});

describe("the loader reads a yes/no and nothing more", () => {
  const SRC = readFileSync(
    path.join(process.cwd(), "lib/payment-methods/card-on-file.ts"),
    "utf8",
  )
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

  it("selects ONLY client_id — no Stripe identifier can reach the UI", async () => {
    scenario([{ client_id: CLIENT_A }]);
    await getCardOnFileStatuses(STUDIO, [CLIENT_A]);
    expect(h.calls[0].selected).toBe("client_id");
    for (const col of [
      "stripe_customer_id",
      "stripe_payment_method_id",
      "stripe_setup_intent_id",
      "stripe_account_id",
    ]) {
      expect(SRC).not.toContain(col);
    }
  });

  it("exactly one table, one .in(), and all four predicates", () => {
    expect((SRC.match(/from\("/g) ?? []).length).toBe(1);
    expect((SRC.match(/\.in\(/g) ?? []).length).toBe(1);
    expect(SRC).toMatch(/createAdminClient\(\)/);
    expect(SRC).toMatch(/\.eq\("studio_id", studioId\)/);
    expect(SRC).toMatch(/\.eq\("stripe_livemode", inferStripeLivemode\(\)\)/);
    expect(SRC).toMatch(/\.eq\("status", "active"\)/);
  });
});

describe("shouldOfferPortalLink — only a TRUSTED absence earns a nudge", () => {
  it("no_card offers it", () => {
    expect(shouldOfferPortalLink("no_card")).toBe(true);
  });
  it("card_on_file does NOT — the client already did it", () => {
    expect(shouldOfferPortalLink("card_on_file")).toBe(false);
  });
  it("unavailable does NOT — we do not know the card is missing", () => {
    expect(shouldOfferPortalLink("unavailable")).toBe(false);
  });
});

describe("studio capability decides whether the card question is asked at all", () => {
  it("a studio WITH a card route is PRESENT", async () => {
    h.capability = { ok: true, enabled: true };
    expect(await studioOffersCardOnFile(STUDIO)).toEqual({ ok: true, enabled: true });
  });

  it("a studio WITHOUT one is authoritatively ABSENT", async () => {
    h.capability = { ok: true, enabled: false };
    expect(await studioOffersCardOnFile(STUDIO)).toEqual({ ok: true, enabled: false });
  });

  it("capability ABSENT ⇒ ZERO card-status queries and no claim to render", async () => {
    h.capability = { ok: true, enabled: false };
    const load = await loadCardOnFileForStudio(STUDIO, [CLIENT_A, CLIENT_B]);
    expect(load, "no route ⇒ no question ⇒ nothing to render").toBeNull();
    expect(cardQueries(), "the card table must not be touched").toBe(0);
  });

  it("an EMPTY DAY costs zero card queries and never even asks capability", async () => {
    h.capability = { ok: true, enabled: true };
    expect(await loadCardOnFileForStudio(STUDIO, [])).toBeNull();
    expect(cardQueries()).toBe(0);
    expect(h.templateCalls).toBe(0);
  });

  it("capability PRESENT ⇒ EXACTLY ONE bounded card read, dedup preserved", async () => {
    h.capability = { ok: true, enabled: true };
    scenario([{ client_id: CLIENT_A }]);
    const load = await loadCardOnFileForStudio(STUDIO, [CLIENT_A, CLIENT_B, CLIENT_A]);
    expect(load?.ok).toBe(true);
    expect(cardQueries()).toBe(1);
  });
});

describe("null is the ABSENCE of a question, not a fourth answer", () => {
  it("a null load makes no claim about any client", () => {
    expect(resolveCardOnFileStatus(null, CLIENT_A)).toBeNull();
  });

  it("null is NOT 'unavailable' — the two mean different things", () => {
    expect(resolveCardOnFileStatus(null, CLIENT_A)).not.toBe("unavailable");
    expect(resolveCardOnFileStatus({ ok: false }, CLIENT_A)).toBe("unavailable");
  });

  it("a null status never earns a portal-link nudge", () => {
    expect(shouldOfferPortalLink(null)).toBe(false);
  });
});

describe("a service-role construction failure degrades, it does not crash", () => {
  it("a THROWN admin client yields unavailable, not an escaping exception", async () => {
    h.throwOnAdmin = true;
    const load = await getCardOnFileStatuses(STUDIO, [CLIENT_A]);
    expect(load.ok, "the module promises a failed read degrades").toBe(false);
    expect(resolveCardOnFileStatus(load, CLIENT_A)).toBe("unavailable");
  });
});

describe("capability UNKNOWN resolves to unavailable, never to absent", () => {
  it("a failed capability read returns the honest failure shape, NOT null", async () => {
    h.capability = { ok: false };
    const load = await loadCardOnFileForStudio(STUDIO, [CLIENT_A, CLIENT_B]);
    expect(load, "unknown must not be spoken as 'no route'").not.toBeNull();
    expect(load).toEqual({ ok: false });
  });

  it("every row then reads 'unavailable' — never 'no card', never a claim", async () => {
    h.capability = { ok: false };
    const load = await loadCardOnFileForStudio(STUDIO, [CLIENT_A, CLIENT_B]);
    for (const c of [CLIENT_A, CLIENT_B]) {
      expect(resolveCardOnFileStatus(load, c)).toBe("unavailable");
    }
  });

  it("and offers NO portal-link nudge, because the absence was never established", async () => {
    h.capability = { ok: false };
    const load = await loadCardOnFileForStudio(STUDIO, [CLIENT_A]);
    expect(shouldOfferPortalLink(resolveCardOnFileStatus(load, CLIENT_A))).toBe(false);
  });

  it("an unknown capability buys ZERO card-status queries", async () => {
    h.capability = { ok: false };
    await loadCardOnFileForStudio(STUDIO, [CLIENT_A, CLIENT_B]);
    expect(cardQueries()).toBe(0);
  });

  it("ABSENT and UNKNOWN are different answers, and render differently", async () => {
    h.capability = { ok: true, enabled: false };
    const absent = await loadCardOnFileForStudio(STUDIO, [CLIENT_A]);
    h.capability = { ok: false };
    const unknown = await loadCardOnFileForStudio(STUDIO, [CLIENT_A]);

    expect(absent).toBeNull();
    expect(unknown).toEqual({ ok: false });
    expect(resolveCardOnFileStatus(absent, CLIENT_A)).toBeNull();
    expect(resolveCardOnFileStatus(unknown, CLIENT_A)).toBe("unavailable");
  });
});
