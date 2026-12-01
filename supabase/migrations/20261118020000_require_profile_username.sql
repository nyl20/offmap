-- Make username mandatory now that it's a real signup field (no users
-- exist yet, so there are no null usernames to backfill).

alter table profiles alter column username set not null;
