export const verificationPath = "/settings/integrations/text-messaging";

export const subscribeToNothing = () => () => {};

// Constraint: only a full request to this route gets the camera Permissions-Policy the embeds need.
export function hasVerificationDocument() {
  const request = performance.getEntriesByType("navigation")[0];
  return request ? new URL(request.name).pathname === verificationPath : true;
}
