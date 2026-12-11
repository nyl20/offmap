-- Word-list filter for user-written text: rejects reviews.body and
-- photo_comments.body that contain a slur or strong profanity, BEFORE the row
-- is saved. Runs inside Postgres, so it applies to the web app, the mobile
-- app and any direct API call alike (both apps write straight to Supabase —
-- see packages/db/src/queries.ts), and it costs nothing to run.
--
-- What it does NOT do: catch hateful sentences that avoid listed words,
-- spaced-out spellings ("f u c k"), look-alike Unicode letters, or other
-- languages. The report auto-hide (apply_report_threshold()) stays as the
-- backstop for those. Photos are not covered here at all.
--
-- Rejections raise SQLSTATE 'OMBLK'; PostgREST passes that through as
-- error.code, and packages/db's ContentBlockedError turns it into a friendly
-- message. Existing rows are not rescanned; they're only checked if edited.
--
-- Managing the list later (SQL Editor):
--   insert into blocked_terms (term) values ('someword') on conflict do nothing;
--   delete from blocked_terms where term = 'someword';
-- Terms are lowercase letters (and single spaces for phrases). Plural/verb
-- endings (s, es, ed, ing, in, er, ers) are matched automatically, so only
-- the base word needs listing, unless the term is whole_word_only. Compound words ("bullshit") need their own
-- entry, because matching is on whole words — that's also what keeps
-- "Scunthorpe", "classic" and "cocktail" from being blocked.
--
-- Safe to re-run.

create extension if not exists unaccent with schema extensions;

-- ======================================================= blocked_terms ====

create table if not exists blocked_terms (
  term             text primary key check (term ~ '^[a-z]+( [a-z]+)*$'),
  -- true = match the bare word only, no s/ed/ing/... endings. For short
  -- terms whose endings make innocent words: spic -> spices/spiced,
  -- tard -> tardes (buenas tardes), fag -> Fagin.
  whole_word_only  boolean not null default false,
  added_at         timestamptz not null default now()
);

-- No policies: clients can't read (or download) the list. The filter
-- functions below are security definer, so they can still read it.
alter table blocked_terms enable row level security;

-- Seed list. Deliberately NOT included, because they're normal in this app's
-- event listings, food words, or reclaimed by the communities they name:
-- queer, dyke (Dyke March), gay, homo, trans, drag, burlesque, sex, kink,
-- porn, pussy (Pussy Riot), dick (Moby Dick), cock (Cock & Bull), cum (summa
-- cum laude), gypsy (gypsy jazz), negro (Negro Leagues museum), jap (jap
-- chae), cracker, bastard, prick, ass, crap, damn, hell, piss.
insert into blocked_terms (term) values
  -- strong profanity
  ('fuck'), ('fuckin'), ('fucken'), ('fuckhead'), ('fuckface'), ('fuckwit'),
  ('fuckboy'), ('motherfuck'), ('motherfucker'), ('mofo'), ('fucktard'),
  ('clusterfuck'), ('phuck'), ('stfu'), ('gtfo'),
  ('shit'), ('bullshit'), ('horseshit'), ('dipshit'), ('shithead'),
  ('shithole'), ('shitshow'), ('shitty'), ('batshit'),
  ('cunt'), ('twat'), ('bitch'), ('bitchy'), ('biatch'), ('sonofabitch'),
  ('asshole'), ('arsehole'), ('dumbass'), ('jackass'), ('dickhead'),
  ('wanker'), ('whore'), ('slut'), ('skank'), ('cocksucker'),
  -- racial and ethnic slurs
  ('nigger'), ('nigga'), ('niggah'), ('nigguh'),
  ('jigaboo'), ('porchmonkey'), ('darkie'), ('golliwog'), ('sambo'),
  ('chink'), ('zipperhead'), ('chinaman'),
  ('wetback'), ('beaner'), ('hymie'),
  ('raghead'), ('towelhead'), ('sandnigger'),
  ('redskin'), ('injun'), ('squaw'), ('halfbreed'),
  -- homophobic and transphobic slurs
  ('faggot'), ('fagot'), ('faggy'), ('poofter'),
  ('tranny'), ('trannie'), ('shemale'), ('heshe'),
  -- ableist slurs
  ('retard'), ('mongoloid'), ('spaz'), ('spastic'),
  -- hate slogans
  ('sieg heil'), ('heil hitler'), ('white power'), ('gas the jews')
on conflict (term) do nothing;

insert into blocked_terms (term, whole_word_only) values
  ('fuk', true), ('fuq', true), ('fck', true), ('sht', true), ('btch', true),
  ('spic', true), ('spics', true), ('kike', true), ('kikes', true),
  ('kyke', true), ('gook', true), ('gooks', true), ('coon', true),
  ('coons', true), ('paki', true), ('pakis', true), ('wop', true),
  ('wops', true), ('dago', true), ('dagos', true), ('fag', true),
  ('fags', true), ('tard', true), ('tards', true)
on conflict (term) do nothing;

-- ============================================== normalize_for_filter ====
-- Lowercases, strips accents, undoes common letter-for-digit/symbol swaps
-- (sh1t, $hit, b1tch), joins letters split by
-- . * _ - (f.u.c.k), and squashes 3+ repeated letters (fuuuuck).
--
-- Digit/symbol swaps are applied only to tokens that already contain a real
-- letter, so plain numbers can't turn into words ("455 Broadway" must not
-- become "ass broadway"). "!" and "|" are not mapped: "shit!" would
-- otherwise become "shiti" and slip past the whole-word match.

create or replace function normalize_for_filter(t text)
returns text
language plpgsql
stable
set search_path = public, extensions
as $$
declare
  v_tokens text[];
  v_out text[] := '{}';
  v_tok text;
begin
  if t is null then
    return null;
  end if;

  v_tokens := regexp_split_to_array(lower(extensions.unaccent(t)), '\s+');
  foreach v_tok in array v_tokens loop
    if v_tok ~ '[a-z]' then
      v_tok := translate(v_tok, '013457@$', 'oieastas');
    end if;
    v_out := v_out || v_tok;
  end loop;

  t := array_to_string(v_out, ' ');
  -- join letters split by separators: f.u.c.k -> fuck, he-she -> heshe
  t := regexp_replace(t, '([a-z])[.*_-]+(?=[a-z])', '\1', 'g');
  -- squash runs of 3+ of the same character: fuuuuck -> fuck
  t := regexp_replace(t, '(.)\1{2,}', '\1', 'g');
  return t;
end;
$$;

-- =============================================== contains_blocked_term ====

create or replace function contains_blocked_term(t text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions
as $$
  select exists (
    select 1
    from blocked_terms b, (select normalize_for_filter(t) as n) x
    where x.n ~ ('\m' || b.term
                 || case when b.whole_word_only then '' else '(s|es|ed|ing|in|er|ers)?' end
                 || '\M')
  );
$$;

-- Not callable from the client API: it would let anyone probe the list.
-- The trigger below is security definer, so it still runs as the owner.
revoke execute on function contains_blocked_term(text) from public, anon, authenticated;

-- ================================================ reject_blocked_text ====
-- Shared by reviews and photo_comments; both keep their text in `body`.

create or replace function reject_blocked_text()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if new.body is not null and btrim(new.body) <> '' and contains_blocked_term(new.body) then
    raise exception 'blocked_content'
      using errcode = 'OMBLK',
            hint = 'This text contains language that isn''t allowed.';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_reviews_reject_blocked_text on reviews;
create trigger trg_reviews_reject_blocked_text
  before insert or update of body on reviews
  for each row execute function reject_blocked_text();

drop trigger if exists trg_photo_comments_reject_blocked_text on photo_comments;
create trigger trg_photo_comments_reject_blocked_text
  before insert or update of body on photo_comments
  for each row execute function reject_blocked_text();
