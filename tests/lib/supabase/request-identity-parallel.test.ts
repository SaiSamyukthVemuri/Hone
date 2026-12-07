import { beforeEach, describe, expect, it, vi } from "vitest";

type User = { id: string; email: string | null };

const state = vi.hoisted(() => ({
  sessionUser: null as { id: string; email: string | null } | null,
  verifiedUser: null as { id: string; email: string | null } | null,
  getUserTokens: [] as Array<string | undefined>,
  membershipUserIds: [] as string[],
  events: [] as string[],
  releaseGetUser: null as null | (() => void),
  rawToken: null as string | null,
  failMembershipFor: null as string | null,
}));

function tokenFor(sub: string): string {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${part({ alg: "ES256" })}.${part({ sub })}.signature`;
}

function membershipRows(userId: string) {
  return [{
    id: `practitioner-${userId}`, user_id: userId, studio_id: `studio-${userId}`, role: "owner", active: true,
    studio: { id: `studio-${userId}`, name: `Studio of ${userId}` },
  }];
}

vi.mock("@/lib/supabase/selected-studio", () => ({ readSelectedStudioId: async () => null }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getSession: async () => ({
        data: {
          session: state.sessionUser
            ? {
                access_token: state.rawToken ?? tokenFor(state.sessionUser.id),
                get user(): never {
                  throw new Error("session.user read: auth-js warns that it is unverified");
                },
              }
            : null,
        },
      }),
      getUser: (jwt?: string) => {
        state.getUserTokens.push(jwt);
        state.events.push("getUser:start");
        return new Promise((resolve) => {
          state.releaseGetUser = () => {
            state.events.push("getUser:end");
            resolve({ data: { user: state.verifiedUser } });
          };
        });
      },
    },
    from: () => {
      let userId = "";
      const builder = {
        select: () => builder,
        eq: (column: string, value: string) => {
          if (column === "user_id") userId = value;
          return builder;
        },
        then: (resolve: (v: unknown) => unknown) => {
          state.membershipUserIds.push(userId);
          state.events.push(`membership:${userId}`);
          if (userId === state.failMembershipFor) {
            return Promise.resolve({ data: null, error: { code: "57014" } }).then(resolve);
          }
          return Promise.resolve({ data: membershipRows(userId), error: null }).then(resolve);
        },
      };
      return builder;
    },
  }),
}));

const queries = await import("@/lib/supabase/queries");

async function resolveWhenGetUserStarts<T>(run: Promise<T>): Promise<T> {
  for (let i = 0; i < 50 && !state.releaseGetUser; i += 1) await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  state.releaseGetUser?.();
  return run;
}

const ALICE: User = { id: "alice", email: "alice@example.test" };
const MALLORY: User = { id: "mallory", email: "mallory@example.test" };

beforeEach(() => {
  state.sessionUser = null;
  state.verifiedUser = null;
  state.getUserTokens = [];
  state.membershipUserIds = [];
  state.events = [];
  state.releaseGetUser = null;
  state.rawToken = null;
  state.failMembershipFor = null;
});

async function unhandledRejectionsDuring(run: () => Promise<void>): Promise<unknown[]> {
  const seen: unknown[] = [];
  const listener = (reason: unknown) => seen.push(reason);
  process.on("unhandledRejection", listener);
  try {
    await run();
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
  } finally {
    process.off("unhandledRejection", listener);
  }
  return seen;
}

describe("request identity reads membership while getUser verifies the token", () => {
  it("starts the membership read before getUser answers, and verifies the session's own token", async () => {
    state.sessionUser = ALICE;
    state.verifiedUser = ALICE;
    const value = await resolveWhenGetUserStarts(queries.getCurrentPractitionerWithStudio());
    expect(value.studio.id).toBe("studio-alice");
    expect(state.getUserTokens).toEqual([tokenFor("alice")]);
    expect(state.events.indexOf("membership:alice")).toBeLessThan(state.events.indexOf("getUser:end"));
  });

  it("a token getUser rejects is anonymous, whatever the speculative read returned", async () => {
    state.sessionUser = ALICE;
    state.verifiedUser = null;
    await expect(resolveWhenGetUserStarts(queries.getCurrentPractitionerWithStudio())).rejects.toThrow("REDIRECT /login");
    expect(await resolveWhenGetUserStarts(queries.listActiveStudioMemberships())).toEqual([]);
  });

  it("when getUser names a different user, only that user's memberships are used", async () => {
    state.sessionUser = MALLORY;
    state.verifiedUser = ALICE;
    const value = await resolveWhenGetUserStarts(queries.getCurrentPractitionerWithStudio());
    expect(value.studio.id).toBe("studio-alice");
    expect(state.membershipUserIds).toEqual(["mallory", "alice"]);
  });

  it("a speculative read that fails while getUser refuses the token goes to /login with no unhandled rejection", async () => {
    state.sessionUser = ALICE;
    state.verifiedUser = null;
    state.failMembershipFor = "alice";
    const unhandled = await unhandledRejectionsDuring(async () => {
      await expect(resolveWhenGetUserStarts(queries.getCurrentPractitionerWithStudio())).rejects.toThrow("REDIRECT /login");
    });
    expect(state.membershipUserIds).toEqual(["alice"]);
    expect(unhandled).toEqual([]);
  });

  it("a speculative read that fails while getUser names a different user uses only the verified user's rows with no unhandled rejection", async () => {
    state.sessionUser = MALLORY;
    state.verifiedUser = ALICE;
    state.failMembershipFor = "mallory";
    const unhandled = await unhandledRejectionsDuring(async () => {
      const value = await resolveWhenGetUserStarts(queries.getCurrentPractitionerWithStudio());
      expect(value.studio.id).toBe("studio-alice");
    });
    expect(state.membershipUserIds).toEqual(["mallory", "alice"]);
    expect(unhandled).toEqual([]);
  });

  it("a failed early membership read for the user getUser confirms stays loud", async () => {
    state.sessionUser = ALICE;
    state.verifiedUser = ALICE;
    state.failMembershipFor = "alice";
    const unhandled = await unhandledRejectionsDuring(async () => {
      await expect(resolveWhenGetUserStarts(queries.getCurrentPractitionerWithStudio())).rejects.toThrow("Failed to load practitioner");
    });
    expect(state.membershipUserIds).toEqual(["alice"]);
    expect(state.events.indexOf("membership:alice")).toBeLessThan(state.events.indexOf("getUser:end"));
    expect(unhandled).toEqual([]);
  });

  it("an unreadable token skips the speculative read and still resolves through getUser", async () => {
    state.sessionUser = { id: "", email: null };
    state.verifiedUser = ALICE;
    const value = await resolveWhenGetUserStarts(queries.getCurrentPractitionerWithStudio());
    expect(value.studio.id).toBe("studio-alice");
    expect(state.membershipUserIds).toEqual(["alice"]);
  });

  it.each(["garbage", "a.!!!.c", `x.${Buffer.from("null").toString("base64url")}.y`, `x.${Buffer.from('{"sub":7}').toString("base64url")}.y`])(
    "a malformed token (%s) never throws: getUser decides",
    async (raw) => {
      state.rawToken = raw;
      state.sessionUser = ALICE;
      state.verifiedUser = ALICE;
      const value = await resolveWhenGetUserStarts(queries.getCurrentPractitionerWithStudio());
      expect(value.studio.id).toBe("studio-alice");
      expect(state.getUserTokens).toEqual([raw]);
      expect(state.membershipUserIds).toEqual(["alice"]);
    },
  );

  it("no session is anonymous and calls neither getUser nor the membership read", async () => {
    await expect(queries.getCurrentPractitionerWithStudio()).rejects.toThrow("REDIRECT /login");
    expect(state.getUserTokens).toEqual([]);
    expect(state.membershipUserIds).toEqual([]);
  });
});
