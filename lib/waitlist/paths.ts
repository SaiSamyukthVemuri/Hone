// Canonical addresses for the owner workspace, used by navigation, actions and notifications.
export const LEGACY_WAITLIST_PATH = "/settings/waitlist";
export const WAITLIST_PATH = "/waitlist";
export const WAITLIST_SEARCH_PATH = `${WAITLIST_PATH}/search`;
export const WAITLIST_REPLIES_PATH = `${WAITLIST_PATH}/replies`;
export const WAITLIST_ARCHIVED_PATH = `${WAITLIST_PATH}/archived`;
export const WAITLIST_RELEASED_PATH = `${WAITLIST_PATH}/released`;
export const WAITLIST_OVER_INVITE_PATH = `${WAITLIST_PATH}/over-invite`;

// HON-93 / 0428: the CLIENT's public re-consent link (app/waitlist-texts/[token]), not part of the owner workspace. A sibling segment of
// WAITLIST_PATH, never under it.
export const WAITLIST_TEXTS_RECONSENT_PATH = "/waitlist-texts";

export const LEGACY_WAITLIST_ROUTES = [
  WAITLIST_PATH, WAITLIST_SEARCH_PATH, WAITLIST_REPLIES_PATH,
  WAITLIST_ARCHIVED_PATH, WAITLIST_RELEASED_PATH, WAITLIST_OVER_INVITE_PATH,
].map((destination) => ({
  source: LEGACY_WAITLIST_PATH + destination.slice(WAITLIST_PATH.length),
  destination,
}));
