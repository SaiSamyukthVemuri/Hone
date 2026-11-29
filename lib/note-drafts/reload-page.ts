/** A full page reload, so the server repeats its read of the caller's drafts with clean client state. Its own module so a test can stand in for it. */
export function reloadPage(): void {
  window.location.reload();
}
