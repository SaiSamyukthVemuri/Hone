export function leaveDialogCopy(dirtyCount: number, keptCount = 0, machineAgain = false): { title: string; description: string } {
  if (keptCount > 0 && keptCount >= dirtyCount) {
    return {
      title: "Leave without saving?",
      description: "Your changes are not saved to the chart. This tab keeps them until you come back. They are lost if you close the tab or sign out."
        + (machineAgain ? " When you come back, choose the machine again." : ""),
    };
  }
  if (keptCount > 0) {
    return {
      title: "Leave without saving?",
      description: `You have unsaved changes in ${dirtyCount} places on this page. This tab keeps the treatment area changes until you come back. If you leave, the rest will be lost.`,
    };
  }
  if (dirtyCount > 1) {
    return {
      title: "Leave without saving?",
      description: `You have unsaved changes in ${dirtyCount} places on this page. If you leave, all of them will be lost.`,
    };
  }
  return {
    title: "Leave without saving?",
    description: "You have unsaved changes. If you leave, they will be lost.",
  };
}
