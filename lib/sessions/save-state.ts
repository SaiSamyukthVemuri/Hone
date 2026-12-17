export type SaveState =
  | { status: "unsaved" }
  | { status: "saving" }
  | { status: "saved" }
  | { status: "failed"; message: string };

export type SaveEvent =
  | { type: "edit" }
  | { type: "saveStarted" }
  | { type: "saveSucceeded" }
  | { type: "saveFailed"; message: string }
  | { type: "reset" };

export const INITIAL_SAVE_STATE: SaveState = { status: "saved" };

export function saveStateReducer(state: SaveState, event: SaveEvent): SaveState {
  switch (event.type) {
    case "edit":
      return { status: "unsaved" };
    case "saveStarted":
      return { status: "saving" };
    case "saveSucceeded":
      return state.status === "saving" ? { status: "saved" } : state;
    case "saveFailed":
      return state.status === "saving"
        ? { status: "failed", message: event.message }
        : state;
    case "reset":
      return INITIAL_SAVE_STATE;
  }
}

export function isUnfinished(state: SaveState): boolean {
  return state.status !== "saved";
}
