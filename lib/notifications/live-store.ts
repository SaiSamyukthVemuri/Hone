export type NotificationsLive = {
  unread: number;
  persistedUnread: number;
  newest: readonly string[];
  arrivals: readonly string[];
  isRead: (id: string) => boolean;
  readElsewhere: number;
};

export type LiveState = {
  persisted: number;
  computed: number;
  newest: readonly string[];
  arrivals: readonly string[];
  readIds: ReadonlySet<string>;
  readElsewhere: number;
};

export type LiveStore = {
  get: () => NotificationsLive;
  first: () => NotificationsLive;
  set: (change: Partial<LiveState> | ((state: LiveState) => Partial<LiveState>)) => void;
  subscribe: (onChange: () => void) => () => void;
};

function view({ persisted, computed, newest, arrivals, readIds, readElsewhere }: LiveState): NotificationsLive {
  return {
    unread: persisted + computed,
    persistedUnread: persisted,
    newest,
    arrivals: arrivals.some((id) => readIds.has(id)) ? arrivals.filter((id) => !readIds.has(id)) : arrivals,
    isRead: (id) => readIds.has(id),
    readElsewhere,
  };
}

export function createLiveStore(persisted: number, computed: number): LiveStore {
  let state: LiveState = { persisted, computed, newest: [], arrivals: [], readIds: new Set(), readElsewhere: 0 };
  const first = view(state);
  let shown = first;
  const listeners = new Set<() => void>();
  return {
    get: () => shown,
    first: () => first,
    set(change) {
      const next = { ...state, ...(typeof change === "function" ? change(state) : change) };
      if ((Object.keys(next) as (keyof LiveState)[]).every((key) => next[key] === state[key])) return;
      state = next;
      shown = view(state);
      for (const listener of [...listeners]) listener();
    },
    subscribe(onChange) {
      listeners.add(onChange);
      return () => { listeners.delete(onChange); };
    },
  };
}
