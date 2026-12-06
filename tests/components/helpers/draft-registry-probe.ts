import { createElement, type ReactNode } from "react";

import { DraftRegistryProvider, useDraftRegistryState, type DraftRegistryView } from "@/components/machines/draft-registry";

export type ViewRef = { current: DraftRegistryView };
export const newViewRef = (): ViewRef => ({ current: { anyDraft: false, anyUnresolved: false } });

function Probe({ viewRef, children }: { viewRef: ViewRef; children?: ReactNode }) {
  const { api, view } = useDraftRegistryState();
  viewRef.current = view;
  return createElement(DraftRegistryProvider, { api, view }, children);
}

export const withRegistry = (viewRef: ViewRef, children: ReactNode) => createElement(Probe, { viewRef }, children);
