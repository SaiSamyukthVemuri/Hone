import type { OnboardingModel } from "./steps";

export type ShowingId = number;

export type CelebrationState = {
  live: ShowingId;
  closed: ShowingId;
  stampConfirmed: boolean;
  inFlight: ShowingId;
  deferred: OnboardingModel | null;
  seen: OnboardingModel | null;
};

export type CelebrationEvent =
  | { type: "SERVER_MODEL_ARRIVED"; model: OnboardingModel }
  /** The confetti mounted for a distinct showing. This is also the transition an
   *  owner reopening the wizard produces: reopening needs no event of its own,
   *  because what matters is that a NEW showing begins, with its own id. */
  | { type: "CELEBRATION_SHOWN"; showing: ShowingId }
  | { type: "STAMP_STARTED"; showing: ShowingId }
  | { type: "STAMP_SUCCEEDED"; showing: ShowingId }
  | { type: "STAMP_REFUSED_OR_FAILED"; showing: ShowingId }
  | { type: "OWNER_CLOSED_AFTER_SHOWING" };

export const INITIAL_CELEBRATION_STATE: CelebrationState = {
  live: 0,
  closed: 0,
  stampConfirmed: false,
  inFlight: 0,
  deferred: null,
  seen: null,
};

export function isCelebrationSpent(state: CelebrationState): boolean {
  return state.closed !== 0 && state.closed === state.live && state.stampConfirmed;
}

function retire(
  state: CelebrationState,
  model: OnboardingModel,
): CelebrationState {
  if (!model.shouldCelebrate) return state;
  if (state.stampConfirmed) return state;
  if (state.closed === 0) return state;
  return { ...state, closed: 0 };
}

export function celebrationReducer(
  state: CelebrationState,
  event: CelebrationEvent,
): CelebrationState {
  switch (event.type) {
    case "SERVER_MODEL_ARRIVED": {
      if (state.seen === event.model) return state;
      const seen = { ...state, seen: event.model };
      if (state.inFlight !== 0) return { ...seen, deferred: event.model };
      return retire(seen, event.model);
    }

    case "CELEBRATION_SHOWN":
      return { ...state, live: event.showing };

    case "STAMP_STARTED":
      return { ...state, inFlight: event.showing };

    case "STAMP_SUCCEEDED": {
      const confirmed = { ...state, stampConfirmed: true };
      if (state.inFlight !== event.showing) return confirmed;
      return { ...confirmed, inFlight: 0, deferred: null };
    }

    case "STAMP_REFUSED_OR_FAILED": {
      if (state.inFlight !== event.showing) return state;
      const settled = { ...state, inFlight: 0, deferred: null };
      return state.deferred ? retire(settled, state.deferred) : settled;
    }

    case "OWNER_CLOSED_AFTER_SHOWING":
      if (state.live === 0) return state;
      return { ...state, closed: state.live };
  }
}
