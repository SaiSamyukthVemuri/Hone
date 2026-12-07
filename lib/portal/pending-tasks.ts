export type PortalPendingTasks = {
  intakeIncomplete: boolean;
  consentToSignCount: number;
  unreadMessageCount: number;
  consentUnknown: boolean;
  hasAny: boolean;
};

export function computePortalPendingTasks(input: {
  intakeStatus: string | null | undefined;
  activeConsentTemplates: Array<{ id: string; version: number; status?: string }>;
  latestSignatures: Array<{ template_id: string; template_version: number }>;
  portalMessages: Array<{
    status: string;
    client_reviewed_at: string | null;
    archived_at?: string | null;
  }>;
  consentUnavailable?: boolean;
}): PortalPendingTasks {
  const intakeIncomplete = input.intakeStatus === "in_progress";

  const signedAtCurrent = new Set(
    (input.latestSignatures ?? []).map(
      (s) => `${s.template_id}:${s.template_version}`,
    ),
  );
  const consentToSignCount = (input.activeConsentTemplates ?? [])
    .filter((t) => (t.status ? t.status === "active" : true))
    .filter((t) => !signedAtCurrent.has(`${t.id}:${t.version}`)).length;

  const unreadMessageCount = (input.portalMessages ?? []).filter(
    (m) =>
      m.status === "published" &&
      m.client_reviewed_at == null &&
      !m.archived_at,
  ).length;

  return {
    intakeIncomplete,
    consentToSignCount,
    unreadMessageCount,
    consentUnknown: input.consentUnavailable === true,
    hasAny:
      intakeIncomplete || consentToSignCount > 0 || unreadMessageCount > 0,
  };
}
