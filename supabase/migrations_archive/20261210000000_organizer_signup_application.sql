-- Organizer application as part of sign-up.
--
-- Before: an organizer created an account, then had to be signed in to fill
-- out /organizer/apply. With email confirmation on, signUp() returns no
-- session, so new organizers were bounced to the sign-in page and had to
-- log in before they could apply.
--
-- Now the sign-up form collects the application up front and sends it as
-- user metadata (options.data.organizer_application = { organizer, application }).
-- handle_new_user() files it as a 'pending' organizer + application row
-- when the auth user is created, with or without a session — the same
-- channel category_order already uses (20261208000000).
--
-- Safety:
--   * Metadata is client-controlled, so only a fixed list of columns is
--     copied. status is forced to 'pending' and verified to false (this
--     function runs as postgres, so organizers_guard treats it as a
--     privileged writer and would otherwise keep whatever was sent).
--     avatar/banner paths, accent, home venue etc. are never read from it.
--   * The organizer insert runs in its own sub-block: any failure (slug
--     taken since the client checked, a CHECK violation) is logged as a
--     warning and skipped, never aborting the sign-up. The metadata is then
--     left in place so /organizer/apply can prefill the form from it.
--   * On success the bulky application key is removed from
--     raw_user_meta_data so it doesn't ride along in every JWT.
--
-- Also adds organizer_slug_available(), so the form can check a page link
-- before submitting — anon can't see pending organizers through RLS.
--
-- Apply AFTER 20261208000000 (this replaces handle_new_user and still
-- writes profiles.category_order). The web app tolerates this migration
-- being missing (it falls back to writing the application itself once a
-- session exists, or prefilling /organizer/apply), but apply it before or
-- with the web deploy so email-confirmation sign-ups get filed right away.

-- jsonb array -> text[]: strings only, trimmed, non-empty, de-duplicated
-- (first occurrence wins), at most p_max items of at most p_max_len chars.
create or replace function jsonb_text_list(p_value jsonb, p_max integer, p_max_len integer)
returns text[]
language sql
immutable
set search_path = public
as $$
  select coalesce(array_agg(v order by first_pos), '{}')
  from (
    select v, min(ord) as first_pos
    from jsonb_array_elements(case when jsonb_typeof(p_value) = 'array' then p_value else '[]'::jsonb end)
           with ordinality as t(elem, ord)
    cross join lateral (select btrim(t.elem #>> '{}') as v) s
    where jsonb_typeof(t.elem) = 'string' and v <> '' and char_length(v) <= p_max_len
    group by v
    order by min(ord)
    limit p_max
  ) as picked;
$$;
revoke all on function jsonb_text_list(jsonb, integer, integer) from public;

-- An http(s) URL of sane length, else null.
create or replace function safe_http_url(p_value text)
returns text
language sql
immutable
set search_path = public
as $$
  select case when btrim(p_value) ~* '^https?://[^\s]+$' and char_length(btrim(p_value)) <= 500 then btrim(p_value) end;
$$;
revoke all on function safe_http_url(text) from public;

create or replace function organizer_slug_available(p_slug text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- The caller's own row doesn't count, so a rejected applicant re-checking
  -- their current link sees it as available.
  select not exists (
    select 1 from organizers where slug = lower(btrim(p_slug)) and id is distinct from auth.uid()
  );
$$;
revoke all on function organizer_slug_available(text) from public;
grant execute on function organizer_slug_available(text) to anon, authenticated;

create or replace function handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  vocab constant text[] := array[
    'Visual Arts & Museums', 'Shopping', 'Music', 'Nightlife', 'Arts & Crafts',
    'Arts & Performance', 'Outdoors & Nature', 'Community & Culture',
    'Talks & Education', 'Wellness', 'Fashion'
  ];
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  ranked text[];
  org jsonb;
  app jsonb;
begin
  -- ---- profile + category ranking (unchanged from 20261208000000) ----
  if jsonb_typeof(meta->'category_order') = 'array' then
    select array_agg(value order by first_pos)
      into ranked
      from (
        select value, min(ord) as first_pos
        from jsonb_array_elements_text(meta->'category_order') with ordinality as t(value, ord)
        where value = any (vocab)
        group by value
      ) as valid;
  end if;

  insert into public.profiles (id, username, category_order)
  values (new.id, meta->>'username', ranked);

  -- ---- organizer application submitted with sign-up ----
  if meta->>'account_type' = 'organizer'
     and jsonb_typeof(meta->'organizer_application') = 'object' then
    org := meta->'organizer_application'->'organizer';
    app := meta->'organizer_application'->'application';

    begin
      if jsonb_typeof(org) <> 'object' or jsonb_typeof(app) <> 'object' then
        raise exception 'organizer_application needs organizer + application objects';
      end if;
      if nullif(app->>'agreed_guidelines_at', '') is null then
        raise exception 'organizer guidelines not agreed';
      end if;

      insert into public.organizers (
        id, slug, display_name, organizer_type, bio, categories,
        website_url, instagram_handle, tiktok_handle, soundcloud_url,
        spotify_url, youtube_url, bandcamp_url, facebook_url,
        status, verified
      ) values (
        new.id,
        lower(btrim(org->>'slug')),
        btrim(org->>'display_name'),
        coalesce(nullif(org->>'organizer_type', ''), 'other'),
        nullif(btrim(org->>'bio'), ''),
        (select coalesce(array_agg(c), '{}') from unnest(jsonb_text_list(org->'categories', 5, 40)) as c where c = any (vocab)),
        safe_http_url(org->>'website_url'),
        nullif(btrim(org->>'instagram_handle'), ''),
        nullif(btrim(org->>'tiktok_handle'), ''),
        safe_http_url(org->>'soundcloud_url'),
        safe_http_url(org->>'spotify_url'),
        safe_http_url(org->>'youtube_url'),
        safe_http_url(org->>'bandcamp_url'),
        safe_http_url(org->>'facebook_url'),
        'pending',
        false
      );

      insert into public.organizer_applications (
        organizer_id, contact_email, contact_phone, event_frequency,
        typical_audience_size, ticketing_platforms, past_event_links,
        venue_relationship, anything_else, agreed_guidelines_at
      ) values (
        new.id,
        coalesce(nullif(btrim(app->>'contact_email'), ''), new.email),
        left(nullif(btrim(app->>'contact_phone'), ''), 40),
        nullif(app->>'event_frequency', ''),
        nullif(app->>'typical_audience_size', ''),
        jsonb_text_list(app->'ticketing_platforms', 12, 60),
        (select coalesce(array_agg(u), '{}') from unnest(jsonb_text_list(app->'past_event_links', 3, 500)) as l(u) where safe_http_url(u) is not null),
        nullif(btrim(app->>'venue_relationship'), ''),
        nullif(btrim(app->>'anything_else'), ''),
        now()
      );
    exception when others then
      raise warning 'handle_new_user: organizer application for % not filed: %', new.id, sqlerrm;
      return new;
    end;

    -- Filed — drop the copy from the user's metadata (kept above on
    -- failure so /organizer/apply can prefill from it).
    begin
      update auth.users
      set raw_user_meta_data = raw_user_meta_data - 'organizer_application'
      where id = new.id;
    exception when others then
      raise warning 'handle_new_user: could not trim organizer_application metadata for %: %', new.id, sqlerrm;
    end;
  end if;

  return new;
end;
$$;
