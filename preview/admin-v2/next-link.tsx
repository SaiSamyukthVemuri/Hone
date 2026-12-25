import type { ComponentProps } from "react";
export default function Link({ prefetch: _prefetch, ...props }: ComponentProps<"a"> & { prefetch?: boolean }) { return <a {...props} />; }
export const useLinkStatus = () => ({ pending: false });
