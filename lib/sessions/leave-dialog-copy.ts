export function leaveDialogCopy(dirtyCount: number): { title: string; description: string } {
  if (dirtyCount > 1) {
    return {
      title: "Leave without saving?",
      description: `You have unsaved changes in ${dirtyCount} blocks on this page. If you leave, all of them will be lost.`,
    };
  }
  return {
    title: "Leave without saving?",
    description: "You have unsaved changes. If you leave, they will be lost.",
  };
}
