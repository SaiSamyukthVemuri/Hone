import { PGlite } from "@electric-sql/pglite";

if (!process.send) throw new Error("Requires the intake restart test");
const [dir, studio, actor, client, key, digest] = process.argv.slice(2);
const pg = new PGlite(dir);
const form = (
  await pg.query("select public.issue_staff_intake_once($1,$2,$3,$4,false,$5) receipt", [
    studio,
    actor,
    client,
    key,
    digest,
  ])
).rows[0].receipt;
const reservation = (
  await pg.query("select public.reserve_intake_resend($1,$2,$3,$4,$5,clock_timestamp(),$6) receipt", [
    studio,
    actor,
    key,
    client,
    form.id,
    digest,
  ])
).rows[0].receipt;
await pg.close();
process.once("message", () => {
  throw new Error("Unexpected dispatch before termination");
});
process.send({ form, reservation });
