export type SharedNumberActionState = {
  ok: boolean;
  message: string | null;
  fieldErrors?: Partial<Record<"smsDisplayName" | "helpContact" | "consent", string>>;
};

export async function requestSharedNumberAction(_prev: SharedNumberActionState, _form: FormData): Promise<SharedNumberActionState> {
  return { ok: false, message: "Hone's shared number is not available yet. Nothing was sent." };
}
