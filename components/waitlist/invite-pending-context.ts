"use client";

import { createContext, useContext } from "react";

export const InvitePendingContext = createContext(false);

export function useInviteOutcomePending(): boolean {
  return useContext(InvitePendingContext);
}
