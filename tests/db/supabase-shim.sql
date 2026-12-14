-- TEST ONLY. Fakes the parts of Supabase that supabase/schema.sql relies on, so the real schema
-- can run in plain Postgres (PGlite) without Docker. Never run this on a real project.
--
-- What it fakes:
--   * roles anon, authenticated, service_role (the three roles PostgREST switches to)
--   * schema auth, tables auth.users and auth.identities, auth.uid() / auth.jwt() / auth.role() / auth.email()
--     reading the GUC request.jwt.claims, exactly as Supabase does
--   * Supabase's default privileges: every new table / function / sequence in `public` is granted to
--     anon, authenticated and service_role. schema.sql must revoke these; tests prove it does.

create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;

create schema auth;

-- Only the columns schema.sql and the tests need. Real Supabase has many more.
create table auth.users (
  id                 uuid primary key default gen_random_uuid(),
  email              text,
  raw_app_meta_data  jsonb not null default '{}'::jsonb,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  created_at         timestamptz not null default now()
);

-- One row per login method of a user. Google rows carry the verified address in identity_data.
-- Only the columns schema.sql and the tests need. Like Supabase, clients get no direct access to it.
create table auth.identities (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users(id) on delete cascade,
  provider      text not null,
  identity_data jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now()
);

create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')
  )::jsonb
$$;

create function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;

create function auth.role() returns text language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;

create function auth.email() returns text language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.email', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email')
  )::text
$$;

grant usage on schema auth to anon, authenticated, service_role;
grant execute on all functions in schema auth to anon, authenticated, service_role;

grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
