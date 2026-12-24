"use client";

import { useCallback } from "react";
import { useNotificationsLive } from "@/app/(app)/NotificationsProvider";
import { markNotificationReadAction } from "./actions";

export function useMarkRead(): (id: string) => Promise<boolean> {
  const saveRead = useNotificationsLive()?.saveRead;
  return useCallback(
    async (id) => {
      const save = () => markNotificationReadAction(id);
      try {
        return (await (saveRead ? saveRead({ ids: [id], save }) : save())).ok;
      } catch {
        return false;
      }
    },
    [saveRead],
  );
}
