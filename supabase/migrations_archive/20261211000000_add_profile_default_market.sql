-- ============================================ profile default city ====
-- Lets every user (explorers and organizers) pick the city the site opens
-- to while they're signed in. Asked on the sign-up form, editable in account
-- settings. The header's city switcher still works for browsing another city
-- in the moment; the next page load goes back to the default.
--
-- Values are MarketSlugs from packages/shared/src/markets.ts — keep the
-- CHECK list (and the `markets` array in handle_new_user below) in sync when
-- a market is added. null = never set: the browser's last-picked city (or
-- the site default, nyc) applies, same as signed out.
--
-- Writable by the user through the existing "Users update own profile"
-- policy; it's a display preference, so self-assignment is the point.
--
-- Apply AFTER 20261210000000: this replaces handle_new_user() again, and
-- relies on jsonb_text_list()/safe_http_url() defined there. The body below
-- is 20261210's unchanged except for the default_market lines.
--
-- Safe before or after the web deploy: the web app treats a missing column
-- as "no preference" and falls back to user_metadata.default_market.

alter table profiles add column if not exists default_market text;

alter table profiles drop constraint if exists profiles_default_market_valid;
alter table profiles add constraint profiles_default_market_valid
  check (default_market is null or default_market in ('nyc', 'metro-detroit'));

-- Sign-up passes the city as user metadata (options.data.default_market),
-- which works with or without email confirmation.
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
  markets constant text[] := array['nyc', 'metro-detroit'];
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  ranked text[];
  home_market text;
  org jsonb;
  app jsonb;
begin
  -- ---- profile + category ranking + default city ----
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

  -- Unknown slugs are dropped (null = never set) rather than left for the
  -- CHECK constraint, because a failing trigger would abort the sign-up.
  if meta->>'default_market' = any (markets) then
    home_market := meta->>'default_market';
  end if;

  insert into public.profiles (id, username, category_order, default_market)
  values (new.id, meta->>'username', ranked, home_market);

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
