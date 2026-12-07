"use client";

import {
  createContext,
  useContext,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";

export type SignOutFlight = {
  set(next: boolean): void;
  subscribe(onChange: () => void): () => void;
  get(): boolean;
};

export function createSignOutFlight(): SignOutFlight {
  let inFlight = 0;
  const listeners = new Set<() => void>();

  return {
    set(next: boolean): void {
      inFlight += next ? 1 : -1;
      if (inFlight < 0) inFlight = 0;
      for (const listener of listeners) listener();
    },
    subscribe(onChange: () => void): () => void {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    get(): boolean {
      return inFlight > 0;
    },
  };
}

const SignOutFlightContext = createContext<SignOutFlight | null>(null);

export function SignOutFlightProvider({ children }: { children: ReactNode }) {
  const store = useRef<SignOutFlight | null>(null);
  store.current ??= createSignOutFlight();

  return (
    <SignOutFlightContext.Provider value={store.current}>
      {children}
    </SignOutFlightContext.Provider>
  );
}

function useSignOutFlight(): SignOutFlight {
  const store = useContext(SignOutFlightContext);
  if (!store) {
    throw new Error(
      "SignOutFlightProvider is missing above this shell — the sign-out hold would not be shared between the desktop and phone menus.",
    );
  }
  return store;
}

function getServerSnapshot(): boolean {
  return false;
}

export function useSignOutInFlight(): boolean {
  const store = useSignOutFlight();
  return useSyncExternalStore(store.subscribe, store.get, getServerSnapshot);
}

export function useSetSignOutInFlight(): (next: boolean) => void {
  return useSignOutFlight().set;
}
