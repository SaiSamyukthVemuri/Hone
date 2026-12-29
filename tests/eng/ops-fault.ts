export type Delivery = "drop-request" | "lose-reply" | "deliver";
export type Step = { event: number; delivery: Delivery };
export type Trace = { attempts: Step[]; unacknowledged: number[] };

function validate(delivery: Delivery) {
  if (delivery !== "drop-request" && delivery !== "lose-reply" && delivery !== "deliver") {
    throw new RangeError("Unknown delivery mode");
  }
}

async function attempt<T>(delivery: Delivery, invoke: () => T | Promise<T>) {
  if (delivery === "drop-request") return { delivered: false } as const;
  const reply = await invoke();
  if (delivery === "lose-reply") return { delivered: false } as const;
  return { delivered: true, reply } as const;
}

export async function transmit<T>(delivery: Delivery, invoke: () => T | Promise<T>): Promise<T> {
  validate(delivery);
  const result = await attempt(delivery, invoke);
  if (!result.delivered) throw new Error(delivery);
  return result.reply;
}

// Constraint: A refusal acknowledges delivery. Check the business outcome separately.
export async function replay<T, R>(
  events: readonly T[],
  schedule: readonly Step[],
  handle: (event: T) => Promise<R>,
  receive?: (reply: R, event: number) => void,
): Promise<Trace> {
  const attempts = schedule.map(({ event, delivery }) => {
    if (!Number.isSafeInteger(event) || event < 0 || event >= events.length) {
      throw new RangeError("Unknown event index");
    }
    validate(delivery);
    return { event, delivery };
  });
  const pending = new Set(events.keys());
  for (const { event, delivery } of attempts) {
    const result = await attempt(delivery, () => handle(events[event]));
    if (result.delivered) {
      pending.delete(event);
      await receive?.(result.reply, event);
    }
  }
  return { attempts, unacknowledged: [...pending] };
}
