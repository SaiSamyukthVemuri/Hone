import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const DIR = "lib/waitlist/mobile-verification";

const PROVIDER_DIR_FILES = readdirSync(path.join(ROOT, DIR))
  .filter((f) => f.endsWith(".ts"))
  .sort()
  .map((f) => `${DIR}/${f}`);

const MODULE_FILES: readonly string[] = [
  ...PROVIDER_DIR_FILES,
  "lib/waitlist/mobile-verification-server.ts",
  "lib/waitlist/mobile-verification-flow.ts",
  "lib/waitlist/profile-completion-server.ts",
];

function commentsOf(src: string): string {
  const out: string[] = [];
  for (const line of src.split("\n")) {
    const m = line.match(/^\s*(?:\/\/|\*|\/\*\*?)\s?(.*)$/);
    if (m) out.push(m[1]);
  }
  return out.join("\n");
}

function codeOf(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
}

function claimSentences(src: string): string[] {
  return commentsOf(src)
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

describe("the resolver's default is fail-closed, in code", () => {
  const SRC = read(`${DIR}/index.ts`);

  it("resolveMobileVerificationProvider returns the fail-closed provider", () => {
    const body = SRC.slice(SRC.indexOf("export function resolveMobileVerificationProvider"));
    const upToBrace = body.slice(0, body.indexOf("\n}"));
    expect(upToBrace, "the default resolver must not return the fake").not.toMatch(
      /return\s+fake\b/,
    );
    expect(upToBrace).toMatch(/return\s+failClosed\b/);
  });

  it("the fake is never the fallback of a conditional in the resolver", () => {
    const body = SRC.slice(SRC.indexOf("export function resolveMobileVerificationProvider"));
    const upToBrace = body.slice(0, body.indexOf("\n}"));
    expect(upToBrace, "`armed ? real : fake` recreates the bypass").not.toMatch(
      /\?[\s\S]*:\s*fake\b/,
    );
    expect(upToBrace).not.toMatch(/\|\|\s*fake\b/);
    expect(upToBrace).not.toMatch(/\?\?\s*fake\b/);
  });

  it("the fake is only ever handed out by the explicitly named accessor", () => {
    const returnsFake = [...SRC.matchAll(/return\s+fake\b/g)];
    expect(returnsFake).toHaveLength(1);
    const before = SRC.slice(0, returnsFake[0].index ?? 0);
    expect(
      before.slice(-260),
      "the one `return fake` must be inside fakeMobileVerificationProvider",
    ).toMatch(/export function fakeMobileVerificationProvider/);
  });
});

const HISTORICAL_MARKER = "[historical]";

function excused(line: string): boolean {
  return line.includes(HISTORICAL_MARKER);
}

describe("no file in this boundary CLAIMS the fake is the default", () => {

  it("the hand-written list covers every file in the provider directory", () => {
    for (const f of PROVIDER_DIR_FILES) {
      expect(MODULE_FILES, `${f} is not scanned`).toContain(f);
    }
    expect(PROVIDER_DIR_FILES.length, "the provider directory looks empty").toBeGreaterThanOrEqual(
      4,
    );
  });

  it("NEGATIVE CONTROL: no sentence structure can excuse a present-tense claim", () => {
    for (const stale of [
      "The fake is the default when the real adapter was not enabled.",
      "The real adapter is not configured and fake is the default",
      "An earlier revision used failClosed, but the fake is the default",
      "The fake is the default; none of this was changed.",
      "Because the adapter was never armed, the fake is the default.",
      "It used to be fail-closed, however the fake is the default now.",
    ]) {
      expect(excused(stale), `wrongly excused: ${stale}`).toBe(false);
    }
    expect(excused("[historical] an earlier revision had the fake is the default")).toBe(true);
    expect(
      excused("an earlier revision had the fake is the default"),
      "prose alone must not excuse",
    ).toBe(false);
  });
  const BANNED: ReadonlyArray<readonly [RegExp, string]> = [
    [/fake is the default/i, "asserts the fake is the default"],
    [/\bit is the default\b/i, "asserts the fake is the default ('it is the default')"],
    [/default(?:s)?\s+(?:is|to)\s+the\s+fake/i, "says the default is/defaults to the fake"],
    [/fake[- ]by[- ]default/i, "says fake-by-default"],
  ];

  for (const rel of MODULE_FILES) {
    it(`${rel.split("/").pop()} makes no stale fake-default claim`, () => {
      const lines = commentsOf(read(rel)).split("\n").map((l) => l.replace(/\s+/g, " ").trim());
      const sentences = claimSentences(read(rel));
      for (const [re, why] of BANNED) {
        const offending = [
          ...lines.filter((x) => re.test(x) && !excused(x)),
          ...sentences.filter((x) => re.test(x) && !lines.some((l) => re.test(l))),
        ];
        expect(offending, `${rel} ${why}: ${offending.join(" / ")}`).toEqual([]);
      }
    });
  }
});

describe("the documented outage rule is the rule both paths follow", () => {
  const SRC = read("lib/waitlist/mobile-verification-server.ts");

  it("neither entry point ends in a catch-all that reports not_proved", () => {
    expect(
      codeOf(SRC),
      "a catch-all `!== approved` misreports unknown outcomes",
    ).not.toMatch(/!==\s*"approved"[\s\S]{0,80}not_proved/);
  });

  it("both switches map an unknown outcome to unavailable", () => {
    const defaults = [...codeOf(SRC).matchAll(/default:[\s\S]{0,260}?return\s*\{[^}]*\}/g)].map(
      (m) => m[0],
    );
    expect(defaults.length, "every switch on a provider or command result needs a default").toBeGreaterThanOrEqual(3);
    for (const d of defaults) {
      expect(d, `a default branch does not fail to an outage: ${d.slice(-90)}`).toMatch(
        /code:\s*"unavailable"/,
      );
    }
  });
});

describe("the fake's approving code cannot reach the promotion path", () => {
  it("the server module never references the fake or its code", () => {
    const SRC = read("lib/waitlist/mobile-verification-server.ts");
    expect(SRC).not.toMatch(/FAKE_VERIFICATION_CODE/);
    expect(SRC).not.toMatch(/FakeMobileVerificationProvider/);
  });

  it("the fail-closed provider can return no approval at all", () => {
    const SRC = read(`${DIR}/fail-closed-provider.ts`);
    const code = SRC.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
    expect(code).not.toMatch(/"approved"/);
    expect(code).not.toMatch(/"started"/);
    expect([...code.matchAll(/return\s+"unavailable"/g)]).toHaveLength(2);
  });
});

const ADAPTER = `${DIR}/twilio-verify-provider.ts`;
const FLOW = "lib/waitlist/mobile-verification-flow.ts";

describe("the live path is reachable only through the flag", () => {
  const SRC = read(`${DIR}/index.ts`);

  it("the resolver's armed branch is guarded by liveMobileVerificationArmed", () => {
    const body = SRC.slice(SRC.indexOf("export function resolveMobileVerificationProvider"));
    const upToBrace = body.slice(0, body.indexOf("\n}"));
    const guard = upToBrace.indexOf("liveMobileVerificationArmed");
    const failClosedReturn = upToBrace.indexOf("return failClosed");
    const realReturn = upToBrace.indexOf("return twilioVerify");
    expect(guard, "the armed branch is not gated by the arming predicate").toBeGreaterThan(-1);
    expect(failClosedReturn).toBeGreaterThan(guard);
    expect(realReturn, "the real adapter is returned before the fail-closed guard").toBeGreaterThan(
      failClosedReturn,
    );
  });

  it("all four configuration inputs are required by the ONE shared predicate", () => {
    const ARMING = read(`${DIR}/arming.ts`);
    const body = ARMING.slice(ARMING.indexOf("export function liveMobileVerificationArmed"));
    const upToBrace = body.slice(0, body.indexOf("\n}"));
    for (const needle of [
      "REAL_PROVIDER_FLAG",
      "TWILIO_ACCOUNT_SID",
      "TWILIO_AUTH_TOKEN",
      "VERIFY_SERVICE_SID",
    ]) {
      expect(upToBrace, `${needle} is not required to arm`).toContain(needle);
    }
    expect(upToBrace).not.toMatch(/\|\|/);
    const definers: string[] = [];
    for (const f of PROVIDER_DIR_FILES) {
      if (/export function liveMobileVerificationArmed/.test(read(f))) definers.push(f);
    }
    expect(definers).toEqual([`${DIR}/arming.ts`]);
  });

  it("THE ADAPTER RE-CHECKS THE PREDICATE ITSELF, on every call", () => {
    const CODE = codeOf(read(ADAPTER));
    expect(CODE, "the adapter does not consult the arming predicate").toContain(
      "liveMobileVerificationArmed",
    );
    const cfg = CODE.slice(CODE.indexOf("function readConfig"));
    const body = cfg.slice(0, cfg.indexOf("\n}"));
    expect(body, "readConfig does not gate on the flag").toMatch(
      /if\s*\(\s*!liveMobileVerificationArmed\(\)\s*\)\s*return null/,
    );
    expect(body.indexOf("liveMobileVerificationArmed")).toBeLessThan(
      body.indexOf("process.env"),
    );
  });

  it("nothing but the resolver decides which provider to use", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      const { readdirSync, statSync } = require("node:fs") as typeof import("node:fs");
      for (const entry of readdirSync(path.join(ROOT, dir))) {
        if (entry === "node_modules" || entry === ".next" || entry.startsWith(".")) continue;
        const rel = `${dir}/${entry}`;
        if (statSync(path.join(ROOT, rel)).isDirectory()) {
          walk(rel);
          continue;
        }
        if (!/\.tsx?$/.test(entry)) continue;
        if (rel === `${DIR}/index.ts` || rel === ADAPTER) continue;
        if (/new TwilioVerifyProvider\s*\(/.test(codeOf(read(rel)))) offenders.push(rel);
      }
    };
    for (const top of ["app", "components", "lib"]) walk(top);
    expect(offenders, "a live provider is constructed outside the resolver").toEqual([]);
  });
});

describe("the rollback the code documents is the rollback that works", () => {
  it("the arming module states that rollback requires a redeploy", () => {
    const ARMING = commentsOf(read(`${DIR}/arming.ts`)).replace(/\s+/g, " ");
    expect(ARMING, "the redeploy requirement is not stated").toMatch(/redeploy/i);
    expect(ARMING, "the hosting model that causes it is not named").toMatch(/Vercel/i);
  });

  it("no file in the boundary claims a rollback needs no redeploy", () => {
    for (const rel of MODULE_FILES) {
      const lines = commentsOf(read(rel))
        .split("\n")
        .map((l) => l.replace(/\s+/g, " ").trim());
      const offending = lines.filter(
        (l) => /(needs?|requires?|without)\s+no\s+redeploy|no\s+redeploy\s+(is\s+)?(needed|required)/i.test(l) && !excused(l),
      );
      expect(offending, `${rel} claims a rollback needs no redeploy: ${offending.join(" / ")}`).toEqual(
        [],
      );
    }
  });
});

describe("the adapter cannot leak what it holds", () => {
  const SRC = read(ADAPTER);
  const CODE = codeOf(SRC);

  it("emits NO logs at all", () => {
    expect(CODE).not.toMatch(/console\./);
    expect(CODE).not.toMatch(/\blogger\b/);
    expect(CODE).not.toMatch(/captureException|Sentry/);
  });

  it("reads the Auth Token in exactly one place and never interpolates it into a message", () => {
    expect([...CODE.matchAll(/TWILIO_AUTH_TOKEN/g)]).toHaveLength(1);
    const interpolations = [...CODE.matchAll(/\$\{[^}]*authToken[^}]*\}/g)];
    expect(interpolations, "the token is interpolated somewhere unexpected").toHaveLength(1);
    const around = CODE.slice(
      Math.max(0, (interpolations[0].index ?? 0) - 120),
      (interpolations[0].index ?? 0) + 60,
    );
    expect(around, "the token's one interpolation is not the Basic header").toContain("Basic");
    expect(CODE).not.toMatch(/(Error|message|throw)[^\n]*authToken/);
  });

  it("never stringifies a provider response", () => {
    expect(CODE).not.toMatch(/JSON\.stringify\s*\(\s*(json|res|body)/);
    expect(CODE).not.toMatch(/String\s*\(\s*(json|res\.json)/);
  });

  it("every request is bounded by a timeout", () => {
    expect(CODE).toContain("AbortController");
    expect(CODE).toMatch(/setTimeout\(\s*\(\)\s*=>\s*controller\.abort\(\)/);
    expect(CODE).toMatch(/signal:\s*controller\.signal/);
    expect(CODE).toContain("clearTimeout");
  });

  it("reads its configuration per call, not at module load", () => {
    expect(CODE).not.toMatch(/^const\s+\w+\s*=\s*process\.env/m);
    expect(CODE).toMatch(/function readConfig/);
  });
});

describe("the adapter's approval is the only approval", () => {
  const CODE = codeOf(read(ADAPTER));

  it("`approved` is returned from exactly one place, in check", () => {
    const approvals = [...CODE.matchAll(/return\s+"approved"/g)];
    expect(approvals).toHaveLength(1);
    const checkAt = CODE.indexOf("async check(");
    expect(approvals[0].index, "an approval is returned outside check()").toBeGreaterThan(checkAt);
  });

  it("start has no path to an approval at all", () => {
    const start = CODE.slice(CODE.indexOf("async start("), CODE.indexOf("async check("));
    expect(start).not.toContain('"approved"');
  });

  it("an unrecognised provider status is never a rejection", () => {
    const defaults = [...CODE.matchAll(/default:[\s\S]{0,120}?return\s+"(\w+)"/g)].map(
      (m) => m[1],
    );
    expect(defaults.length).toBeGreaterThanOrEqual(1);
    for (const d of defaults) expect(d).toBe("unavailable");
  });
});

describe("the two operations keep separate code sets", () => {
  const CODE = codeOf(read(ADAPTER));

  it("no single shared rate-limit set exists", () => {
    expect(CODE, "a shared set invites the 60202 defect back").not.toMatch(
      /const RATE_LIMIT_CODES\b/,
    );
    expect(CODE).toMatch(/const START_RATE_LIMIT_CODES\b/);
    expect(CODE).toMatch(/const CHECK_RATE_LIMIT_CODES\b/);
  });

  it("the check path consults its TERMINAL codes before its window codes", () => {
    const check = CODE.slice(CODE.indexOf("async check("));
    const rejectAt = check.indexOf("CHECK_REJECTION_CODES");
    const limitAt = check.indexOf("CHECK_RATE_LIMIT_CODES");
    expect(rejectAt, "the check path does not consult terminal codes").toBeGreaterThan(-1);
    expect(limitAt).toBeGreaterThan(-1);
    expect(rejectAt, "window codes are consulted before terminal ones").toBeLessThan(limitAt);
  });

  it("THE CODE TABLE OUTRANKS EVERY STATUS-CLASS BRANCH, in both operations", () => {
    for (const [op, first] of [
      ["async start(", "START_RATE_LIMIT_CODES"],
      ["async check(", "CHECK_REJECTION_CODES"],
    ] as const) {
      const start = CODE.indexOf(op);
      const end = CODE.indexOf("\n  }", start);
      const body = CODE.slice(start, end === -1 ? undefined : end);
      const codeAt = body.indexOf(first);
      expect(codeAt, `${op} does not consult ${first}`).toBeGreaterThan(-1);
      for (const branch of [
        /res\.status === 429/,
        /res\.status === 401/,
        /res\.status >= 500/,
        /res\.status >= 400/,
      ]) {
        const m = body.match(branch);
        if (!m || m.index === undefined) continue;
        expect(
          codeAt,
          `${op}: ${branch} is tested before the error-code table, so it shadows it`,
        ).toBeLessThan(m.index);
      }
    }
  });

  it("no code appears in both a rejection set and a rate-limit set", () => {
    const setOf = (name: string): number[] => {
      const at = CODE.indexOf(`const ${name}`);
      if (at === -1) return [];
      const body = CODE.slice(at, CODE.indexOf("]", at));
      return [...body.matchAll(/\b(\d{5})\b/g)].map((m) => Number(m[1]));
    };
    const reject = new Set(setOf("CHECK_REJECTION_CODES"));
    for (const c of setOf("CHECK_RATE_LIMIT_CODES")) {
      expect(reject.has(c), `${c} is in both check sets`).toBe(false);
    }
    expect(reject.size, "the terminal set is empty, so the ordering proves nothing").toBeGreaterThan(0);
  });
});

describe("the promoting command still has exactly one caller", () => {
  it("mark_waitlist_mobile_verified has exactly ONE call site, not one file", () => {
    let callSites = 0;
    const offenders: string[] = [];
    const walk = (dir: string) => {
      const { readdirSync, statSync } = require("node:fs") as typeof import("node:fs");
      for (const entry of readdirSync(path.join(ROOT, dir))) {
        if (entry === "node_modules" || entry === ".next" || entry.startsWith(".")) continue;
        const rel = `${dir}/${entry}`;
        if (statSync(path.join(ROOT, rel)).isDirectory()) {
          walk(rel);
          continue;
        }
        if (!/\.tsx?$/.test(entry)) continue;
        const hits = [
          ...codeOf(read(rel)).matchAll(/rpc\(\s*["']mark_waitlist_mobile_verified["']/g),
        ];
        if (hits.length === 0) continue;
        callSites += hits.length;
        offenders.push(rel);
      }
    };
    for (const top of ["app", "components", "lib"]) walk(top);
    expect(offenders).toEqual(["lib/waitlist/mobile-verification-server.ts"]);
    expect(callSites, "the promoting command is invoked more than once").toBe(1);
  });
});

describe("the canonical limiter-order policy describes the order that ships", () => {
  const POLICY = read("lib/waitlist/delivery/policy.ts");
  const BLOCK = (() => {
    const at = POLICY.indexOf("WAIT B2b-2 — possession-proof attempt budgets");
    expect(at, "the B2b-2 budget block is gone").toBeGreaterThan(-1);
    return POLICY.slice(at, POLICY.indexOf("export const PROOF_REQUEST_LIMITS"));
  })();

  it("states the pre-resolution IP gate FIRST, then resolution, then the entry gate", () => {
    const flat = BLOCK.replace(/\s+/g, " ");
    const ip = flat.search(/PRE-RESOLUTION IP GATE/i);
    const resolution = flat.search(/authorization resolution/i);
    const entry = flat.search(/POST-RESOLUTION ENTRY GATE/i);
    for (const [n, i] of [["IP gate", ip], ["resolution", resolution], ["entry gate", entry]] as const) {
      expect(i, `the policy does not name the ${n}`).toBeGreaterThan(-1);
    }
    expect(ip, "the policy puts resolution before the IP gate").toBeLessThan(resolution);
    expect(resolution, "the policy puts the entry gate before resolution").toBeLessThan(entry);
  });

  it("does NOT claim the entry dimension is checked first", () => {
    const offending = BLOCK.split("\n")
      .map((l) => l.replace(/\s+/g, " ").trim())
      .filter((l) => /entry dimension is checked first|entry (?:gate|dimension)[^.]{0,30}\bfirst\b/i.test(l) && !excused(l));
    expect(
      offending,
      `the canonical policy claims the entry dimension is checked first: ${offending.join(" / ")}`,
    ).toEqual([]);
  });

  it("records the three properties the ordering depends on", () => {
    const flat = BLOCK.replace(/\s+/g, " ");
    expect(flat, "one-IP-charge-per-request is not stated").toMatch(/ONE REQUEST SPENDS ONE IP BUDGET/i);
    expect(flat, "server-resolved keying is not stated").toMatch(/SERVER-RESOLVED/i);
    expect(flat, "fail-open is not stated").toMatch(/fail-open/i);
    expect(flat, "the not-authorization caveat is not stated").toMatch(/NOT AUTHORIZATION/i);
  });
});

describe("the adapter states its precedence invariant ONCE, and correctly", () => {
  const COMMENTS = commentsOf(read(ADAPTER)).replace(/\s+/g, " ");

  it("says the error code outranks the status class", () => {
    expect(COMMENTS, "the correct precedence is not stated").toMatch(
      /recognized error code outranks the generic HTTP status class|error code outranks/i,
    );
  });

  it("does NOT still say the status class decides first", () => {
    const lines = commentsOf(read(ADAPTER))
      .split("\n")
      .map((l) => l.replace(/\s+/g, " ").trim());
    const offending = lines.filter(
      (l) => /(?:every branch|branches?)[^.]{0,40}decides? first on the HTTP status/i.test(l) && !excused(l),
    );
    expect(
      offending,
      `the adapter still claims the status class decides first: ${offending.join(" / ")}`,
    ).toEqual([]);
  });
});

describe("the authorized flow keeps its seam open and its surface narrow", () => {
  const SRC = read(FLOW);
  const CODE = codeOf(SRC);

  it("ships NO default resolver, so a surface must name its authorization", () => {
    expect(CODE).not.toMatch(/resolve\s*:\s*VerificationContextResolver\s*=/);
    expect(CODE).not.toMatch(/resolve\s*=\s*\w/);
  });

  it("accepts no phone number from a caller, at any entry point", () => {
    expect(CODE).not.toMatch(/e164/);
    const signatures = [...CODE.matchAll(/export async function \w+\(([\s\S]*?)\)\s*:/g)].map(
      (m) => m[1],
    );
    expect(signatures.length).toBe(2);
    for (const sig of signatures) {
      expect(sig, `a flow entry point accepts a phone: ${sig}`).not.toMatch(/phone/i);
      expect(sig).not.toMatch(/destination/i);
    }
  });

  it("emits no logs of its own", () => {
    expect(CODE).not.toMatch(/console\./);
  });

  it("the unresolved-context refusal has exactly one site, and is not_proved", () => {
    expect([...CODE.matchAll(/const UNRESOLVED_CONTEXT_REFUSAL/g)]).toHaveLength(1);
    const funnelAt = CODE.indexOf("function afterResolution");
    expect(funnelAt).toBeGreaterThan(-1);
    const funnel = CODE.slice(funnelAt, CODE.indexOf("\n}", funnelAt));
    expect(funnel, "the funnel does not use the constant").toContain("UNRESOLVED_CONTEXT_REFUSAL");
    const uses = [...CODE.matchAll(/code:\s*UNRESOLVED_CONTEXT_REFUSAL/g)];
    expect(uses, "the coarse refusal is constructed outside the funnel").toHaveLength(1);
    expect(CODE).toMatch(/UNRESOLVED_CONTEXT_REFUSAL:\s*VerificationRefusal\s*=\s*"not_proved"/);
    expect(
      CODE,
      "an unresolved context must not report an outage; that distinguishes it from a refusal",
    ).not.toMatch(/UNRESOLVED_CONTEXT_REFUSAL[^\n]*=\s*"unavailable"/);
  });

  it("EVERY return at or after resolution goes through the ONE funnel", () => {
    for (const fn of [
      "export async function runStartMobileVerification",
      "export async function runCheckMobileVerification",
    ]) {
      const at = CODE.indexOf(fn);
      expect(at, `${fn} is missing`).toBeGreaterThan(-1);
      const body = CODE.slice(at, CODE.indexOf("\n}", at));
      const resolveAt = body.indexOf("await resolve(");
      expect(resolveAt, `${fn} never resolves`).toBeGreaterThan(-1);
      const after = body.slice(resolveAt);
      const returns = [...after.matchAll(/return\s+[^;]+;/g)].map((m) =>
        m[0].replace(/\s+/g, " "),
      );
      expect(returns.length, `${fn} returns nothing after resolution`).toBeGreaterThan(0);
      for (const r of returns) {
        expect(
          r,
          `${fn} returns something other than the funnel after resolution: ${r}`,
        ).toMatch(/^return afterResolution\(/);
      }
    }
  });

  it("the funnel can only produce success or the coarse refusal", () => {
    const at = CODE.indexOf("function afterResolution");
    expect(at, "the funnel is gone").toBeGreaterThan(-1);
    const body = CODE.slice(at, CODE.indexOf("\n}", at));
    expect(body).toMatch(/\{\s*ok:\s*true\s*\}/);
    expect(body).toMatch(/code:\s*UNRESOLVED_CONTEXT_REFUSAL/);
    for (const leak of ["rate_limited", "unavailable", "no_destination"]) {
      expect(body, `the funnel can emit ${leak}`).not.toContain(leak);
    }
  });

  it("the flow never reads a lower-layer refusal code", () => {
    expect(CODE, "the flow reads a lower-layer code").not.toMatch(/outcome\.code/);
  });

  it("a POST-RESOLUTION denial never reports rate_limited", () => {
    for (const fn of [
      "export async function runStartMobileVerification",
      "export async function runCheckMobileVerification",
    ]) {
      const at = CODE.indexOf(fn);
      expect(at, `${fn} is missing`).toBeGreaterThan(-1);
      const body = CODE.slice(at, CODE.indexOf("\n}", at));
      const resolveAt = body.indexOf("await resolve(");
      expect(resolveAt, `${fn} never resolves`).toBeGreaterThan(-1);
      const after = body.slice(resolveAt);
      expect(
        after,
        `${fn} reports rate_limited after authorization, which reveals capability validity`,
      ).not.toMatch(/code:\s*"rate_limited"/);
      expect(body.slice(0, resolveAt)).toMatch(/code:\s*"rate_limited"/);
    }
  });

  it("the per-entry gate is still consulted in both operations", () => {
    expect([...CODE.matchAll(/limitMobileVerificationEntry\(/g)]).toHaveLength(2);
    expect([...CODE.matchAll(/limitMobileVerificationIp\(/g)]).toHaveLength(2);
  });

  it("never calls the promoting RPC itself", () => {
    expect(CODE).not.toContain("mark_waitlist_mobile_verified");
    expect(CODE).not.toContain("createAdminClient");
  });
});
