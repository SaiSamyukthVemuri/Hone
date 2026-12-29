import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool, seedStudio, userQuery } from "./helpers/harness";

afterAll(closePool);

it("[seeds 7310, 7410] two upload workers agree on one file before metadata exists, without adopting older unverified bytes", async () => {
  const { studioId, userId, practitionerId, clientId } = await seedStudio("photo-replay");
  const id = randomUUID();
  const old = randomUUID();
  const sql = "select public.reserve_treatment_image_upload($1,$2,$3,$4,null,null,repeat($5,64)) receipt";
  const args = (image = id, digest = "a") => [studioId, practitionerId, image, clientId, digest];
  const reserve = async (image = id, digest = "a") => (await adminQuery(sql, args(image, digest))).rows[0].receipt;
  const store = (image: string) => userQuery(userId,
    "select public.create_treatment_image_metadata($1,$2,null,null,'treatment-images',$3,'synthetic.jpg','image/jpeg',101)",
    [image, clientId, `${studioId}/${clientId}/${image}.jpg`],
  );
  for (const role of ["anon", "authenticated"] as const) {
    await expect(asRole(role, query => query(sql, args()))).rejects.toMatchObject({ code: "42501" });
  }
  const fresh = { bound: true, existing: null };
  // asRole rolls back permission probes. Both workers must commit their
  // transactions, with separate connections ready before either reserves.
  const gate = Promise.withResolvers<void>();
  let ready = 0;
  const worker = () => adminTx(async query => {
    await query("set local role service_role");
    if (++ready === 2) gate.resolve();
    await gate.promise;
    return (await query(sql, args())).rows[0].receipt;
  }).finally(gate.resolve); // Release the peer if connection setup fails.
  expect(await Promise.all([worker(), worker()])).toEqual([fresh, fresh]);
  await expect(reserve(id, "b")).rejects.toMatchObject({ code: "HN409" });
  await store(id);
  expect(await reserve()).toMatchObject({ bound: true, existing: { client_id: clientId, uploaded_by: practitionerId } });
  await expect(reserve(id, "b")).rejects.toMatchObject({ code: "HN409" });
  await store(old);
  expect(await reserve(old)).toMatchObject({ bound: false, existing: { client_id: clientId } });
  const result = await adminQuery(
    "select count(*)::int as n from action_replay_internal.photo_uploads where studio_id=$1", [studioId],
  );
  expect(result.rows[0].n).toBe(1);
});
