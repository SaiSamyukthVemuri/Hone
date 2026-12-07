import {
  GRID_PHOTO_REMINT_TIMEOUT_MS,
  onGridPhotoError,
  onGridPhotoRemint,
  onGridPhotoRemintFailed,
  type GridPhotoState,
  type GridPhotoUrls,
  type GridPhotoVariant,
  type RemintRequest,
} from "./grid-photo-recovery";

export type RemintFetch = (variant: GridPhotoVariant, signal: AbortSignal) => Promise<string | null>;

type Attempt = { ac: AbortController; timer: ReturnType<typeof setTimeout>; failed: boolean };

export type RemintController = {
  onImageError: () => void;
  settle: () => void;
  dispose: () => void;
  activate: () => void;
  inFlight: () => number;
};

export function createRemintController(deps: {
  urls: GridPhotoUrls;
  request: RemintFetch;
  read: () => GridPhotoState;
  write: (next: GridPhotoState) => void;
  timeoutMs?: number;
}): RemintController {
  const { urls, request, read, write } = deps;
  const timeoutMs = deps.timeoutMs ?? GRID_PHOTO_REMINT_TIMEOUT_MS;
  const attempts = new Set<Attempt>();
  let disposed = false;

  const end = (a: Attempt) => {
    clearTimeout(a.timer);
    attempts.delete(a);
  };

  function issue(req: RemintRequest) {
    if (disposed) return;
    const a: Attempt = { ac: new AbortController(), timer: undefined as never, failed: false };
    const fail = () => {
      if (a.failed || disposed) return;
      a.failed = true;
      end(a);
      const next = onGridPhotoRemintFailed(read(), urls, req.variant, req.attempt);
      write(next.state);
      if (next.remint) issue(next.remint);
    };
    a.timer = setTimeout(() => {
      a.ac.abort();
      fail();
    }, timeoutMs);
    attempts.add(a);
    let pending: Promise<string | null>;
    try {
      pending = request(req.variant, a.ac.signal);
    } catch (e) {
      pending = Promise.reject(e);
    }
    pending.then(
      (url) => {
        if (disposed) return;
        end(a);
        write(onGridPhotoRemint(read(), urls, req.variant, url));
      },
      () => fail(),
    );
  }

  return {
    onImageError() {
      if (disposed) return;
      const next = onGridPhotoError(read(), urls);
      write(next.state);
      if (next.remint) issue(next.remint);
    },
    settle() {
      if (read().pending) return;
      for (const a of [...attempts]) {
        a.failed = true;
        end(a);
        a.ac.abort();
      }
    },
    dispose() {
      disposed = true;
      for (const a of [...attempts]) {
        a.failed = true;
        end(a);
        a.ac.abort();
      }
    },
    activate() {
      disposed = false;
      const p = read().pending;
      if (p && attempts.size === 0) issue(p);
    },
    inFlight: () => attempts.size,
  };
}

export function oncePerErrorEvent(handle: () => void): (e?: Event | { nativeEvent: Event }) => void {
  const seen = new WeakSet<Event>();
  return (e) => {
    const ev = e ? ("nativeEvent" in e ? e.nativeEvent : e) : null;
    if (ev) {
      if (seen.has(ev)) return;
      seen.add(ev);
    }
    handle();
  };
}
