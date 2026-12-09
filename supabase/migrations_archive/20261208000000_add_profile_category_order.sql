-- ============================================ profile category order ====
-- Lets each user rank the browse categories (picked during sign-up, edited
-- in account settings). The web app sorts the home page's category chips
-- and rails, and Discover's filter pills, by this list. null = never set,
-- so the canonical order from packages/shared/src/categories.ts applies.
--
-- A partial list is allowed: any category missing from it (including one
-- added to the vocabulary later) sorts after the ranked ones, in canonical
-- order — see sortByCategoryOrder() in packages/shared.
--
-- Writable by the user through the existing "Users update own profile"
-- policy; it's a display preference, so self-assignment is the point.
--
-- Safe to apply before or after the web deploy: the web app treats a
-- missing column as "no preference" and only writes it when a user saves.

alter table profiles add column if not exists category_order text[];

alter table profiles drop constraint if exists profiles_category_order_vocab;
alter table profiles add constraint profiles_category_order_vocab
  check (category_order is null or category_order <@ array[
    'Visual Arts & Museums', 'Shopping', 'Music', 'Nightlife', 'Arts & Crafts',
    'Arts & Performance', 'Outdoors & Nature', 'Community & Culture',
    'Talks & Education', 'Wellness', 'Fashion'
  ]::text[]);

-- Sign-up passes the ranking as user metadata (options.data.category_order),
-- which works whether or not email confirmation is on — there's no session
-- to write the profile with until the user confirms. Unknown values and
-- duplicates are dropped here rather than left for the CHECK constraint,
-- because a failing trigger would abort the whole sign-up.
create or replace function handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  ranked text[];
begin
  if jsonb_typeof(new.raw_user_meta_data->'category_order') = 'array' then
    select array_agg(value order by first_pos)
      into ranked
      from (
        select value, min(ord) as first_pos
        from jsonb_array_elements_text(new.raw_user_meta_data->'category_order') with ordinality as t(value, ord)
        where value = any (array[
          'Visual Arts & Museums', 'Shopping', 'Music', 'Nightlife', 'Arts & Crafts',
          'Arts & Performance', 'Outdoors & Nature', 'Community & Culture',
          'Talks & Education', 'Wellness', 'Fashion'
        ]::text[])
        group by value
      ) as valid;
  end if;

  insert into public.profiles (id, username, category_order)
  values (new.id, new.raw_user_meta_data->>'username', ranked);
  return new;
end;
$$;
