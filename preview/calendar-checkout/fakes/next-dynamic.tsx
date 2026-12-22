import { lazy, Suspense, type ComponentType } from "react";

type Loaded = ComponentType<Record<string, unknown>> | { default: ComponentType<Record<string, unknown>> };

export default function dynamic(load: () => Promise<Loaded>) {
  const Part = lazy(async () => {
    const mod = await load();
    return "default" in mod ? mod : { default: mod };
  });
  return function Dynamic(props: Record<string, unknown>) {
    return (
      <Suspense fallback={null}>
        <Part {...props} />
      </Suspense>
    );
  };
}
