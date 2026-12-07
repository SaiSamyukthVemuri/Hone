import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { MinimalEmailTransport } from "./e2e-fake-resend";
import { classifyEmailOperationObservation, isClosedEmailOperationPayload, type EmailOperationObservation, parseEmailOperationRender, type EmailOperationRender } from "./operation-state";

export const OBSERVATION_PERSIST_BOUND_MS = 5_000;

type Payload = Parameters<MinimalEmailTransport["emails"]["send"]>[0];
export type EmailOperationContext = Readonly<{
  operationId: string;
  studioId: string;
  appointmentId: string;
  purpose: "reminder_24h" | "reminder_2h";
  authority: Readonly<{ appointment: string; client: string; studio: string; intake: string }>;
  providerAccount: string;
  providerKey: string;
}>;
type Context = EmailOperationContext;
export type EmailOperationBinding = Readonly<Context & { channel: "email"; requestDigest: string; capabilityDigest: string }>;
type Binding = EmailOperationBinding;
export type EmailOperationAuthorization =
  | { kind: "authorized"; firstPossibleAttemptAt: string; retryNotAfter: string | null }
  | { kind: "held" };
type Authorization = EmailOperationAuthorization;
type Handle = Readonly<object>;
type Result = { kind: "held" } | { kind: "observed"; observation: EmailOperationObservation; persistence: "recorded" | "unconfirmed" };

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function createEmailOperationDispatchAdapter(ports: {
  authorize: (binding: Binding) => Promise<Authorization>;
  observe: (binding: Binding, capability: string, observation: EmailOperationObservation) => Promise<void>;
  send: (payload: Payload, options: Readonly<{ idempotencyKey: string }>) => Promise<unknown>;
}) {
  type Request = { payload: Payload; context: Context; digest: string; authorizationStarted: boolean };
  type Grant = { request: Request; binding: Binding; capability: string; consumed: boolean };
  const requests = new WeakMap<Handle, Request>();
  const grants = new WeakMap<Handle, Grant>();

  return Object.freeze({
    freeze(payload: Payload, context: Context, requestBinding: unknown = null): Handle | null {
      if (!isClosedEmailOperationPayload(payload)) return null;
      const copy: Payload = {
        from: payload.from, to: payload.to, subject: payload.subject,
        html: payload.html, text: payload.text,
        ...(payload.replyTo === undefined ? {} : { replyTo: payload.replyTo }),
        ...(payload.attachments === undefined ? {} : { attachments: payload.attachments.map((a) => ({ filename: a.filename, content: Buffer.from(a.content) })) }),
      };
      const scope = Object.freeze({ ...context, authority: Object.freeze({ ...context.authority }) });
      const requestDigest = digest(JSON.stringify([scope, copy, requestBinding]));
      const handle = Object.freeze({});
      requests.set(handle, { payload: copy, context: scope, digest: requestDigest, authorizationStarted: false });
      return handle;
    },

    async authorize(requestHandle: Handle): Promise<Handle | null> {
      const request = requests.get(requestHandle);
      if (!request || request.authorizationStarted) return null;
      request.authorizationStarted = true;
      const capability = randomBytes(32).toString("hex");
      const binding: Binding = Object.freeze({ ...request.context, channel: "email", requestDigest: request.digest, capabilityDigest: digest(capability) });
      let result: Authorization;
      try { result = await ports.authorize(binding); } catch { return null; }
      if (result.kind !== "authorized" || !Number.isFinite(Date.parse(result.firstPossibleAttemptAt))) return null;
      const grant = Object.freeze({});
      grants.set(grant, { request, binding, capability, consumed: false });
      return grant;
    },

    async dispatchAndSettle(requestHandle: Handle, grantHandle: Handle): Promise<Result> {
      const grant = grants.get(grantHandle);
      if (!grant || grant.consumed) return { kind: "held" };
      grant.consumed = true;
      if (requests.get(requestHandle) !== grant.request) return { kind: "held" };
      const settle = async (observation: EmailOperationObservation): Promise<Result> => {
        try {
          await ports.observe(grant.binding, grant.capability, observation);
          return { kind: "observed", observation, persistence: "recorded" };
        } catch {
          return { kind: "observed", observation, persistence: "unconfirmed" };
        }
      };
      const persist = (observation: EmailOperationObservation): Promise<Result> => {
        const settled = settle(observation);
        return new Promise<Result>((resolve) => {
          const bound = setTimeout(() => resolve({ kind: "observed", observation, persistence: "unconfirmed" }), OBSERVATION_PERSIST_BOUND_MS);
          void settled.then((result) => { clearTimeout(bound); resolve(result); });
        });
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      let sdkSettled = false;
      const completion = (async () => {
        let observation: EmailOperationObservation;
        try {
          const reply = await ports.send(grant.request.payload, { idempotencyKey: grant.binding.providerKey });
          observation = classifyEmailOperationObservation({ kind: "reply", reply });
        } catch {
          observation = classifyEmailOperationObservation({ kind: "transport" });
        }
        sdkSettled = true;
        clearTimeout(timer);
        return observation;
      })().then(persist);
      const timeout = new Promise<Result>((resolve) => {
        timer = setTimeout(() => {
          if (sdkSettled) return;
          void persist({ kind: "unknown", reason: "timeout" }).then(resolve);
        }, 15_000);
      });
      try { return await Promise.race([completion, timeout]); } finally {
        clearTimeout(timer);
        // A timed-out SDK cannot be cancelled. completion still retains late
        // evidence against the ORIGINAL capability, never a successor lease.
      }
    },
  });
}

export function createProjectedEmailOperationDispatchAdapter(ports: {
  render: (projection: EmailOperationRender) => Payload | null;
  currentRuntimeBinding: () => string;
  authorize: (binding: Binding, projection: EmailOperationRender) => Promise<Authorization>;
  observe: (binding: Binding, capability: string, observation: EmailOperationObservation, projection: EmailOperationRender) => Promise<void>;
  send: (payload: Payload, options: Readonly<{ idempotencyKey: string }>) => Promise<unknown>;
}) {
  type Entry = { adapter: ReturnType<typeof createEmailOperationDispatchAdapter>; request: Handle };
  const requests = new WeakMap<Handle, Entry>();
  const grants = new WeakMap<Handle, { entry: Entry; grant: Handle; consumed: boolean }>();
  return Object.freeze({
    freeze(value: unknown, context: Context): Handle | null {
      try {
        const projection = parseEmailOperationRender(value); if (!projection) return null;
        if ("kind" in projection ? projection.kind !== context.purpose : projection.appointment.id !== context.appointmentId || projection.studio.id !== context.studioId) return null;
        const runtime = ports.currentRuntimeBinding(); if (!runtime) return null;
        const payload = ports.render(projection); if (!payload || payload.attachments !== undefined) return null;
        if (runtime !== ports.currentRuntimeBinding()) return null;
        const adapter = createEmailOperationDispatchAdapter({
          authorize: async (binding) => runtime === ports.currentRuntimeBinding() ? ports.authorize(binding, projection) : { kind: "held" },
          observe: (binding, capability, observation) => ports.observe(binding, capability, observation, projection),
          send: (request, options) => {
            if (runtime !== ports.currentRuntimeBinding()) throw new Error("email_operation_runtime_changed");
            return ports.send(request, options);
          },
        });
        const request = adapter.freeze(payload, context, { render: projection, runtime }); if (!request) return null;
        const handle = Object.freeze({}); requests.set(handle, { adapter, request }); return handle;
      } catch { return null; }
    },
    async authorize(handle: Handle): Promise<Handle | null> {
      const entry = requests.get(handle); if (!entry) return null;
      const grant = await entry.adapter.authorize(entry.request); if (!grant) return null;
      const handleGrant = Object.freeze({}); grants.set(handleGrant, { entry, grant, consumed: false }); return handleGrant;
    },
    async dispatchAndSettle(handle: Handle, grantHandle: Handle): Promise<Result> {
      const g = grants.get(grantHandle); if (!g || g.consumed) return { kind: "held" };
      g.consumed = true; if (requests.get(handle) !== g.entry) return { kind: "held" };
      return g.entry.adapter.dispatchAndSettle(g.entry.request, g.grant);
    },
  });
}
