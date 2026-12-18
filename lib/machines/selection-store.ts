import type {
  SelectionScope,
  SelectionStore,
  StoredSelection,
} from "./selection";
import { selectionKey } from "./selection";
import {
  readRememberedMachine,
  rememberMachine,
  type MachineDb,
} from "./machine-queries";

export type PersistenceCapability = {
  persisted: boolean;
  kind: "none" | "test-store" | "database";
  reason: string;
};

export const NO_PERSISTENCE: PersistenceCapability = {
  persisted: false,
  kind: "none",
  reason:
    "Your machine could not be remembered just now, so this choice lasts for " +
    "this form only.",
};

export const DATABASE_PERSISTENCE: PersistenceCapability = {
  persisted: true,
  kind: "database",
  reason: "",
};

export const TEST_STORE_PERSISTENCE: PersistenceCapability = {
  persisted: true,
  kind: "test-store",
  reason: "In-memory store used by tests. Not a database.",
};

export type IdentityResolver = () => Promise<SelectionScope | null>;

export class ScopeMismatchError extends Error {
  constructor() {
    super(
      "Refusing to read or write another practitioner's remembered machine.",
    );
    this.name = "ScopeMismatchError";
  }
}

export class PersistenceUnavailableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "PersistenceUnavailableError";
  }
}

export function createVerifyingStore(
  resolveIdentity: IdentityResolver,
  inner: SelectionStore,
): SelectionStore {
  const owns = async (scope: SelectionScope): Promise<boolean> => {
    const mine = await resolveIdentity();
    return mine != null && selectionKey(mine) === selectionKey(scope);
  };

  return {
    async read(scope) {
      return (await owns(scope)) ? inner.read(scope) : null;
    },
    async write(scope, selection) {
      if (!(await owns(scope))) throw new ScopeMismatchError();
      return inner.write(scope, selection);
    },
  };
}

export function createUnavailableStore(
  capability: PersistenceCapability = NO_PERSISTENCE,
): SelectionStore {
  return {
    async read() {
      return null;
    },
    async write() {
      throw new PersistenceUnavailableError(capability.reason);
    },
  };
}

export function createMemoryStore(): SelectionStore & {
  keys: () => string[];
  size: () => number;
} {
  const rows = new Map<string, StoredSelection>();
  return {
    async read(scope) {
      return rows.get(selectionKey(scope)) ?? null;
    },
    async write(scope, selection) {
      if (selection === null) rows.delete(selectionKey(scope));
      else rows.set(selectionKey(scope), selection);
    },
    keys: () => [...rows.keys()],
    size: () => rows.size,
  };
}

export function createDatabaseStore(
  db: MachineDb,
  practitionerIdFor: (scope: SelectionScope) => string,
): SelectionStore {
  return {
    async read(scope) {
      const got = await readRememberedMachine(db, practitionerIdFor(scope));
      if (!got.ok) throw new PersistenceUnavailableError(got.error);
      if (!got.value.machineId) return null;
      return { deviceId: got.value.machineId, modeKey: got.value.modeKey };
    },
    async write(scope, selection) {
      const wrote = await rememberMachine(db, {
        studioId: scope.studioId,
        machineId: selection?.deviceId ?? null,
        modeKey: selection?.modeKey ?? null,
      });
      if (!wrote.ok) throw new PersistenceUnavailableError(wrote.error);
      if (!wrote.value) {
        throw new ScopeMismatchError();
      }
    },
  };
}
