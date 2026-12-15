-- ORDER: apply this BEFORE the application change ships
-- HON-142 returning clients. A first-visit booking whose typed address already
-- belongs to a client of the studio stays on its own isolated client (0471: the
-- address is kept only as pending_email, nothing is claimed or disclosed). This
-- records which existing client that address belongs to, and links the isolated
-- booking to that client only after the owner of the address proves it by a
-- verified portal sign-in. Linking moves the isolated client's appointments (and
-- the policy acknowledgements made for them) to the verified client and archives
-- the isolated client with a pointer to it. Signatures, intake and holds stay on
-- the archived record, because they are immutable evidence. Nothing is linked
-- while a booking is still in progress, or when the isolated client has a card,
-- a Stripe customer, a payment, a charge attempt or a clinical session: those
-- stay put and staff see the possible match on the client page.
begin;
set local lock_timeout = '5s';

alter table public.clients
  add column first_visit_match_client_id uuid,
  add column first_visit_linked_client_id uuid,
  add column first_visit_linked_at timestamptz,
  add constraint clients_first_visit_match_same_studio
    foreign key (studio_id, first_visit_match_client_id) references public.clients (studio_id, id)
    on delete set null (first_visit_match_client_id),
  add constraint clients_first_visit_linked_same_studio
    foreign key (studio_id, first_visit_linked_client_id) references public.clients (studio_id, id)
    on delete set null (first_visit_linked_client_id),
  add constraint clients_first_visit_link_isolated
    check ((first_visit_match_client_id is null and first_visit_linked_client_id is null and first_visit_linked_at is null)
           or first_visit_isolated_at is not null),
  add constraint clients_first_visit_linked_pair
    check (first_visit_linked_client_id is null or first_visit_linked_at is not null);

create index clients_first_visit_match_idx
  on public.clients (studio_id, first_visit_match_client_id)
  where first_visit_match_client_id is not null and first_visit_linked_at is null;

-- The existing client that owns an isolated client's pending address. 0471 sets
-- pending_email only when the typed address collides, so this runs only then. The
-- booker is never told: the value is read by staff and by the verified link alone.
create function public.clients_first_visit_match()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.first_visit_isolated_at is null or new.pending_email is null then
    new.first_visit_match_client_id := null;
    return new;
  end if;
  if tg_op = 'UPDATE' and new.pending_email is not distinct from old.pending_email then
    return new;
  end if;
  select e.id into new.first_visit_match_client_id
    from public.clients e
   where e.studio_id = new.studio_id and e.id <> new.id
     and e.normalized_email = lower(btrim(new.pending_email));
  return new;
end;
$$;

create trigger clients_first_visit_match
  before insert or update of pending_email on public.clients
  for each row execute function public.clients_first_visit_match();

-- Outcomes per matched isolated client: linked, booking_in_progress (an open hold;
-- linked at a later sign-in) or needs_staff (money or clinical records; never moved).
-- p_client_id must be the verified, active client of a full portal session that holds the
-- address. An inline-created client who verified that address qualifies; a duplicate
-- that only typed a taken address (email null, pending_email set) never does.
create function public.link_first_visit_to_verified_client(p_studio_id uuid, p_client_id uuid)
returns table (isolated_client_id uuid, result text)
language plpgsql security definer set search_path = '' as $$
declare
  v_email text;
  v_iso uuid;
  v_moved uuid[];
begin
  select c.normalized_email into v_email
    from public.clients c
   where c.id = p_client_id and c.studio_id = p_studio_id
     and c.archived_at is null and c.email is not null
   for update;
  if v_email is null then return; end if;

  for v_iso in
    select c.id from public.clients c
     where c.studio_id = p_studio_id and c.first_visit_match_client_id = p_client_id
       and c.first_visit_linked_at is null and c.archived_at is null
       and c.first_visit_isolated_at is not null and c.email is null
       and lower(btrim(c.pending_email)) = v_email
     order by c.created_at, c.id
     for update
  loop
    isolated_client_id := v_iso;
    if exists (select 1 from public.public_booking_holds h
                where h.client_id = v_iso and h.released_at is null and h.consumed_at is null) then
      result := 'booking_in_progress'; return next; continue;
    end if;
    if exists (select 1 from public.appointment_payments p where p.client_id = v_iso)
       or exists (select 1 from public.payment_charge_attempts a where a.client_id = v_iso)
       or exists (select 1 from public.client_payment_methods m where m.client_id = v_iso)
       or exists (select 1 from public.client_stripe_customers s where s.client_id = v_iso)
       or exists (select 1 from public.stripe_customer_provisioning_attempts s where s.client_id = v_iso)
       or exists (select 1 from public.sessions s where s.client_id = v_iso) then
      result := 'needs_staff'; return next; continue;
    end if;

    with moved as (
      update public.appointments a set client_id = p_client_id
       where a.studio_id = p_studio_id and a.client_id = v_iso
      returning a.id
    )
    select coalesce(array_agg(moved.id), '{}') into v_moved from moved;
    update public.appointment_policy_acknowledgements k set client_id = p_client_id
     where k.studio_id = p_studio_id and k.client_id = v_iso and k.appointment_id = any(v_moved);
    -- An UPDATE does not fire 0470's insert trigger, so a moved booking clears the
    -- destination's first-booking state the same way a new one would.
    if cardinality(v_moved) > 0 then
      update public.clients c set awaiting_first_booking = false
       where c.id = p_client_id and c.studio_id = p_studio_id and c.awaiting_first_booking;
    end if;
    update public.client_portal_sessions ps set revoked_at = now()
     where ps.client_id = v_iso and ps.revoked_at is null;
    update public.clients c
       set first_visit_linked_client_id = p_client_id, first_visit_linked_at = now(), archived_at = now()
     where c.id = v_iso;
    result := 'linked'; return next;
  end loop;
end;
$$;

-- Existing isolated clients whose pending address already belongs to a client.
update public.clients i
   set first_visit_match_client_id = e.id
  from public.clients e
 where i.first_visit_isolated_at is not null and i.pending_email is not null
   and i.first_visit_match_client_id is null
   and e.studio_id = i.studio_id and e.id <> i.id
   and e.normalized_email = lower(btrim(i.pending_email));

revoke all on function public.clients_first_visit_match() from public, anon, authenticated, service_role;
revoke all on function public.link_first_visit_to_verified_client(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.link_first_visit_to_verified_client(uuid, uuid) to service_role;

commit;
