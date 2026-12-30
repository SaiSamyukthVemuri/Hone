export function loadPreviewEditor() {
  return import("@/components/copy-draft-card").catch(() => null);
}

export function prefetchPreviewEditor() {
  void loadPreviewEditor();
}
