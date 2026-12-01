-- ================================================= profile username ====
-- Lets users sign up with a username (stored on profiles) and sign in
-- with either their email or their username. Supabase Auth itself only
-- knows email/phone, so username sign-in works by resolving the
-- username to an email client-side (get_email_for_username) and then
-- calling signInWithPassword as usual.

alter table profiles add column username text;

alter table profiles add constraint profiles_username_format
  check (username ~ '^[a-z0-9_]{3,20}$');

create unique index profiles_username_key on profiles (username);

create or replace function handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, username) values (new.id, new.raw_user_meta_data->>'username');
  return new;
end;
$$;

-- security definer: auth.users.email isn't readable by anon/authenticated
-- directly, so this looks it up on their behalf for the one case (username
-- login) where that's needed. Returns null for an unknown username rather
-- than raising, so the client can show the same generic "invalid
-- credentials" error it uses for a wrong password.
create function get_email_for_username(lookup_username text)
returns text
language sql
security definer
set search_path = public
stable
as $$
  select email from auth.users
  where id = (select id from public.profiles where username = lower(lookup_username))
  limit 1;
$$;
