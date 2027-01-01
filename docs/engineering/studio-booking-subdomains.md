# Studio booking subdomains

A client opens `https://orchid.hone.care` and the browser follows one temporary
redirect to `https://hone.care/book/orchid`. The address bar then shows the
existing booking page. The studio's saved booking slug is the source of truth.
Signup and existing studios use the same rule. No studio data changes.

A booking host accepts GET and HEAD at the root. The destination is fixed to
the production origin. Parameters and cookies do not select the studio.
The redirect drops query strings. The existing page determines whether a
studio exists, whether clients can book and whether to show the waitlist.
Portal sessions, card collection and provider callbacks remain on their current
origin. Existing messages, links and QR codes keep working. As before,
changing a saved slug retires links that use its previous value.

## Before activation

Keep the feature off until the exact release has passed CI and review. Domain,
DNS and production environment changes require separate operator approval.
Verify the Vercel project by its apex domain `hone.care` (currently
`hone-z2uf`). Keep the apex, www redirect, current nameservers, email and
provider records in place. Leave previews and Kappa unchanged.

1. Have the authorized operator review **all** studio slugs against the current
   DNS inventory, including explicit records that would override a wildcard.
   Hold activation if an address is already in use. Check for exceptional
   slugs with this read-only inventory on the verified target.

   ```sql
   select slug
   from public.studios
   where slug is null or char_length(slug) > 63
      or slug like 'xn--%' or public.hone_studio_slug_is_reserved(slug)
      or slug in ('kappa','staging','preview','dev','test','smtp','imap',
                  'pop','mx','ns1','ns2','twilio')
   order by slug;
   ```

2. Resolve any missing slug before enabling. For a reserved or overlong slug,
   configure a unique address under the protected `hone-studio-` prefix in
   server-only `HONE_BOOKING_SUBDOMAIN_EXCEPTIONS`. For example,
   `hone-studio-orchid=mail,hone-studio-rose=preview`. Use the whole slug, no
   spaces and at most 63 characters per hostname label. Invalid or duplicate
   pairs disable the entire exception list. Ordinary studio slugs cannot be
   remapped. Unmapped exceptions retain their path link. Repeat this check
   on exceptional new signups and slug edits. Never truncate a slug.
3. Set production `HONE_BOOKING_SUBDOMAINS=verify` and redeploy the reviewed
   tree. Confirm `VERCEL_ENV=production` and
   `NEXT_PUBLIC_APP_ORIGIN=https://hone.care`. This accepts the new links
   while continuing to display the existing ones.
4. Attach `*.hone.care` to the same production project and use
   [Vercel's external DNS instructions](https://vercel.com/docs/domains/working-with-domains/add-a-domain#use-wildcard-domains-with-an-external-dns-provider).
   Confirm no other certificate issuer needs the same ACME challenge before
   delegating it. Verify the displayed record values with the DNS provider,
   then wait for wildcard verification and valid TLS.

## Verification and rollout

- Run `npm test -- tests/lib/booking/studio-subdomains.test.ts tests/components/copy-controls.test.ts`.
- Check each approved hostname over HTTPS without cookies. For example,
  `curl -sSI https://orchid.hone.care/` should return 307, a Location of
  `https://hone.care/book/orchid`, no Set-Cookie and private, no-store.
  Require exactly one matching destination per studio before switching on.
- Check the old link directly and through the alias for two separate studios.
  Confirm the same studio, services and admission behavior. A nonexistent
  slug must end at the booking page's 404. Check that a reserved host and
  a portal path on a booking host return 404. Verify apex and www separately.
- After sign-off, set `HONE_BOOKING_SUBDOMAINS=on` and redeploy. Check the
  displayed link and clipboard in Booking, Availability, Launch and onboarding.
  Test booking through completion only with an isolated synthetic stack.
  Monitor redirect errors and booking failures without logging URLs or tokens.

## Rollback

Revert to `verify` and redeploy to restore the old links in the UI while
honoring shared addresses. For an incorrect destination, disable immediately
by unsetting the flag and redeploying. This returns 404 on booking hosts.
Remove the wildcard routing before rolling back to a build without the host
guard. Never remove unrelated DNS records. No database rollback is required.
