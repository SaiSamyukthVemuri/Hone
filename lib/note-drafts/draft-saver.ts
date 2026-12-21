import { sanitizeDraftFields } from "./sanitize";
import type { NoteDraftFields, NoteDraftKind, NoteDraftSaveResult } from "./types";

export type DraftPhase = "idle" | "unsaved" | "saving" | "saved" | "error" | "conflict" | "cleared";

export type DraftState = {
  phase: DraftPhase;
  savedAt: string | null;
  theirs: NoteDraftFields | null;
  targetRevised?: boolean;
};

export type DraftSend = (fields: NoteDraftFields, expectedRevision: number, generation: string) => Promise<NoteDraftSaveResult>;

export type DraftSaverOptions = {
  send: DraftSend;
  onState: (state: DraftState) => void;
  kind?: NoteDraftKind;
  initialRevision?: number;
  generation?: string;
  newGeneration?: () => string;
  debounceMs?: number;
  retryMs?: readonly number[];
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

export class DraftSaver {
  private revision: number;
  private generation: string;
  private readonly kind: NoteDraftKind | undefined;
  private readonly mint: () => string;
  private theirGeneration: string | null = null;
  private pending: NoteDraftFields | null = null;
  private inFlightFields: NoteDraftFields | null = null;
  private paused = false;
  private inFlight = false;
  private timer: unknown = null;
  private failures = 0;
  private disposed = false;
  private lastAcked: NoteDraftFields | null = null;
  // Constraint: resend an unanswered write unchanged; the server's same-writer check, not text, decides.
  private unconfirmed: NoteDraftFields | null = null;
  private selfSettled = false;
  private state: DraftState = { phase: "idle", savedAt: null, theirs: null };
  private idleWaiters: Array<() => void> = [];
  private readonly o: Required<Omit<DraftSaverOptions, "initialRevision" | "generation" | "newGeneration" | "kind">>;
  private listener: (state: DraftState) => void;

  constructor(options: DraftSaverOptions) {
    this.kind = options.kind;
    this.mint = options.newGeneration ?? (() => crypto.randomUUID());
    this.generation = options.generation ?? this.mint();
    this.revision = options.initialRevision ?? 0;
    this.listener = options.onState;
    this.o = {
      send: options.send,
      onState: (state) => this.listener(state),
      debounceMs: options.debounceMs ?? 1500,
      retryMs: options.retryMs ?? [2000, 4000, 8000, 16000, 30000],
      setTimer: options.setTimer ?? ((fn, ms) => setTimeout(fn, ms)),
      clearTimer: options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)),
    };
  }

  adopt(fields: NoteDraftFields) {
    this.lastAcked = fields;
  }

  setListener(fn: (state: DraftState) => void) {
    this.listener = fn;
  }

  snapshot(): DraftState {
    return this.state;
  }

  currentGeneration(): string {
    return this.generation;
  }

  currentRevision(): number {
    return this.revision;
  }

  private set(next: Partial<DraftState>) {
    this.state = { ...this.state, ...next };
    if (!this.disposed) this.o.onState(this.state);
  }

  private clear() {
    if (this.timer != null) this.o.clearTimer(this.timer);
    this.timer = null;
  }

  change(fields: NoteDraftFields) {
    if (this.disposed) return;
    this.pending = fields;
    this.selfSettled = false;
    if (this.state.phase === "conflict" || this.state.phase === "cleared") return;
    if (this.paused) return;
    this.set({ phase: this.inFlight ? "saving" : "unsaved" });
    this.clear();
    this.timer = this.o.setTimer(() => void this.run(), this.o.debounceMs);
  }

  async flush(): Promise<boolean> {
    this.clear();
    await this.run();
    if (this.inFlight) await new Promise<void>((r) => this.idleWaiters.push(r));
    return this.pending == null && !this.inFlight;
  }

  unsavedWork(): { fields: NoteDraftFields; revision: number } | null {
    const fields = this.pending ?? this.inFlightFields;
    return fields ? { fields, revision: this.revision } : null;
  }

  latestFields(): NoteDraftFields | null {
    return this.pending ?? this.inFlightFields ?? this.lastAcked;
  }

  async quiesce(): Promise<void> {
    this.paused = true;
    this.clear();
    if (this.inFlight) await new Promise<void>((r) => this.idleWaiters.push(r));
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    if (this.pending != null) {
      this.set({ phase: "error" });
      this.failures = 0;
      void this.run();
    }
  }

  private async run(): Promise<void> {
    this.clear();
    if (this.paused && !this.inFlight) {
      this.releaseWaiters();
      return;
    }
    if (this.inFlight || this.pending == null || this.disposed || this.paused) return;
    if (this.state.phase === "conflict" || this.state.phase === "cleared") return;
    const confirming = this.unconfirmed != null;
    const fields: NoteDraftFields = this.unconfirmed ?? this.pending;
    if (!confirming) this.pending = null;
    this.inFlightFields = fields;
    this.inFlight = true;
    this.set({ phase: "saving" });
    let result: NoteDraftSaveResult;
    const sentGeneration = this.generation;
    try {
      result = await this.o.send(fields, this.revision, sentGeneration);
    } catch {
      result = { status: "error" };
    }
    this.inFlight = false;
    this.inFlightFields = null;
    if (this.generation !== sentGeneration) {
      if (this.pending != null && !this.paused && !this.disposed) void this.run();
      this.releaseWaiters();
      return;
    }
    // Constraint: a valid payload may already have committed before a later rejection.
    const invalidPayload = result.status === "invalid" && this.kind !== undefined && sanitizeDraftFields(this.kind, fields) === null;
    if (answersForRow(result.status) || invalidPayload) this.unconfirmed = null;
    if (result.status === "ok") {
      this.revision = result.revision;
      this.lastAcked = fields;
      this.failures = 0;
      if (confirming && sameFields(this.pending, fields)) this.pending = null;
      if (this.pending != null) {
        this.set({ phase: "saving" });
        void this.run();
        return;
      }
      this.set({ phase: "saved", savedAt: result.savedAt, theirs: null });
    } else if (result.status === "conflict") {
      this.revision = result.revision;
      this.theirGeneration = result.generation;
      this.pending = this.pending ?? fields;
      this.set({ phase: "conflict", theirs: result.fields });
    } else if (result.status === "cleared") {
      if (this.selfSettled) {
        this.revision = 0;
        this.pending = null;
        this.set({ phase: "idle", savedAt: null, theirs: null });
      } else {
        this.revision = result.revision;
        this.pending = this.pending ?? fields;
        this.set({ phase: "cleared", theirs: null, targetRevised: result.revision === 0 });
      }
    } else if (result.status === "gone") {
      this.revision = 0;
      this.pending = this.pending ?? fields;
      void this.run();
      return;
    } else {
      this.pending = this.pending ?? fields;
      if (result.status === "error") this.unconfirmed = fields;
      const delay = this.o.retryMs[Math.min(this.failures, this.o.retryMs.length - 1)];
      this.failures += 1;
      this.set({ phase: "error" });
      if (result.status === "error" && !this.disposed) this.timer = this.o.setTimer(() => void this.run(), delay);
    }
    this.releaseWaiters();
  }

  private releaseWaiters() {
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const w of waiters) w();
  }

  retry() {
    this.failures = 0;
    void this.run();
  }

  keepMine() {
    if (this.state.phase !== "conflict") return;
    if (this.theirGeneration) this.generation = this.theirGeneration;
    this.theirGeneration = null;
    this.unconfirmed = null;
    this.set({ phase: "unsaved", theirs: null });
    void this.run();
  }

  keepAsNew() {
    if (this.state.phase !== "cleared") return;
    this.generation = this.mint();
    this.revision = 0;
    this.unconfirmed = null;
    this.set({ phase: "unsaved" });
    void this.run();
  }

  useTheirs(): NoteDraftFields | null {
    const theirs = this.state.theirs;
    if (this.theirGeneration) this.generation = this.theirGeneration;
    this.theirGeneration = null;
    this.pending = null;
    this.unconfirmed = null;
    this.lastAcked = theirs;
    this.set({ phase: "saved", theirs: null });
    return theirs;
  }

  settle() {
    this.selfSettled = true;
    this.paused = false;
    this.pending = null;
    this.lastAcked = null;
    this.inFlightFields = null;
    this.unconfirmed = null;
    this.clear();
    this.generation = this.mint();
    this.revision = 0;
    this.theirGeneration = null;
    this.set({ phase: "idle", savedAt: null, theirs: null, targetRevised: false });
  }

  hasUnsavedWork(): boolean {
    return this.pending != null || this.unconfirmed != null || this.inFlight || this.state.phase === "error" || this.state.phase === "conflict" || this.state.phase === "cleared";
  }

  dispose() {
    this.disposed = true;
    this.clear();
  }
}

function answersForRow(status: NoteDraftSaveResult["status"]): boolean {
  return status === "ok" || status === "conflict" || status === "cleared" || status === "gone";
}

function sameFields(a: NoteDraftFields | null, b: NoteDraftFields): boolean {
  return a != null && JSON.stringify(a) === JSON.stringify(b);
}
