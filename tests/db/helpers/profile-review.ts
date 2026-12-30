import { adminTx, type SeededStudio } from "./harness";

// Only a fictional studio in the disposable integration database. Exercise
// the real policy and owner path alongside the refusal case.
export async function seedInsuranceTab(seed: SeededStudio) {
  const startedPilot = await adminTx(async (q) => {
    await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: seed.userId, role: "authenticated" })]);
    const changed = await q("update public.platform_rollouts set mode='pilot' where key='insurance' and mode='off'");
    await q("insert into public.platform_rollout_studios (rollout_key, studio_id) values ('insurance', $1)", [seed.studioId]);
    await q("insert into public.insurance_settings (studio_id, enabled) values ($1, true)", [seed.studioId]);
    return changed.rowCount === 1;
  });
  // This suite is serialized on the disposable database. Restore only
  // its own membership and the rollout transition made by this fixture.
  return async () => {
    await adminTx(async (q) => {
      await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: seed.userId, role: "authenticated" })]);
      await q("delete from public.platform_rollout_studios where rollout_key='insurance' and studio_id=$1", [seed.studioId]);
      if (startedPilot) {
        const restored = await q("update public.platform_rollouts set mode='off' where key='insurance' and mode='pilot'");
        if (restored.rowCount !== 1) throw new Error("Insurance rollout changed outside the profile fixture");
      }
    });
  };
}

// The insurance panel is an async server component. Finish it before
// counting requests or inspecting text, including a failure during rendering.
export async function renderProfile(tab: string, element: unknown) {
  const { renderToStaticMarkup, renderToReadableStream } = await import("react-dom/server");
  if (tab !== "insurance") return renderToStaticMarkup(element as never);
  const errors: unknown[] = [];
  const stream = await renderToReadableStream(element as never, { onError: (error) => { errors.push(error); } });
  const html = await new Response(stream).text();
  await stream.allReady;
  if (errors.length) throw errors[0];
  return html;
}
