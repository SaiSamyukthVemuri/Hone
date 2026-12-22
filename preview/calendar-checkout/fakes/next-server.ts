export const after = () => undefined;
export const cache = <T>(run: T) => run;
export const revalidatePath = () => undefined;
export const revalidateTag = () => undefined;
export const unstable_cache = <T>(run: T) => run;
export const headers = async () => new Headers();
export const cookies = async () => ({ get: () => undefined });
export class NextResponse {}
