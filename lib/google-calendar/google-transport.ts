import "server-only";
import { isE2eFakeGoogleEnabled } from "./e2e/fake-google-guard";
import { fakeGoogleFetch } from "./e2e/fake-google-provider";

export function googleFetch(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  if (isE2eFakeGoogleEnabled()) return fakeGoogleFetch(input, init);
  return fetch(input, init);
}
