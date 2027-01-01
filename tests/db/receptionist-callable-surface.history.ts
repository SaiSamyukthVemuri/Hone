import type { DatabaseHistory } from "./helpers/database-history";
import { CLASSIFICATION, INSERT_UNPROVEN, NO_ROW, PINS, UNPROVEN, type Cls } from "./receptionist-callable-surface.map";

type Entry = { cls: Cls; anon?: boolean; reason: string };
type Command = Entry & { pin: string };

const OWNER_ONLY = "Owner only: the permission engine answers refused to anyone who is not the studio's active owner, before it reads or writes a permission record.";
const ownerOnly: Command = { cls: "gated", reason: OWNER_ONLY, pin: "json-ok-false" };

/** Commands of a migration this repository has no file for. */
const COMMANDS_WITHOUT_REPO_FILE: Readonly<Record<string, Readonly<Record<string, Command>>>> = {
  "0287": {
    "public.activate_released_permissions/6": ownerOnly,
    "public.adopt_new_defaults/4": ownerOnly,
    "public.change_staff_role/5": ownerOnly,
    "public.effective_access/2": ownerOnly,
    "public.get_role_permissions/1": ownerOnly,
    "public.has_studio_permission/5": { cls: "gated", reason: "Answers whether the caller has one permission in one studio; false for anyone without a membership or without that permission, and it returns no record.", pin: "false" },
    "public.list_permission_audit/3": ownerOnly,
    "public.preview_activation/2": ownerOnly,
    "public.preview_adopt_new_defaults/1": ownerOnly,
    "public.preview_reset/2": ownerOnly,
    "public.preview_role_changes/2": ownerOnly,
    "public.reset_role_to_defaults/5": ownerOnly,
    "public.save_role_permissions/5": ownerOnly,
  },
};

/** Commands a signed-in user can run until the named migration closes them. */
const COMMANDS_CLOSED_BY: Readonly<Record<string, Readonly<Record<string, Command>>>> = {
  "0375": {
    "public.set_client_portrait/3": { cls: "gated", reason: "Needs the caller's own active practitioner row in the client's studio before it reads the photo or writes; refuses a receptionist.", pin: "error:23514|That client is not available." },
  },
};

export type CallableSurface = {
  classification: Readonly<Record<string, Entry>>;
  pins: Readonly<Record<string, string>>;
  unproven: Readonly<Record<string, string>>;
  noRow: Readonly<Record<string, string>>;
  insertUnproven: Readonly<Record<string, string>>;
};

/** The surface a database with this history must have: the checked-in map, minus commands and tables no applied migration creates, plus those only this history has. */
export function callableSurface({ applied, functions, tables }: DatabaseHistory): CallableSurface {
  const extra = Object.assign(
    {},
    ...Object.entries(COMMANDS_WITHOUT_REPO_FILE).filter(([m]) => applied.has(m)).map(([, c]) => c),
    ...Object.entries(COMMANDS_CLOSED_BY).filter(([m]) => !applied.has(m)).map(([, c]) => c),
  ) as Record<string, Command>;
  const commands = <T>(map: Readonly<Record<string, T>>) =>
    Object.fromEntries(Object.entries(map).filter(([key]) => !key.startsWith("public.") || functions.has(key.slice("public.".length, key.lastIndexOf("/")))));
  const ofTables = (map: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(map).filter(([table]) => tables.includes(table)));
  return {
    classification: { ...commands(CLASSIFICATION), ...extra },
    pins: { ...commands(PINS), ...Object.fromEntries(Object.entries(extra).map(([key, c]) => [key, c.pin])) },
    unproven: commands(UNPROVEN),
    noRow: ofTables(NO_ROW),
    insertUnproven: ofTables(INSERT_UNPROVEN),
  };
}
