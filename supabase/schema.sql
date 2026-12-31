-- Attendance app: Supabase schema. Interface: docs/CONTRACT.md, sections 3 to 9.
-- Run top to bottom in the Supabase SQL editor. Safe to re-run.
-- Then run supabase/first_hr.sql once to create the first HR profile.
-- One transaction: a failed run changes nothing (no new function is left with Supabase's default grants).
begin;

create schema if not exists private;  -- not in the API's exposed schemas

-- ===========================================================================
-- Limits and time zone: edit the values here, then re-run this file.
-- ===========================================================================
create or replace function private.write_limit() returns int language sql immutable set search_path = '' as 'select 30';   -- calls per user per minute, all write RPCs together
create or replace function private.read_limit()  returns int language sql immutable set search_path = '' as 'select 60';   -- calls per user per minute, all read RPCs together
create or replace function private.link_limit()  returns int language sql immutable set search_path = '' as 'select 10';   -- link_profile calls per user per minute (every page load signs in)
create or replace function private.max_rows()    returns int language sql immutable set search_path = '' as 'select 500';  -- rows per save_day call
create or replace function private.max_days()    returns int language sql immutable set search_path = '' as 'select 366';  -- longest read range; how far HR's save_day may be from today
create or replace function private.sup_days()    returns int language sql immutable set search_path = '' as 'select 7';    -- supervisors save only today - 7 .. today
create or replace function private.sup_codes()   returns text[] language sql immutable set search_path = '' as $$ select '{P,A,OD}'::text[] $$;  -- the only codes a supervisor may set or replace (save_day)
create or replace function private.max_page()    returns int language sql immutable set search_path = '' as 'select 1000'; -- largest get_audit p_limit
create or replace function private.max_accuracy() returns int language sql immutable set search_path = '' as 'select 150';  -- a position worse than this many metres is location_unclear
create or replace function private.position_days() returns int language sql immutable set search_path = '' as 'select 90';  -- spec N8: a saved check-in position is erased once its day is more than this many days old
create or replace function private.code_minutes()   returns int language sql immutable set search_path = '' as 'select 10';   -- spec O13: a zone-delete code, and its email, last this long
create or replace function private.code_tries()     returns int language sql immutable set search_path = '' as 'select 5';    -- spec O13: the wrong tries that end a code
create or replace function private.codes_per_hour() returns int language sql immutable set search_path = '' as 'select 5';    -- spec O13: delete codes one person may ask for in an hour
create or replace function private.codes_per_day()  returns int language sql immutable set search_path = '' as 'select 10';   -- spec O13 (T-160): delete codes one person may ask for in an India day
create or replace function private.mails_per_day()  returns int language sql immutable set search_path = '' as 'select 80';   -- spec O13: code emails the app sends in an India day (a free Google account sends 100)
create or replace function private.mail_takes()     returns int language sql immutable set search_path = '' as 'select 120';  -- spec O14: mail_take calls an hour (the script calls once a minute)
create or replace function private.out_secs()     returns int language sql immutable set search_path = '' as 'select 60';   -- ping_location: outside this long before the automatic check-out
create or replace function private.corr_days()    returns int language sql immutable set search_path = '' as 'select 31';   -- request_correction: how many days back a day may be corrected
-- Go-live dates: the master sets the final ones at release (one constant each; re-run this file after changing one).
create or replace function private.sunday_rule_from() returns date language sql immutable set search_path = '' as $$ select date '2026-12-18' $$;  -- slice O's go-live: from this day a Sunday worked earns comp-off for labourers only
create or replace function private.m_live_from() returns date language sql immutable set search_path = '' as $$ select date '2026-12-18' $$;  -- spec M's go-live: the 9:00 to 6:30 PM work rule starts
create or replace function private.p_live_from() returns date language sql immutable set search_path = '' as $$ select date '2026-12-18' $$;  -- slice P's go-live (also the first day of the automatic Absent): part-year allowances for joiners from this day
-- Free text is plain text: no control characters (newline and tab too), and no invisible or direction characters
-- (zero-width space, bidi marks, overrides and isolates, line/paragraph separators, BOM, tag characters). ZWNJ and ZWJ (U+200C, U+200D) stay allowed: Hindi and Malayalam keyboards insert them. Null passes. Used by request_correction, save_day and upsert_zone.
create or replace function private.plain(t text) returns boolean language sql immutable set search_path = '' as
$$ select coalesce(t !~ '[\u0001-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb\U000e0000-\U000e007f]', true) $$;
create or replace function private.tz()          returns text language sql immutable set search_path = '' as $$ select 'Asia/Kolkata' $$; -- the company's "today"
create or replace function private.today()       returns date language sql stable set search_path = '' as $$ select (now() at time zone private.tz())::date $$;

-- ===========================================================================
-- Tables
-- ===========================================================================
create table if not exists public.profiles (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid unique references auth.users(id) on delete set null,  -- set on first Google login
  email         text unique not null check (email = lower(btrim(email)) and email ~ '^[^@\s]+@[^@\s]+$'),
  full_name     text not null check (char_length(full_name) between 1 and 100),
  emp_code      text unique not null check (char_length(emp_code) between 1 and 20),
  department    text,
  role          text not null default 'employee' check (role in ('hr', 'supervisor', 'employee')),
  supervisor_id uuid references public.profiles(id),
  wfh_eligible  boolean not null default false,
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);

-- Length limits added after the first release: guarded, so a re-run on a live table adds each one once.
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.profiles'::regclass and conname = 'profiles_email_max') then
    alter table public.profiles add constraint profiles_email_max check (char_length(email) <= 254);
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.profiles'::regclass and conname = 'profiles_department_max') then
    alter table public.profiles add constraint profiles_department_max check (char_length(department) <= 100);
  end if;
end $$;

-- Date of joining and phone, shown on the Excel attendance sheet. Added after the first release: guarded, re-runnable.
alter table public.profiles add column if not exists doj date;
alter table public.profiles add column if not exists phone text;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.profiles'::regclass and conname = 'profiles_phone_check') then
    alter table public.profiles add constraint profiles_phone_check
      check (phone ~ '^[0-9+() -]{5,20}$' and length(regexp_replace(phone, '\D', '', 'g')) between 5 and 15);
  end if;
end $$;

create table if not exists public.status_codes (
  code          text primary key check (code ~ '^[A-Z]{1,6}$'),
  label         text not null check (char_length(label) between 1 and 50),
  present_value numeric(2,1) not null default 0 check (present_value in (0, 0.5, 1)),
  is_comp_off   boolean not null default false,
  active        boolean not null default true,
  sort          int not null default 100
);

create table if not exists public.attendance (
  id          bigint generated always as identity primary key,
  employee_id uuid not null references public.profiles(id),
  att_date    date not null,
  status      text not null references public.status_codes(code),
  note        text check (char_length(note) <= 500),
  marked_by   uuid references public.profiles(id),
  updated_at  timestamptz not null default now(),
  unique (employee_id, att_date)
);
create index if not exists attendance_date_idx on public.attendance (att_date);  -- the daily marking grid

-- One check-in, one lunch and one check-out per person per day. Times come from the server clock only (the RPCs below).
create table if not exists public.checkins (
  id          bigint generated always as identity primary key,
  employee_id uuid not null references public.profiles(id),
  att_date    date not null,
  check_in    timestamptz not null default now(),
  lunch_start timestamptz,
  lunch_end   timestamptz,
  check_out   timestamptz,
  unique (employee_id, att_date),
  constraint checkins_lunch_start_after_in check (lunch_start is null or lunch_start >= check_in),
  constraint checkins_lunch_end_after_start check (lunch_end is null or (lunch_start is not null and lunch_end >= lunch_start)),
  constraint checkins_out_after_in_and_lunch check (check_out is null or (check_out >= check_in and (lunch_start is null or lunch_end is not null) and (lunch_end is null or check_out >= lunch_end)))
);

create index if not exists checkins_date_idx on public.checkins (att_date);  -- the reports query by date range

-- Places where check-in is allowed. kind, fixed at creation by the maker's role: 'hr' zones are for everyone or for chosen
-- people, 'team' zones for a supervisor's whole team or chosen members of it (scope 'everyone', 'team' or 'people', spec R1).
-- RPCs only (no policy). Of a person's positions only the one at the day's first check-in is kept (public.checkins in_lat,
-- in_lng, in_accuracy_m: HR's and the person's supervisor's only, erased after private.position_days()); pings and check-outs are compared, never stored.
create table if not exists public.zones (
  id         bigint generated always as identity primary key,
  name       text not null check (name = btrim(name) and char_length(name) between 1 and 60),
  lat        double precision not null check (lat between -90 and 90),
  lng        double precision not null check (lng between -180 and 180),
  radius_m   int not null default 150 check (radius_m between 100 and 2000),
  scope      text not null,  -- checked together with kind: zones_kind_scope
  active     boolean not null default true,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now()
);
-- Spec O5: a zone is deleted softly, only by zone_delete_finish (an emailed code first). A deleted zone never applies, is
-- never listed and can't be edited; check-ins keep pointing at it, so their zone name still shows.
alter table public.zones add column if not exists deleted_at timestamptz;
alter table public.zones add column if not exists deleted_by uuid references public.profiles(id);
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.zones'::regclass and conname = 'zones_deleted_whole') then
    alter table public.zones add constraint zones_deleted_whole check ((deleted_at is null) = (deleted_by is null));
  end if;
end $$;

alter table public.checkins add column if not exists in_zone_id     bigint references public.zones(id);  -- the zone checked in from
alter table public.checkins add column if not exists auto_out       boolean not null default false;      -- check_out was set by ping_location
alter table public.checkins add column if not exists last_inside_at timestamptz;                         -- last ping inside a zone
alter table public.checkins add column if not exists first_out_at   timestamptz;                         -- first ping outside, since last inside
alter table public.checkins add column if not exists away_secs int not null default 0 check (away_secs >= 0);  -- spec M: switched-OFF time between the first ON and the last OFF
alter table public.checkins add column if not exists on_at     timestamptz;  -- spec M: when the current or last ON started (null on rows before spec M: check_in)
-- Spec N4: the position the phone sent at the day's first check-in, if usable (private.position_ok), else null. Read by HR
-- and the person's supervisor only (private.position_json, spec O7); private.night_close() erases it once the day is older than private.position_days().
alter table public.checkins add column if not exists in_lat        double precision check (in_lat between -90 and 90);
alter table public.checkins add column if not exists in_lng        double precision check (in_lng between -180 and 180);
alter table public.checkins add column if not exists in_accuracy_m double precision check (in_accuracy_m >= 0);  -- metres
alter table public.checkins add column if not exists by_app boolean not null default false;  -- spec S4: the current or last ON came from the app
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.checkins'::regclass and conname = 'checkins_position_whole') then
    alter table public.checkins add constraint checkins_position_whole
      check ((in_lat is null) = (in_lng is null) and (in_lat is null) = (in_accuracy_m is null));  -- all three or none
  end if;
end $$;

-- Spec R1: the kind. A writer that leaves it out (older code, tests) gets it from the scope: 'everyone' is HR's, 'team' a
-- supervisor's. Zones made before spec R get it the same way, once.
alter table public.zones add column if not exists kind text;
create or replace function private.zone_kind() returns trigger language plpgsql set search_path = '' as $$
begin
  new.kind := coalesce(new.kind, case new.scope when 'everyone' then 'hr' when 'team' then 'team' end);
  return new;
end $$;
drop trigger if exists zones_kind on public.zones;
create trigger zones_kind before insert on public.zones for each row execute function private.zone_kind();
create or replace function private.migrate_zone_kind() returns void
language sql security definer set search_path = '' as $$
  update public.zones set kind = case scope when 'team' then 'team' else 'hr' end where kind is null;
$$;
select private.migrate_zone_kind();
do $$
begin
  alter table public.zones drop constraint if exists zones_scope_check;  -- before spec R: 'everyone' or 'team'
  if not exists (select 1 from pg_constraint where conrelid = 'public.zones'::regclass and conname = 'zones_kind_scope') then
    alter table public.zones add constraint zones_kind_scope check (kind is not null
      and ((kind = 'hr' and scope in ('everyone', 'people')) or (kind = 'team' and scope in ('team', 'people'))));
  end if;
end $$;

-- Spec R1: who a 'people' zone is for. RPCs only (RLS on, no policy, no grant). One key column, so the backup pages it as any table.
create table if not exists public.zone_people (
  id        bigint generated always as identity primary key,
  zone_id   bigint not null references public.zones(id),
  person_id uuid not null references public.profiles(id),
  unique (zone_id, person_id)
);
alter table public.zone_people enable row level security;

-- The ids of a zone's chosen people, by name; null when it has none.
create or replace function private.zone_people_of(p_zone bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_agg(zp.person_id order by p.full_name, p.id)
    from public.zone_people zp join public.profiles p on p.id = zp.person_id where zp.zone_id = p_zone
$$;

-- Spec N6, O7: a saved position is read by HR (the owner too) and by the supervisor of the person who checked in, never by
-- that supervisor for their own row or another team's. Every reply that carries check-in rows or times drops
-- private.position_keys() and adds position_json(), which is '{}' for anyone else: for them the keys are absent.
create or replace function private.position_keys() returns text[] language sql immutable set search_path = '' as $$ select '{in_lat,in_lng,in_accuracy_m}'::text[] $$;
create or replace function private.position_json(c public.checkins, p_me public.profiles) returns jsonb
language sql stable set search_path = '' as $$
  select case when p_me.role = 'hr'
                or (p_me.role = 'supervisor' and c.employee_id <> p_me.id
                    and exists (select 1 from public.profiles t where t.id = c.employee_id and t.supervisor_id = p_me.id))
              then jsonb_build_object('in_lat', c.in_lat, 'in_lng', c.in_lng, 'in_accuracy_m', c.in_accuracy_m) else '{}'::jsonb end
$$;

-- Append-only: written only by the trigger and RPCs below; no role but the owner may change it.
create table if not exists public.attendance_audit (
  id          bigint generated always as identity primary key,
  changed_at  timestamptz not null default now(),
  changed_by  uuid references public.profiles(id),  -- null = SQL editor / service role
  action      text not null check (action in ('insert', 'update', 'delete', 'role_change', 'team_change',
                                              'profile_change', 'active_change', 'code_change', 'link', 'zone_change', 'checkin_change')),
  employee_id uuid references public.profiles(id),
  att_date    date,
  old_value   text,  -- e.g. 'P' or 'P: note text'
  new_value   text
);

-- Guarded, so a re-run on a live table changes the action list once (zone_change came with zones, checkin_change with corrections).
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.attendance_audit'::regclass and contype = 'c'
                  and pg_get_constraintdef(oid) like '%checkin_change%') then
    alter table public.attendance_audit drop constraint if exists attendance_audit_action_check;
    alter table public.attendance_audit add constraint attendance_audit_action_check check (action in
      ('insert', 'update', 'delete', 'role_change', 'team_change', 'profile_change', 'active_change', 'code_change', 'link', 'zone_change', 'checkin_change'));
  end if;
end $$;

-- "Fix my times": a person asks for one of their check-in times on a day to be changed; a supervisor (their team) or HR decides.
-- RPCs only (no policy). Approving writes the time into checkins (see decide_correction) and leaves a checkin_change audit row.
create table if not exists public.correction_requests (
  id          bigint generated always as identity primary key,
  employee_id uuid not null references public.profiles(id),
  att_date    date not null,
  field       text not null check (field in ('check_in', 'lunch_start', 'lunch_end', 'check_out')),
  new_time    timestamptz not null,
  reason      text not null check (reason = btrim(reason) and char_length(reason) between 1 and 300),
  status      text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  decided_by  uuid references public.profiles(id),
  decided_at  timestamptz,
  created_at  timestamptz not null default now(),
  check ((status = 'pending' and decided_by is null and decided_at is null) or (status <> 'pending' and decided_by is not null and decided_at is not null))
);
create unique index if not exists correction_requests_one_pending on public.correction_requests (employee_id, att_date, field) where status = 'pending';

create table if not exists private.rate_log (
  user_id   uuid not null,
  rpc       text not null,  -- rate class: 'write', 'read' or 'link'; 'backup' or 'mail' under the nil uuid (check_backup_key)
  called_at timestamptz not null default now()
);
create index if not exists rate_log_idx on private.rate_log (user_id, rpc, called_at);

insert into public.status_codes (code, label, present_value, is_comp_off, sort) values
  ('P',    'Present',          1,   false, 10),
  ('A',    'Absent',           0,   false, 20),
  ('WFH',  'Work from home',   1,   false, 30),
  ('OD',   'On duty',          1,   false, 40),
  ('PERM', 'Permission',       1,   false, 50),
  ('HL',   'Half-day leave',   0.5, false, 60),
  ('CL',   'Casual leave',     0,   false, 70),
  ('SL',   'Sick leave',       0,   false, 80),
  ('LOP',  'Loss of pay',      0,   false, 90),
  ('CO',   'Comp-off',         0,   true,  100),
  ('HOL',  'Holiday / Sunday', 0,   false, 110)
on conflict (code) do nothing;

-- ===========================================================================
-- Private helpers
-- ===========================================================================

-- Caller's active linked profile id, or null. Never raises: used by RLS policies.
create or replace function private.my_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.profiles where user_id = auth.uid() and active
$$;

-- Caller's active linked profile, else not_registered / inactive. First step of every RPC but ping and link_profile.
create or replace function private.me() returns public.profiles
language plpgsql stable security definer set search_path = '' as $$
declare r public.profiles;
begin
  select * into r from public.profiles where user_id = auth.uid();
  if not found then raise exception 'not_registered'; end if;
  if not r.active then raise exception 'inactive'; end if;
  return r;
end $$;

-- me(), then forbidden unless the caller is HR.
create or replace function private.require_hr() returns public.profiles
language plpgsql stable security definer set search_path = '' as $$
declare r public.profiles := private.me();
begin
  if r.role <> 'hr' then raise exception 'forbidden'; end if;
  return r;
end $$;

-- Visibility rule: HR sees all, supervisor sees self + own team, employee sees self, inactive/unlinked see nothing.
create or replace function private.can_see(p_target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles c
    where c.user_id = auth.uid() and c.active
      and (c.role = 'hr' or c.id = p_target
           or (c.role = 'supervisor' and exists (
                 select 1 from public.profiles t where t.id = p_target and t.supervisor_id = c.id)))
  )
$$;

-- Sliding one-minute window per user and class ('write', 'read' or 'link').
-- The per-user lock makes parallel calls wait, so they cannot all read the same count.
-- shortcut: a failing call rolls back its own log row, so only successful calls count; fine while failed calls change nothing.
create or replace function private.check_rate(p_class text, p_max int) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 0));
  delete from private.rate_log where user_id = auth.uid() and called_at < now() - interval '1 minute';
  if (select count(*) from private.rate_log where user_id = auth.uid() and rpc = p_class) >= p_max then
    raise exception 'rate_limited';
  end if;
  insert into private.rate_log (user_id, rpc) values (auth.uid(), p_class);
end $$;

-- Locks every active HR row in id order. set_role, set_active and set_owner take it before their target row, and both guards
-- take it again (a no-op then), so two of these calls always queue in one order and never deadlock (slice L, security M2).
create or replace function private.lock_hr() returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform 1 from public.profiles where role = 'hr' and active order by id for update;
end $$;

-- Raises last_hr unless an active HR other than p_profile remains.
-- Locks every active HR row first, so two HRs cannot remove each other at the same moment.
create or replace function private.guard_last_hr(p_profile uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.lock_hr();
  if not exists (select 1 from public.profiles where role = 'hr' and active and id <> p_profile) then
    raise exception 'last_hr';
  end if;
end $$;

-- Great-circle distance in metres (haversine, mean earth radius), no extension needed.
create or replace function private.dist_m(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision)
returns double precision language sql immutable set search_path = '' as $$
  select 2 * 6371008.8 * asin(least(1, sqrt(
      power(sin(radians(lat2 - lat1) / 2), 2)
    + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2))))
$$;

-- A usable position: all three present, on the globe, accuracy within private.max_accuracy().
create or replace function private.position_ok(p_lat double precision, p_lng double precision, p_accuracy double precision)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_lat between -90 and 90 and p_lng between -180 and 180
                  and p_accuracy between 0 and private.max_accuracy(), false)
$$;

-- The zones that apply to a person: active, not deleted, for everyone or the whole team or with the person chosen (spec R1).
-- A team zone (whole team or chosen) counts only while the person's supervisor made it and is an active supervisor, so
-- a supervisor's own zones never apply to the supervisor, and a person moved to another team loses them.
create or replace function private.zones_for(p_person uuid) returns setof public.zones
language sql stable security definer set search_path = '' as $$
  select z.* from public.zones z
  where z.active and z.deleted_at is null
    and (z.scope <> 'people' or exists (select 1 from public.zone_people zp where zp.zone_id = z.id and zp.person_id = p_person))
    and (z.kind = 'hr'
         or (z.created_by = (select p.supervisor_id from public.profiles p where p.id = p_person)
             and exists (select 1 from public.profiles s where s.id = z.created_by and s.role = 'supervisor' and s.active)))
$$;

create or replace function private.zone_json(z public.zones, p_me public.profiles) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', z.id, 'name', z.name, 'lat', z.lat, 'lng', z.lng, 'radius_m', z.radius_m,
    'scope', z.scope, 'kind', z.kind, 'active', z.active, 'created_by', z.created_by,
    'created_by_name', (select p.full_name from public.profiles p where p.id = z.created_by),
    'can_edit', e.can_edit)
    || case when z.scope = 'people' and e.can_edit then jsonb_build_object('people', coalesce(private.zone_people_of(z.id), '[]')) else '{}' end
  from (select p_me.role = 'hr' or (z.created_by = p_me.id and z.kind = 'team') as can_edit) e  -- people: only to who may edit
$$;

-- One audit row per attendance change. Values look like 'P' or 'P: note'.
create or replace function private.audit_attendance() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.attendance_audit (changed_by, action, employee_id, att_date, old_value, new_value)
  values ((select id from public.profiles where user_id = auth.uid()), lower(tg_op),
          coalesce(new.employee_id, old.employee_id), coalesce(new.att_date, old.att_date),
          old.status || coalesce(': ' || old.note, ''), new.status || coalesce(': ' || new.note, ''));
  return null;
end $$;

create or replace trigger audit_changes after insert or update or delete on public.attendance
  for each row execute function private.audit_attendance();

-- ===========================================================================
-- RPCs (errors: docs/CONTRACT.md section 8)
-- ===========================================================================

create or replace function public.ping() returns text
language sql stable security invoker set search_path = '' as $$ select 'ok'::text $$;

-- The email comes from the caller's verified Google identity, never from the JWT email claim (an Auth email change could forge it).
create or replace function public.link_profile() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.profiles; v_email text;
begin
  if auth.uid() is null or coalesce(auth.jwt() -> 'app_metadata' ->> 'provider', '') <> 'google' then
    raise exception 'not_registered';
  end if;
  -- After the uid check (check_rate needs a uid), before any profile read. A failed call rolls back its own count.
  perform private.check_rate('link', private.link_limit());
  select * into r from public.profiles where user_id = auth.uid();
  if not found then
    select lower(i.identity_data ->> 'email') into v_email
      from auth.identities i
     where i.user_id = auth.uid() and i.provider = 'google' and i.identity_data ->> 'email_verified' = 'true'
     order by i.created_at
     limit 1;
    update public.profiles set user_id = auth.uid()
     where email = v_email and user_id is null and active
     returning * into r;
    if not found then raise exception 'not_registered'; end if;
    insert into public.attendance_audit (changed_by, action, employee_id, new_value)
    values (r.id, 'link', r.id, jsonb_build_object('email', r.email, 'auth_user', auth.uid())::text);
  elsif not r.active then
    raise exception 'inactive';
  end if;
  return to_jsonb(r) - 'user_id' - 'created_at';
end $$;

create or replace function public.get_attendance(p_from date, p_to date, p_employee uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform private.me();
  perform private.check_rate('read', private.read_limit());
  if p_from is null or p_to is null then raise exception 'invalid_input'; end if;
  if p_to < p_from or p_to - p_from > private.max_days() then raise exception 'range_too_large'; end if;
  if p_employee is not null and not private.can_see(p_employee) then raise exception 'forbidden'; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(a) - 'id' order by a.att_date, a.employee_id)
    from public.attendance a
    where a.att_date between p_from and p_to
      and (p_employee is null or a.employee_id = p_employee)
      and a.employee_id in (select p.id from public.profiles p where private.can_see(p.id))
  ), '[]');
end $$;

-- Earned and used: private.comp_off_earned and private.comp_off_used (slice O's block, the owner's rule); used = rows whose code is_comp_off (same rule as compOffBalance).
create or replace function public.get_comp_off(p_employee uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform private.me();
  perform private.check_rate('read', private.read_limit());
  if p_employee is not null and not private.can_see(p_employee) then raise exception 'forbidden'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('employee_id', x.id, 'earned', x.earned, 'used', x.used,
                                        'balance', x.earned - x.used) order by x.id)
    from (
      select p.id, private.comp_off_earned(p.id) as earned, private.comp_off_used(p.id) as used  -- the rule: slice O's block
      from public.profiles p
      where (p_employee is null or p.id = p_employee) and private.can_see(p.id)
    ) x
  ), '[]');
end $$;

-- Check-in, lunch and check-out for the caller, today (Asia/Kolkata), by the server clock. Each returns today's row
-- without its id (check_in and ping_location add zone_name).
-- check_in is the ON switch (spec M): after an OFF it switches ON again, with the same checks; from private.auto_out_min()
-- only labourers may (checkin_closed). The first ON also marks P, unless that day already has a mark (a supervisor's mark stays) or it is a Sunday or a holiday.
-- When a zone applies to the caller the position must be inside one, else out_of_zone and nothing is written.
-- Someone allowed to work from home gets WFH instead of a refusal. The day's first ON also saves a usable position, any
-- role, WFH, OD and permission too (spec N4, N5); later ONs only compare it.
-- Spec S4: while private.app_only() is on, only the app checks in (p_app = true), unless HR ticked the person (web_checkin);
-- else use_app. by_app keeps where each ON came from.
-- The switch ships off. The owner turns it on, once staff have the app, with one line in the SQL Editor (and 'select false' turns
-- it off again):  create or replace function private.app_only() returns boolean language sql stable set search_path = '' as 'select true';
-- It is made only when missing, so re-running this file keeps the owner's choice.
do $$
begin
  if to_regprocedure('private.app_only()') is null then
    create function private.app_only() returns boolean language sql stable set search_path = '' as 'select false';
  end if;
end $$;
drop function if exists public.check_in();  -- step A's version; the one below has defaults, so a no-argument call still works
drop function if exists public.check_in(double precision, double precision, double precision);  -- before spec S4 (no p_app)
create or replace function public.check_in(p_lat double precision default null, p_lng double precision default null,
                                           p_accuracy double precision default null, p_app boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me     public.profiles := private.me();
  v_row    public.checkins;
  v_zone   public.zones;  -- the nearest applicable zone the caller is inside, if any
  v_ok     boolean := private.position_ok(p_lat, p_lng, p_accuracy);
  v_status text := 'P';
begin
  perform private.check_rate('write', private.write_limit());
  if private.app_only() and p_app is not true and not v_me.web_checkin then raise exception 'use_app'; end if;  -- spec S4
  if not private.on_books(v_me, private.today()) then raise exception 'not_employed'; end if;  -- before the joining date or after leaving
  if private.sunday_closed(v_me.worker_type, private.today()) then raise exception 'sunday_closed'; end if;
  if private.india_min(now()) >= private.auto_out_min() and v_me.worker_type <> 'labour' then raise exception 'checkin_closed'; end if;  -- spec M, R5
  select * into v_row from public.checkins where employee_id = v_me.id and att_date = private.today() for update;
  if v_row.id is not null and v_row.check_out is null then raise exception 'already_checked_in'; end if;
  if private.india_min(now()) >= private.auto_out_min() then  -- H1: an evening ON needs a zone and a clear position inside it
    if v_ok then
      select z.* into v_zone from private.zones_for(v_me.id) z
       where private.dist_m(p_lat, p_lng, z.lat, z.lng) <= z.radius_m
       order by private.dist_m(p_lat, p_lng, z.lat, z.lng) limit 1;
    end if;
    if v_zone.id is null then raise exception 'checkin_closed'; end if;  -- WFH, OD and permission don't exempt it
  elsif exists (select 1 from private.zones_for(v_me.id)) and not private.on_permission(v_me.id) then  -- slice P: inside an approved permission window
    if v_ok then
      select z.* into v_zone from private.zones_for(v_me.id) z
       where private.dist_m(p_lat, p_lng, z.lat, z.lng) <= z.radius_m
       order by private.dist_m(p_lat, p_lng, z.lat, z.lng) limit 1;
    end if;
    if private.in_od(v_me.id) then null;  -- spec R2: inside the OD window anywhere goes (at the site); a zone is still noted
    elsif v_me.wfh_eligible then
      if v_zone.id is null then v_status := 'WFH'; end if;
    elsif not v_ok then raise exception 'location_unclear';
    elsif v_zone.id is null then raise exception 'out_of_zone';
    end if;
  end if;
  if v_row.id is not null then  -- ON again after an OFF (spec M, R2): the off time adds up; no new mark, no second holiday-work request
    update public.checkins set away_secs = away_secs + round(extract(epoch from now() - check_out))::int, check_out = null,
      auto_out = false, on_at = now(), in_zone_id = v_zone.id, first_out_at = null, by_app = coalesce(p_app, false),
      last_inside_at = case when v_zone.id is not null then now() else last_inside_at end
    where id = v_row.id returning * into v_row;
    return to_jsonb(v_row) - 'id' - private.position_keys() || private.position_json(v_row, v_me) || jsonb_build_object('zone_name', v_zone.name);
  end if;
  insert into public.checkins (employee_id, att_date, in_zone_id, last_inside_at, on_at, by_app, in_lat, in_lng, in_accuracy_m)
    values (v_me.id, private.today(), v_zone.id, case when v_zone.id is not null then now() end, now(), coalesce(p_app, false),
            case when v_ok then p_lat end, case when v_ok then p_lng end, case when v_ok then p_accuracy end)
    on conflict (employee_id, att_date) do nothing returning * into v_row;
  if v_row.id is null then raise exception 'already_checked_in'; end if;
  -- On a Sunday or company holiday only the times are kept and the work waits for HR (private.off_day_work).
  if not private.off_day_work(v_me.id, v_row.att_date) then
    insert into public.attendance (employee_id, att_date, status, marked_by)
      values (v_me.id, v_row.att_date, v_status, v_me.id) on conflict (employee_id, att_date) do nothing;
  end if;
  return to_jsonb(v_row) - 'id' - private.position_keys() || private.position_json(v_row, v_me) || jsonb_build_object('zone_name', v_zone.name);
end $$;

-- The app sends its position now and then while the day is open. Inside: remember when. Outside for private.out_secs()
-- or more: check out automatically, stamped at the last time they were inside (never before the last ON).
-- The reply adds inside: true or false only when this ping was judged and an automatic check-out is possible; else null.
-- Automatic check-out only for a check-in made inside a zone (in_zone_id set), or once today's OD window has ended (spec R2):
-- then outside readings from before its end don't count, and the stamp is never before the OD end.
-- Ignored (row returned as is) once checked out, for people allowed to work from home, inside an OD or permission window,
-- and when no zone applies.
create or replace function public.ping_location(p_lat double precision default null, p_lng double precision default null,
                                                p_accuracy double precision default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me  public.profiles := private.me();
  v_row public.checkins;
  v_in  boolean;  -- set only when THIS ping was judged against the zones; null otherwise
  v_end timestamptz;  -- spec R2: the end of today's OD window once it has passed; null otherwise
begin
  perform private.check_rate('write', private.write_limit());
  select * into v_row from public.checkins where employee_id = v_me.id and att_date = private.today() for update;
  if not found then raise exception 'not_checked_in'; end if;
  v_end := private.od_end(v_me.id, private.today());
  if now() <= v_end then v_end := null; end if;
  if v_row.check_out is null
     and not v_me.wfh_eligible and not private.in_od(v_me.id) and not private.on_permission(v_me.id)
     and exists (select 1 from private.zones_for(v_me.id)) then
    if not private.position_ok(p_lat, p_lng, p_accuracy) then raise exception 'location_unclear'; end if;
    select exists (select 1 from private.zones_for(v_me.id) z where private.dist_m(p_lat, p_lng, z.lat, z.lng) <= z.radius_m) into v_in;
    if v_in then
      update public.checkins set last_inside_at = now(), first_out_at = null where id = v_row.id returning * into v_row;
    elsif v_row.first_out_at is null or v_row.first_out_at <= v_end then  -- R2: the first reading after the OD end starts afresh
      update public.checkins set first_out_at = now() where id = v_row.id returning * into v_row;
    elsif (v_row.in_zone_id is not null or v_end is not null) and now() - v_row.first_out_at >= make_interval(secs => private.out_secs()) then
      v_row := private.switch_off(v_row, greatest(v_end, v_row.last_inside_at, coalesce(v_row.on_at, v_row.check_in)), true);
    end if;
  end if;
  return to_jsonb(v_row) - 'id' - private.position_keys() || private.position_json(v_row, v_me) || jsonb_build_object('zone_name', (select z.name from public.zones z where z.id = v_row.in_zone_id), 'inside', case when v_row.in_zone_id is not null or v_end is not null then v_in end);
end $$;

drop function if exists public.start_lunch();  -- spec M, R9: no lunch break; the lunch columns stay, unused
drop function if exists public.end_lunch();

drop function if exists public.check_out();  -- before R18 it took no position; the one below has defaults, so a no-argument call still works
create or replace function public.check_out(p_lat double precision default null, p_lng double precision default null,
                                            p_accuracy double precision default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me public.profiles := private.me();
  v_row public.checkins;
begin
  perform private.check_rate('write', private.write_limit());
  select * into v_row from public.checkins where employee_id = v_me.id and att_date = private.today() for update;
  if not found then raise exception 'not_checked_in'; end if;
  if v_row.check_out is not null then raise exception 'already_checked_out'; end if;
  if private.position_ok(p_lat, p_lng, p_accuracy)  -- R18: a sighting only when clear and inside a zone, at server time
     and exists (select 1 from private.zones_for(v_me.id) z where private.dist_m(p_lat, p_lng, z.lat, z.lng) <= z.radius_m) then
    update public.checkins set last_inside_at = now() where id = v_row.id returning * into v_row;
  end if;
  v_row := private.switch_off(v_row, now(), false);
  return to_jsonb(v_row) - 'id' - private.position_keys() || private.position_json(v_row, v_me);
end $$;

create or replace function public.get_checkins(p_from date, p_to date, p_employee uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me public.profiles := private.me();
begin
  perform private.check_rate('read', private.read_limit());
  if p_from is null or p_to is null then raise exception 'invalid_input'; end if;
  if p_to < p_from or p_to - p_from > private.max_days() then raise exception 'range_too_large'; end if;
  if p_employee is not null and not private.can_see(p_employee) then raise exception 'forbidden'; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(c) - 'id' - 'in_zone_id' - 'last_inside_at' - 'first_out_at' - 'on_at' - 'by_app' - private.position_keys()
                     || private.position_json(c, v_me) order by c.att_date, c.employee_id)
    from public.checkins c
    where c.att_date between p_from and p_to
      and (p_employee is null or c.employee_id = p_employee)
      and c.employee_id in (select p.id from public.profiles p where private.can_see(p.id))
  ), '[]');
end $$;

-- ===========================================================================
-- Corrections: request_correction, get_corrections, decide_correction
-- ===========================================================================
create or replace function private.correction_json(r public.correction_requests, p_me public.profiles) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', r.id, 'employee_id', r.employee_id,
    'full_name', (select p.full_name from public.profiles p where p.id = r.employee_id),
    'att_date', r.att_date, 'field', r.field, 'new_time', r.new_time, 'reason', r.reason, 'status', r.status,
    'decided_by_name', (select p.full_name from public.profiles p where p.id = r.decided_by),
    'decided_at', r.decided_at, 'created_at', r.created_at,
    'can_decide', r.status = 'pending' and r.employee_id <> p_me.id and p_me.role = 'hr' and r.att_date >= private.today() - private.corr_days())
$$;

-- p = {att_date 'YYYY-MM-DD', field, time 'HH:MM' (India time on that date), reason}. Always for the caller's own day,
-- from today back to private.corr_days() days; the time cannot be in the future. A day with no check-in row is fine.
create or replace function public.request_correction(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me   public.profiles := private.me();
  v_date date;
  v_time timestamptz;
  v_r    public.correction_requests;
begin
  perform private.check_rate('write', private.write_limit());
  if jsonb_typeof(p) is distinct from 'object'
     or coalesce(p ->> 'att_date', '') !~ '^\d{4}-\d{2}-\d{2}$'
     or coalesce(p ->> 'time', '') !~ '^([01]\d|2[0-3]):[0-5]\d$'
     or coalesce(p ->> 'field', '') not in ('check_in', 'check_out') then  -- spec M, R12: no lunch fields
    raise exception 'invalid_input';
  end if;
  if not private.plain(p ->> 'reason') then raise exception 'invalid_input'; end if;
  v_date := (p ->> 'att_date')::date;
  if v_date not between private.today() - private.corr_days() and private.today() then raise exception 'invalid_input'; end if;
  v_time := ((p ->> 'att_date') || ' ' || (p ->> 'time'))::timestamp at time zone private.tz();
  if v_time > now() then raise exception 'invalid_input'; end if;
  if p ->> 'field' = 'check_in' and private.sunday_closed(v_me.worker_type, v_date)  -- a fix that adds a Sunday check-in (the master, 2026-12-16)
     and not exists (select 1 from public.checkins where employee_id = v_me.id and att_date = v_date) then
    raise exception 'sunday_closed';
  end if;
  insert into public.correction_requests (employee_id, att_date, field, new_time, reason)
  values (v_me.id, v_date, p ->> 'field', v_time, btrim(p ->> 'reason'))
  returning * into v_r;
  return private.correction_json(v_r, v_me);
exception
  when unique_violation then raise exception 'duplicate';
  when integrity_constraint_violation or data_exception then raise exception 'invalid_input';
end $$;

-- Own requests; a supervisor also their team's; HR all (the visibility rule). p_mine = true: only the caller's own. p_status: pending, approved, rejected or all. Newest first.
drop function if exists public.get_corrections(text);  -- replaced by the version with p_mine
create or replace function public.get_corrections(p_status text default 'pending', p_mine boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me public.profiles := private.me();
begin
  perform private.check_rate('read', private.read_limit());
  if p_status is null or p_status not in ('pending', 'approved', 'rejected', 'all') then raise exception 'invalid_input'; end if;
  return coalesce((
    select jsonb_agg(private.correction_json(r, v_me) order by r.id desc)
    from public.correction_requests r
    where r.id in (select q.id from public.correction_requests q
                   where (p_status = 'all' or q.status = p_status) and (v_me.role = 'hr' or q.employee_id = v_me.id)
                   and (not coalesce(p_mine, false) or q.employee_id = v_me.id)
                   order by q.id desc limit private.max_page())
  ), '[]');
end $$;

-- HR only (the owner, 2026-12-16); nobody decides their own. Only within private.corr_days() days (date_locked otherwise). Approving writes the time into that day's
-- checkins row (check_in on a day with no row creates it), which must keep the table's time order, else invalid_input and
-- nothing changes. An approved check_out clears auto_out: a person confirmed it. An approved check_in also marks P
-- (decider as marked_by) unless the day has a mark or is a Sunday or holiday, as check_in does.
create or replace function public.decide_correction(p_id bigint, p_approve boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me  public.profiles := private.me();
  v_r   public.correction_requests;
  v_c   public.checkins;
  v_old timestamptz;
  v_fmt constant text := 'YYYY-MM-DD"T"HH24:MI:SS"Z"';
begin
  if v_me.role <> 'hr' then raise exception 'forbidden'; end if;
  perform private.check_rate('write', private.write_limit());
  select * into v_r from public.correction_requests where id = p_id for update;
  if not found or p_approve is null then raise exception 'invalid_input'; end if;
  if v_r.employee_id = v_me.id then raise exception 'forbidden'; end if;
  if v_r.att_date < private.today() - private.corr_days() then raise exception 'date_locked'; end if;  -- the request window
  if v_r.status <> 'pending' then raise exception 'already_decided'; end if;
  if p_approve and not (select active from public.profiles where id = v_r.employee_id) then raise exception 'invalid_input'; end if;
  if p_approve then
    select * into v_c from public.checkins where employee_id = v_r.employee_id and att_date = v_r.att_date for update;
    if not found then
      if v_r.field <> 'check_in' then raise exception 'invalid_input'; end if;
      insert into public.checkins (employee_id, att_date, check_in) values (v_r.employee_id, v_r.att_date, v_r.new_time);
      perform private.off_day_work(v_r.employee_id, v_r.att_date);  -- as check_in: sunday_closed for staff, else a request on an off day
    else
      v_old := case v_r.field when 'check_in' then v_c.check_in when 'lunch_start' then v_c.lunch_start
                              when 'lunch_end' then v_c.lunch_end else v_c.check_out end;
      update public.checkins set
        check_in    = case when v_r.field = 'check_in'    then v_r.new_time else check_in end,
        lunch_start = case when v_r.field = 'lunch_start' then v_r.new_time else lunch_start end,
        lunch_end   = case when v_r.field = 'lunch_end'   then v_r.new_time else lunch_end end,
        check_out   = case when v_r.field = 'check_out'   then v_r.new_time else check_out end,
        auto_out    = case when v_r.field = 'check_out'   then false else auto_out end
      where id = v_c.id;
    end if;
    insert into public.attendance_audit (changed_by, action, employee_id, att_date, old_value, new_value) values (
      v_me.id, 'checkin_change', v_r.employee_id, v_r.att_date,
      jsonb_build_object('field', v_r.field, 'time', to_char(v_old at time zone 'UTC', v_fmt))::text,
      jsonb_build_object('field', v_r.field, 'time', to_char(v_r.new_time at time zone 'UTC', v_fmt), 'request', v_r.id)::text);
    if v_r.field = 'check_in' and not private.is_off_day(v_r.att_date) then
      insert into public.attendance (employee_id, att_date, status, marked_by) values (v_r.employee_id, v_r.att_date, 'P', v_me.id)
        on conflict (employee_id, att_date) do update set status = 'P', note = null, marked_by = excluded.marked_by, updated_at = now()
        where private.is_auto_absent(public.attendance.status, public.attendance.note, public.attendance.marked_by);  -- an automatic A becomes P; any other mark stays
    end if;
  end if;
  update public.correction_requests set status = case when p_approve then 'approved' else 'rejected' end,
    decided_by = v_me.id, decided_at = now() where id = v_r.id returning * into v_r;
  return private.correction_json(v_r, v_me);
exception
  when integrity_constraint_violation or data_exception then raise exception 'invalid_input';
end $$;

-- HR sees every zone, a supervisor the 'everyone' zones and their own; a deleted zone nobody (O5). can_edit: HR any, a supervisor their own.
create or replace function public.get_zones()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me public.profiles := private.me();
begin
  if v_me.role not in ('hr', 'supervisor') then raise exception 'forbidden'; end if;
  perform private.check_rate('read', private.read_limit());
  return coalesce((
    select jsonb_agg(private.zone_json(z, v_me) order by z.id) from public.zones z
    where z.deleted_at is null and (v_me.role = 'hr' or z.scope = 'everyone' or z.created_by = v_me.id)
  ), '[]');
end $$;

-- Spec Q2: the zones where the caller's check-in counts (exactly what check_in uses), for anyone signed in, by name.
-- Only name, position and radius: no id, creator or scope. od: today's approved OD, {from, to} ('HH:MM'; both null for a
-- request made before spec R, which covers the whole day), else null.
create or replace function public.my_zones()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me public.profiles := private.me();
begin
  perform private.check_rate('read', private.read_limit());
  return jsonb_build_object(
    'zones', coalesce((select jsonb_agg(jsonb_build_object('name', z.name, 'lat', z.lat, 'lng', z.lng, 'radius_m', z.radius_m)
                                        order by z.name, z.id)
                       from private.zones_for(v_me.id) z), '[]'),
    'od', (select jsonb_build_object('from', private.hhmm(r.from_min), 'to', private.hhmm(r.to_min)) from public.od_requests r
            where r.employee_id = v_me.id and r.att_date = private.today() and r.status = 'approved' limit 1));
end $$;

-- Create (no id) or edit (id). The kind comes from the maker's role and never changes (spec R1): an HR zone is for
-- 'everyone' or 'people', a supervisor's for the 'team' or 'people'. p.scope picks one (default everyone or team); p.people,
-- 1 or more distinct active people, replaces the list (required to make or switch to 'people'; a team zone's people must be on
-- its maker's team, else forbidden). Keys left out keep their value. A supervisor may only edit their own zones, HR any.
create or replace function public.upsert_zone(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me      public.profiles := private.me();
  v_kind    text := case when v_me.role = 'hr' then 'hr' else 'team' end;  -- a new zone's kind
  v_scope   text;
  v_people  uuid[];  -- set only when p.people is given
  v_z       public.zones;
  v_old     jsonb := '{}';  -- the fields below before this call; empty when creating
  v_new     jsonb;
  v_changed jsonb;
  v_created boolean := p ->> 'id' is null;
begin
  if v_me.role not in ('hr', 'supervisor') then raise exception 'forbidden'; end if;
  perform private.check_rate('write', private.write_limit());
  if jsonb_typeof(p) is distinct from 'object' or not private.plain(p ->> 'name') then raise exception 'invalid_input'; end if;
  if not v_created then
    select * into v_z from public.zones where id = (p ->> 'id')::bigint and deleted_at is null for update;
    if not found then raise exception 'invalid_input'; end if;  -- a deleted zone too (O5): never edited or switched on again
    if v_me.role <> 'hr' and (v_z.created_by <> v_me.id or v_z.kind <> 'team') then raise exception 'forbidden'; end if;
    v_kind := v_z.kind;
    v_old := jsonb_build_object('name', v_z.name, 'lat', v_z.lat, 'lng', v_z.lng, 'radius_m', v_z.radius_m, 'active', v_z.active,
                                'scope', v_z.scope, 'people', private.zone_people_of(v_z.id));
  end if;
  v_scope := case when p ? 'scope' then p ->> 'scope' else coalesce(v_z.scope, case v_kind when 'hr' then 'everyone' else 'team' end) end;
  if v_scope is null or v_scope not in (case v_kind when 'hr' then 'everyone' else 'team' end, 'people') then
    raise exception 'forbidden';  -- any other scope, an unknown or null one too, would change the kind
  end if;
  if p ? 'people' then
    if v_scope <> 'people' or jsonb_typeof(p -> 'people') is distinct from 'array' then raise exception 'invalid_input'; end if;
    v_people := array(select x::uuid from jsonb_array_elements_text(p -> 'people') x);
    if cardinality(v_people) = 0 or cardinality(v_people) <> (select count(distinct x) from unnest(v_people) x) then raise exception 'invalid_input'; end if;
    if v_kind = 'team' and exists (select 1 from unnest(v_people) x where not exists (
         select 1 from public.profiles q where q.id = x and q.supervisor_id = coalesce(v_z.created_by, v_me.id))) then
      raise exception 'forbidden';
    end if;
    if exists (select 1 from unnest(v_people) x where not exists (select 1 from public.profiles q where q.id = x and q.active)) then
      raise exception 'invalid_input';
    end if;
  elsif v_scope = 'people' and v_z.scope is distinct from 'people' then
    raise exception 'invalid_input';  -- a new 'people' zone, or a switch to it, names its people
  end if;
  if v_created then
    insert into public.zones (name, lat, lng, scope, kind, created_by)
    values (btrim(p ->> 'name'), (p ->> 'lat')::double precision, (p ->> 'lng')::double precision, v_scope, v_kind, v_me.id)
    returning * into v_z;
  end if;
  update public.zones set
    scope    = v_scope,
    name     = case when p ? 'name'     then btrim(p ->> 'name')                     else name end,
    lat      = case when p ? 'lat'      then (p ->> 'lat')::double precision         else lat end,
    lng      = case when p ? 'lng'      then (p ->> 'lng')::double precision         else lng end,
    radius_m = case when p ? 'radius_m' then (p ->> 'radius_m')::int                 else radius_m end,
    active   = case when p ? 'active'   then (p ->> 'active')::boolean               else active end
  where id = v_z.id returning * into v_z;
  if v_people is not null or v_scope <> 'people' then  -- a new list replaces the old one; other scopes have none
    delete from public.zone_people where zone_id = v_z.id;
    insert into public.zone_people (zone_id, person_id) select v_z.id, x from unnest(v_people) x;
  end if;
  v_new := jsonb_build_object('name', v_z.name, 'lat', v_z.lat, 'lng', v_z.lng, 'radius_m', v_z.radius_m, 'active', v_z.active,
                              'scope', v_z.scope, 'people', private.zone_people_of(v_z.id));
  select coalesce(jsonb_object_agg(key, value), '{}') into v_changed from jsonb_each(v_new) where v_old -> key is distinct from value;
  if v_changed <> '{}' then
    insert into public.attendance_audit (changed_by, action, old_value, new_value) values (
      v_me.id, 'zone_change',
      case when v_created then null else (select jsonb_object_agg(key, v_old -> key) from jsonb_each(v_changed))::text end,
      jsonb_build_object('id', v_z.id, 'name', v_z.name, 'changed', v_changed)::text);
  end if;
  return private.zone_json(v_z, v_me);
exception
  when integrity_constraint_violation or data_exception then raise exception 'invalid_input';
end $$;

-- ===========================================================================
-- Spec O12 to O16: deleting a zone takes a 6-digit code emailed to the person first (docs/CONTRACT.md section 6)
-- ===========================================================================
-- One row per code asked for. Only a salted sha256 of the code is kept: the plain code is only in its email, which
-- mail_take hands to the Apps Script within about a minute. A replaced, used or tried-out code gets expires_at = now();
-- rows stay for the caps (the last hour and the India day: they count codes asked for), then night_close erases them. No foreign keys: a restore replaces profiles and zones.
create table if not exists private.zone_codes (
  id         bigint generated always as identity primary key,
  person_id  uuid not null,
  zone_id    bigint not null,
  salt       bytea not null,
  hash       bytea not null,  -- sha256(salt || code)
  tries      int not null default 0,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists zone_codes_person_idx on private.zone_codes (person_id, created_at);
-- The emails mail_take hands out. person_id: a new code drops its person's untaken email.
create table if not exists private.mail_outbox (
  id         bigint generated always as identity primary key,
  person_id  uuid not null,
  to_addr    text not null,
  subject    text not null,
  body       text not null,
  expires_at timestamptz not null
);
-- Code emails queued per India day, so the daily cap holds after mail_take deletes the outbox rows.
create table if not exists private.mail_days (
  day  date primary key,
  sent int not null check (sent >= 0)
);
alter table private.zone_codes  enable row level security;  -- no policy and no grant: the RPCs below only
alter table private.mail_outbox enable row level security;
alter table private.mail_days   enable row level security;

-- Spec O14, fast path: zone_delete_start wakes the Apps Script web app at once through pg_net, so a code arrives in
-- seconds; the script's every-minute trigger stays the backup. pg_net is turned on only where the server offers it
-- (Supabase does; PGlite and other projects run without it, and then nothing calls out). It makes its own schema, net;
-- the grants section at the end closes net to anon and authenticated.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net with schema extensions;
  end if;
end $$;

-- The only URL the hook may call: a Google Apps Script web app. Nothing else, so the hook can't be aimed anywhere (SSRF).
create or replace function private.mail_url_ok(p_url text) returns boolean
language sql immutable set search_path = '' as $$
  select p_url ~ '^https://script\.google\.com/macros/s/[A-Za-z0-9_-]{20,200}/exec$'
$$;
-- One row: the web app's URL. Set only by the owner with private.set_mail_url; no grants, not in the backup. It is kept
-- out of the repo, the audit and every error text: whoever has it can make the script run (it then only sends the
-- queued emails to their own people).
create table if not exists private.mail_hook (
  id  boolean primary key default true check (id),
  url text not null check (private.mail_url_ok(url))
);
alter table private.mail_hook enable row level security;  -- no policy and no grant

-- The owner, once, in the SQL Editor, after deploying the script as a web app:
--   select private.set_mail_url('https://script.google.com/macros/s/<deployment id>/exec');
-- select private.set_mail_url(null) removes it (codes then wait for the minute trigger). A wrong URL is invalid_input,
-- never echoed.
create or replace function private.set_mail_url(p_url text) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null then raise exception 'forbidden'; end if;  -- the SQL Editor only
  if p_url is null then
    delete from private.mail_hook;
    return 'mail hook removed';
  end if;
  if not private.mail_url_ok(p_url) then raise exception 'invalid_input'; end if;
  insert into private.mail_hook (id, url) values (true, p_url) on conflict (id) do update set url = excluded.url;
  return 'mail hook set';
end $$;

-- The live zone p_me may delete, locked: upsert_zone's edit rule (HR any zone, a supervisor only their own team zones).
-- invalid_input for an unknown or deleted zone, forbidden for someone else's.
create or replace function private.deletable_zone(p_me public.profiles, p_id bigint) returns public.zones
language plpgsql security definer set search_path = '' as $$
declare v_z public.zones;
begin
  select * into v_z from public.zones where id = p_id and deleted_at is null for update;
  if not found then raise exception 'invalid_input'; end if;
  if p_me.role <> 'hr' and (v_z.created_by <> p_me.id or v_z.kind <> 'team') then raise exception 'forbidden'; end if;
  return v_z;
end $$;

-- Step 1: a new code for this zone, emailed to the caller's own address. The caller's earlier code ends, and its untaken
-- email goes. check_rate's per-user lock serialises one person's calls, so the hourly count can't be raced.
-- {email_hint, expires_at}; the code and the address appear in no audit row, log or error.
create or replace function public.zone_delete_start(p_id bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me   public.profiles := private.me();
  v_z    public.zones;
  v_salt bytea := uuid_send(gen_random_uuid());
  v_exp  timestamptz := now() + make_interval(mins => private.code_minutes());
  v_sent int;
  v_url  text;
  -- 6 digits from the server's strong random: a v4 UUID's first 6 bytes are random (48 bits); mod 10^6 is unbiased to 1e-8
  v_code text := lpad(((('x' || encode(substring(uuid_send(gen_random_uuid()) from 1 for 6), 'hex'))::bit(48)::bigint) % 1000000)::text, 6, '0');
begin
  if v_me.role not in ('hr', 'supervisor') then raise exception 'forbidden'; end if;
  perform private.check_rate('write', private.write_limit());
  v_z := private.deletable_zone(v_me, p_id);
  if (select count(*) from private.zone_codes c where c.person_id = v_me.id and c.created_at > now() - interval '1 hour')
     >= private.codes_per_hour() then
    raise exception 'rate_limited';
  end if;
  -- T-160: 10 an India day, so one person can't spend the app's 80 (5 an hour alone would let them in 16 hours).
  if (select count(*) from private.zone_codes c
       where c.person_id = v_me.id and c.created_at >= private.today()::timestamp at time zone private.tz())
     >= private.codes_per_day() then
    raise exception 'rate_limited';
  end if;
  insert into private.mail_days as d (day, sent) values (private.today(), 1)
    on conflict (day) do update set sent = d.sent + 1 returning d.sent into v_sent;
  if v_sent > private.mails_per_day() then raise exception 'mail_cap'; end if;
  update private.zone_codes set expires_at = now() where person_id = v_me.id and expires_at > now();
  delete from private.mail_outbox where person_id = v_me.id;
  insert into private.zone_codes (person_id, zone_id, salt, hash, expires_at)
  values (v_me.id, v_z.id, v_salt, sha256(v_salt || convert_to(v_code, 'UTF8')), v_exp);
  insert into private.mail_outbox (person_id, to_addr, subject, body, expires_at)
  values (v_me.id, v_me.email, 'Your code to delete a zone',
          format(E'Your code to delete the zone "%s" is %s.\n\nIt works for %s minutes.\n\nIf you didn''t ask for this, tell HR straight away.',
                 v_z.name, v_code, private.code_minutes()),
          v_exp);
  -- Wake the Apps Script (spec O14 fast path). pg_net sends only after this transaction commits, so the script's
  -- mail_take sees the email. The request carries nothing: no code, no address, no key. If it can't be queued, or
  -- fails later, nothing changes: the every-minute trigger sends the email.
  if to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is not null then
    select h.url into v_url from private.mail_hook h;
    if v_url is not null then
      begin
        perform net.http_post(url := v_url, body := '{}'::jsonb, timeout_milliseconds := 10000);
      exception when others then null;
      end;
    end if;
  end if;
  return jsonb_build_object('email_hint', left(v_me.email, 1) || repeat(chr(8226), 3) || '@' || split_part(v_me.email, '@', 2),
                            'expires_at', v_exp);
end $$;

-- Step 2: the code from the email deletes the zone (softly). The edit rule is checked again. A wrong code is RETURNED,
-- {error: 'code_wrong' | 'code_tries', tries_left}, not raised: a raised error would roll back the try it must save.
create or replace function public.zone_delete_finish(p_id bigint, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me public.profiles := private.me();
  v_z  public.zones;
  v_c  private.zone_codes;
begin
  if v_me.role not in ('hr', 'supervisor') then raise exception 'forbidden'; end if;
  perform private.check_rate('write', private.write_limit());
  v_z := private.deletable_zone(v_me, p_id);
  if p_code is null or p_code !~ '^[0-9]{6}$' then raise exception 'invalid_input'; end if;  -- no try used
  select * into v_c from private.zone_codes c
   where c.person_id = v_me.id and c.zone_id = v_z.id and c.expires_at > now() for update;
  if not found then raise exception 'code_expired'; end if;  -- never asked, expired, replaced, used or tried out
  if v_c.hash <> sha256(v_c.salt || convert_to(p_code, 'UTF8')) then
    update private.zone_codes c set tries = c.tries + 1,
           expires_at = case when c.tries + 1 >= private.code_tries() then now() else c.expires_at end
     where c.id = v_c.id returning * into v_c;
    return jsonb_build_object('error', case when v_c.tries >= private.code_tries() then 'code_tries' else 'code_wrong' end,
                              'tries_left', private.code_tries() - v_c.tries);
  end if;
  update private.zone_codes set expires_at = now() where id = v_c.id;
  update public.zones set deleted_at = now(), deleted_by = v_me.id, active = false where id = v_z.id returning * into v_z;
  insert into public.attendance_audit (changed_by, action, old_value, new_value) values (v_me.id, 'zone_change',
    jsonb_build_object('deleted', false)::text,
    jsonb_build_object('id', v_z.id, 'name', v_z.name, 'changed', jsonb_build_object('deleted', true), 'confirmed', 'emailed code')::text);
  return jsonb_build_object('id', v_z.id, 'deleted_at', v_z.deleted_at);
end $$;

-- saved = rows inserted or changed (re-sending an unchanged row is a no-op); deleted = rows removed.
create or replace function public.save_day(p_date date, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me      public.profiles;
  v_emp     public.profiles;
  v_row     record;
  v_n       int;
  v_saved   int := 0;
  v_deleted int := 0;
  v_old     text;
begin
  v_me := private.me();
  if v_me.role not in ('hr', 'supervisor') then raise exception 'forbidden'; end if;
  perform private.check_rate('write', private.write_limit());
  if p_date is null or abs(p_date - private.today()) > private.max_days() then raise exception 'invalid_input'; end if;
  if v_me.role = 'supervisor' and p_date not between private.today() - private.sup_days() and private.today() then
    raise exception 'date_locked';
  end if;
  if v_me.role = 'supervisor' and private.is_off_day(p_date) then raise exception 'off_day'; end if;  -- Sundays and holidays are HR's (the owner, 2026-12-16)
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'invalid_input';
  end if;
  if jsonb_array_length(p_rows) > private.max_rows() then raise exception 'too_many_rows'; end if;

  for v_row in select * from jsonb_to_recordset(p_rows) as x(employee_id uuid, status text, note text) loop
    select * into v_emp from public.profiles where id = v_row.employee_id;
    -- nobody marks or clears their own day, HR included (as decide_* and adjust_leave): a P on a holiday earns, a cleared CL comes back
    if v_emp.id = v_me.id or (v_me.role = 'supervisor' and v_emp.supervisor_id is distinct from v_me.id) then
      raise exception 'forbidden';
    end if;
    if v_emp.id is null or not v_emp.active then raise exception 'invalid_input'; end if;

    if v_row.status is null then
      if v_me.role <> 'hr' then raise exception 'forbidden'; end if;
      delete from public.attendance where employee_id = v_emp.id and att_date = p_date;
      get diagnostics v_n = row_count;
      v_deleted := v_deleted + v_n;
      continue;
    end if;

    if not exists (select 1 from public.status_codes where code = v_row.status and active) then
      raise exception 'unknown_code';
    end if;
    if v_row.status = 'WFH' then
      if v_me.role <> 'hr' then raise exception 'forbidden'; end if;
      if not v_emp.wfh_eligible then raise exception 'wfh_not_allowed'; end if;
    end if;
    if v_row.status = 'EL' and not private.el_eligible(v_emp.worker_type, v_emp.role) then raise exception 'el_not_allowed'; end if;
    -- A supervisor changes a day only to and from P, A or OD: leave, holidays and the rest are HR's. An unchanged row passes.
    if v_me.role = 'supervisor' then
      select a.status into v_old from public.attendance a where a.employee_id = v_emp.id and a.att_date = p_date;
      if v_old is distinct from v_row.status
         and not (v_row.status = any (private.sup_codes()) and coalesce(v_old = any (private.sup_codes()), true)) then
        raise exception 'code_not_allowed';
      end if;
    end if;

    -- only a changed note is checked: an old stored note must not block saving the day
    if nullif(btrim(v_row.note), '') is distinct from (select a.note from public.attendance a where a.employee_id = v_emp.id and a.att_date = p_date)
       and not private.plain(v_row.note) then raise exception 'invalid_input'; end if;
    insert into public.attendance as a (employee_id, att_date, status, note, marked_by, updated_at)
    values (v_emp.id, p_date, v_row.status, nullif(btrim(v_row.note), ''), v_me.id, now())
    on conflict (employee_id, att_date) do update
      set status = excluded.status, note = excluded.note, marked_by = excluded.marked_by, updated_at = excluded.updated_at
      where (a.status, a.note) is distinct from (excluded.status, excluded.note);
    get diagnostics v_n = row_count;
    v_saved := v_saved + v_n;
    if v_n > 0 and v_me.role = 'hr' then  -- HR marked the day by hand: a waiting holiday-work request closes itself
      update public.holiday_work_requests set status = 'closed', decided_by = v_me.id, decided_at = now()
       where employee_id = v_emp.id and att_date = p_date and status = 'pending';
    end if;
  end loop;
  return jsonb_build_object('saved', v_saved, 'deleted', v_deleted);
exception
  when integrity_constraint_violation or data_exception then raise exception 'invalid_input';
end $$;

-- One profile write, shared by upsert_employee and import_employees (the caller checks HR and the rate). Keys left out keep
-- their value (a new profile needs email, full_name, emp_code). Free text is plain text. Audit profile_change when anything changed.
create or replace function private.save_profile(p jsonb, p_me public.profiles)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_id   uuid;
  v_old  jsonb;  -- null when creating
  v_new  jsonb;
  v_dept text;   -- the list's spelling of p ->> 'department'
begin
  if jsonb_typeof(p) is distinct from 'object' then raise exception 'invalid_input'; end if;
  if not (private.plain(p ->> 'full_name') and private.plain(p ->> 'emp_code') and private.plain(p ->> 'department')) then
    raise exception 'invalid_input';
  end if;
  -- a name or department Excel would read as a formula (= + @ -), as stored, so trimmed (LH-03, LH-04; as save_department)
  if btrim(p ->> 'full_name') ~ '^[=+@-]' or btrim(p ->> 'department') ~ '^[=+@-]' then raise exception 'invalid_input'; end if;
  -- doj and date_of_leaving: ISO yyyy-mm-dd only (the cast alone would take 'infinity', 'today', '12/31/2024'), between 1950
  -- and a year ahead; '' clears. The table keeps date_of_leaving on or after doj.
  if exists (select 1 from (values (p ->> 'doj'), (p ->> 'date_of_leaving')) d(v)
             where nullif(btrim(d.v), '') is not null
               and (btrim(d.v) !~ '^\d{4}-\d{2}-\d{2}$' or (btrim(d.v))::date not between date '1950-01-01' and current_date + 365)) then
    raise exception 'invalid_input';
  end if;
  if p ->> 'id' is null then
    insert into public.profiles (email, full_name, emp_code)
    values (lower(btrim(p ->> 'email')), btrim(p ->> 'full_name'), btrim(p ->> 'emp_code'))
    returning id into v_id;
  else
    select x.id, to_jsonb(x) - 'user_id' - 'created_at' into v_id, v_old
      from public.profiles x where x.id = (p ->> 'id')::uuid for update;
    if v_id is null then raise exception 'invalid_input'; end if;
  end if;
  -- A department on the list, matched in any case. A turned-off one only if the person already has it (slice L).
  if nullif(btrim(p ->> 'department'), '') is not null then
    select d.name into v_dept from public.departments d
     where lower(d.name) = lower(btrim(p ->> 'department')) and (d.active or d.name = v_old ->> 'department');
    if not found then raise exception 'unknown_department'; end if;
  end if;
  update public.profiles x set
    email           = case when p ? 'email'           then lower(btrim(p ->> 'email'))                 else email end,
    full_name       = case when p ? 'full_name'       then btrim(p ->> 'full_name')                    else full_name end,
    emp_code        = case when p ? 'emp_code'        then btrim(p ->> 'emp_code')                     else emp_code end,
    department      = case when p ? 'department'      then v_dept                                      else department end,
    wfh_eligible    = case when p ? 'wfh_eligible'    then (p ->> 'wfh_eligible')::boolean            else wfh_eligible end,
    web_checkin     = case when p ? 'web_checkin'     then (p ->> 'web_checkin')::boolean             else web_checkin end,
    doj             = case when p ? 'doj'             then nullif(btrim(p ->> 'doj'), '')::date        else doj end,
    worker_type     = case when p ? 'worker_type'     then btrim(p ->> 'worker_type')                  else worker_type end,
    date_of_leaving = case when p ? 'date_of_leaving' then nullif(btrim(p ->> 'date_of_leaving'), '')::date else date_of_leaving end,
    phone           = case when p ? 'phone'           then nullif(btrim(p ->> 'phone'), '')            else phone end,
    -- the linked Google account belongs to the old email: unlink so the new email links on its first login
    user_id         = case when p ? 'email' and lower(btrim(p ->> 'email')) is distinct from email then null else user_id end
  where x.id = v_id
  returning to_jsonb(x) - 'user_id' - 'created_at' into v_new;
  -- HR profiles are owner-managed (slice L): an HR could otherwise move an email to a Google account of their own. On their own
  -- row an HR who is not an owner changes only full_name and phone (security review of update #2).
  if v_new is distinct from v_old and v_old ->> 'role' = 'hr' and not p_me.is_owner
     and (v_id <> p_me.id or v_new - 'full_name' - 'phone' is distinct from v_old - 'full_name' - 'phone') then
    raise exception 'owner_only';
  end if;
  if v_new is distinct from v_old then
    insert into public.attendance_audit (changed_by, action, employee_id, old_value, new_value)
    values (p_me.id, 'profile_change', v_id, v_old::text, v_new::text);
  end if;
  return v_new;
end $$;

-- HR's People form: one profile (private.save_profile).
create or replace function public.upsert_employee(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me public.profiles := private.require_hr();
begin
  perform private.check_rate('write', private.write_limit());
  return private.save_profile(p, v_me);
exception
  when unique_violation then raise exception 'duplicate';
  when integrity_constraint_violation or data_exception then raise exception 'invalid_input';
end $$;

create or replace function public.set_active(p_profile uuid, p_active boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me public.profiles; v_old public.profiles;
begin
  v_me := private.require_hr();
  perform private.check_rate('write', private.write_limit());
  perform private.lock_hr();
  select * into v_old from public.profiles where id = p_profile for update;
  if not found or p_active is null then raise exception 'invalid_input'; end if;
  if v_old.active = p_active then return; end if;
  if v_old.role = 'hr' and not v_me.is_owner then raise exception 'owner_only'; end if;  -- HR accounts are owner-managed (slice L)
  if not p_active and v_old.role = 'hr' then perform private.guard_last_hr(p_profile); end if;
  if not p_active and v_old.is_owner then perform private.guard_last_owner(p_profile); end if;
  update public.profiles set active = p_active where id = p_profile;
  insert into public.attendance_audit (changed_by, action, employee_id, old_value, new_value)
  values (v_me.id, 'active_change', p_profile, v_old.active::text, p_active::text);
end $$;

-- Team links stay when a supervisor changes role; they only count while the role is supervisor.
create or replace function public.set_role(p_profile uuid, p_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me public.profiles; v_old public.profiles;
begin
  v_me := private.require_hr();
  perform private.check_rate('write', private.write_limit());
  perform private.lock_hr();
  select * into v_old from public.profiles where id = p_profile for update;
  if not found or p_role is null or p_role not in ('hr', 'supervisor', 'employee') then
    raise exception 'invalid_input';
  end if;
  if v_old.role = p_role then return; end if;
  if 'hr' in (v_old.role, p_role) and not v_me.is_owner then raise exception 'owner_only'; end if;  -- slice L
  if p_role = 'hr' and v_old.user_id is null then raise exception 'not_linked'; end if;  -- else whoever first signs in with that email
  if v_old.role = 'hr' and v_old.active then perform private.guard_last_hr(p_profile); end if;
  if v_old.is_owner and v_old.active then perform private.guard_last_owner(p_profile); end if;
  update public.profiles set role = p_role, is_owner = false where id = p_profile;  -- an owner is always HR
  insert into public.attendance_audit (changed_by, action, employee_id, old_value, new_value)
  values (v_me.id, 'role_change', p_profile, v_old.role, p_role);
  if v_old.is_owner then
    insert into public.attendance_audit (changed_by, action, employee_id, old_value, new_value)
    values (v_me.id, 'owner_change', p_profile, 'true', 'false');
  end if;
  if p_role = 'hr' and v_old.supervisor_id is not null then  -- HR is never on a team
    update public.profiles set supervisor_id = null where id = p_profile;
    insert into public.attendance_audit (changed_by, action, employee_id, old_value, new_value)
    values (v_me.id, 'team_change', p_profile, v_old.supervisor_id::text, null);
  end if;
end $$;

create or replace function public.set_supervisor(p_employee uuid, p_supervisor uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me public.profiles; v_old uuid; v_role text;
begin
  v_me := private.require_hr();
  perform private.check_rate('write', private.write_limit());
  select supervisor_id, role into v_old, v_role from public.profiles where id = p_employee;
  if not found then raise exception 'invalid_input'; end if;
  -- HR is never on a team; the supervisor may not be on the employee's own team (A on B's team and B on A's)
  if p_supervisor is not null and (p_supervisor = p_employee or v_role = 'hr' or not exists (
       select 1 from public.profiles where id = p_supervisor and role = 'supervisor' and active
          and supervisor_id is distinct from p_employee)) then
    raise exception 'invalid_input';
  end if;
  if v_old is not distinct from p_supervisor then return; end if;
  update public.profiles set supervisor_id = p_supervisor where id = p_employee;
  insert into public.attendance_audit (changed_by, action, employee_id, old_value, new_value)
  values (v_me.id, 'team_change', p_employee, v_old::text, p_supervisor::text);
end $$;

-- Keys left out keep their value (a new code needs code and label).
create or replace function public.upsert_status_code(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me  public.profiles;
  v_old jsonb;  -- null when creating
  v_new jsonb;
begin
  v_me := private.require_hr();
  perform private.check_rate('write', private.write_limit());
  if jsonb_typeof(p) is distinct from 'object' then raise exception 'invalid_input'; end if;
  select to_jsonb(s) into v_old from public.status_codes s where s.code = p ->> 'code' for update;
  if v_old is null then
    insert into public.status_codes (code, label) values (p ->> 'code', btrim(p ->> 'label'));
  end if;
  update public.status_codes s set
    label         = case when p ? 'label'         then btrim(p ->> 'label')               else label end,
    present_value = case when p ? 'present_value' then (p ->> 'present_value')::numeric   else present_value end,
    is_comp_off   = case when p ? 'is_comp_off'   then (p ->> 'is_comp_off')::boolean     else is_comp_off end,
    active        = case when p ? 'active'        then (p ->> 'active')::boolean          else active end,
    sort          = case when p ? 'sort'          then (p ->> 'sort')::int                else sort end
  where s.code = p ->> 'code'
  returning to_jsonb(s) into v_new;
  if v_new is distinct from v_old then
    insert into public.attendance_audit (changed_by, action, old_value, new_value)
    values (v_me.id, 'code_change', v_old::text, v_new::text);
  end if;
  return v_new;
exception
  when integrity_constraint_violation or data_exception then raise exception 'invalid_input';
end $$;

create or replace function public.get_audit(p_from date, p_to date, p_employee uuid default null,
                                            p_limit int default 200, p_offset int default 0)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_hr();
  perform private.check_rate('read', private.read_limit());
  if p_from is null or p_to is null then raise exception 'invalid_input'; end if;
  if p_to < p_from or p_to - p_from > private.max_days() then raise exception 'range_too_large'; end if;
  if p_limit is null or p_limit not between 1 and private.max_page() or p_offset is null or p_offset < 0 then
    raise exception 'invalid_input';
  end if;
  return coalesce((
    select jsonb_agg(to_jsonb(x) order by x.changed_at desc, x.id desc)
    from (select * from public.attendance_audit
          where (changed_at at time zone private.tz())::date between p_from and p_to
            and (p_employee is null or employee_id = p_employee)
          order by changed_at desc, id desc
          limit p_limit offset p_offset) x
  ), '[]');
end $$;

-- ===========================================================================
-- Row level security: the second lock. Writes only go through the RPCs above.
-- ===========================================================================
alter table public.profiles         enable row level security;
alter table public.status_codes     enable row level security;
alter table public.attendance       enable row level security;  -- no policy: RPCs only
alter table public.attendance_audit enable row level security;  -- no policy: RPCs only
alter table public.checkins         enable row level security;  -- no policy: RPCs only
alter table public.zones            enable row level security;  -- no policy: RPCs only
alter table public.correction_requests enable row level security;  -- no policy: RPCs only
alter table private.rate_log        enable row level security;  -- no policy: RPCs only

drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated using (private.can_see(id));

drop policy if exists status_codes_read on public.status_codes;
create policy status_codes_read on public.status_codes for select to authenticated using (private.my_id() is not null);

-- ===== Slice F: holidays =====
-- The company holiday list, kept by HR. A holiday works like a Sunday: private.is_off_day(d) is the one test every rule uses.
-- Defaults to confirm: company-wide, full-day holidays; working a holiday (P or OD) earns 1 comp-off, like a Sunday.
create or replace function private.holiday_back_days()  returns int language sql immutable set search_path = '' as 'select 366';  -- upsert_holiday: how far back a date may be
create or replace function private.holiday_ahead_days() returns int language sql immutable set search_path = '' as 'select 731';  -- and how far ahead

create table if not exists public.holidays (
  id           bigint generated always as identity primary key,
  holiday_date date not null unique,
  name         text not null check (name = btrim(name) and char_length(name) between 1 and 60),
  created_by   uuid references public.profiles(id),
  created_at   timestamptz not null default now()
);
alter table public.holidays enable row level security;  -- no policy: RPCs only

-- Sunday, or a company holiday. check_in, decide_correction and get_comp_off ask this and nothing else.
create or replace function private.is_off_day(d date) returns boolean language sql stable set search_path = '' as
$$ select extract(dow from d) = 0 or exists (select 1 from public.holidays h where h.holiday_date = d) $$;

-- The audit action list grows by slice F's action. Additive on purpose: it keeps every action already in the
-- constraint, so slices that add their own actions in parallel never undo each other.
do $$
declare v_def text; v_list text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.attendance_audit'::regclass and conname = 'attendance_audit_action_check';
  if v_def is null or v_def not like '%holiday_change%' then
    select string_agg(quote_literal(a), ', ' order by a) into v_list from (
      select m[1] as a from regexp_matches(coalesce(v_def, ''), '''([a-z_]+)''', 'g') m
      union select 'holiday_change') s;
    alter table public.attendance_audit drop constraint if exists attendance_audit_action_check;
    execute 'alter table public.attendance_audit add constraint attendance_audit_action_check check (action in (' || v_list || '))';
  end if;
end $$;

-- Holidays in a range, oldest first: [{holiday_date, name}]. Every role.
create or replace function public.get_holidays(p_from date, p_to date)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform private.me();
  perform private.check_rate('read', private.read_limit());
  if p_from is null or p_to is null then raise exception 'invalid_input'; end if;
  if p_to < p_from or p_to - p_from > private.max_days() then raise exception 'range_too_large'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('holiday_date', h.holiday_date, 'name', h.name) order by h.holiday_date)
    from public.holidays h where h.holiday_date between p_from and p_to
  ), '[]');
end $$;

-- p = {holiday_date 'YYYY-MM-DD', name}. HR only. A date that already has a holiday is renamed. Audit holiday_change when the name changes.
create or replace function public.upsert_holiday(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me   public.profiles := private.me();
  v_date date;
  v_name text;
  v_old  text;
begin
  if v_me.role <> 'hr' then raise exception 'forbidden'; end if;
  perform private.check_rate('write', private.write_limit());
  if jsonb_typeof(p) is distinct from 'object'
     or coalesce(p ->> 'holiday_date', '') !~ '^\d{4}-\d{2}-\d{2}$'
     or not private.plain(p ->> 'name') then
    raise exception 'invalid_input';
  end if;
  v_date := (p ->> 'holiday_date')::date;
  if v_date not between private.today() - private.holiday_back_days() and private.today() + private.holiday_ahead_days() then
    raise exception 'invalid_input';
  end if;
  v_name := btrim(p ->> 'name');
  select h.name into v_old from public.holidays h where h.holiday_date = v_date for update;
  insert into public.holidays (holiday_date, name, created_by) values (v_date, v_name, v_me.id)
    on conflict (holiday_date) do update set name = excluded.name;
  if v_old is distinct from v_name then
    insert into public.attendance_audit (changed_by, action, att_date, old_value, new_value) values (v_me.id, 'holiday_change', v_date, v_old, v_name);
  end if;
  update public.attendance set status = 'HOL', note = private.auto_hol_note(), updated_at = now()  -- a past day: the job's A becomes its HOL
   where att_date = v_date and private.is_auto_absent(status, note, marked_by);
  -- A late holiday (today or a past day from the go-live): the day's check-ins go to HR, and their own P waits as the automatic HOL.
  if v_date between private.p_live_from() and private.today() then
    insert into public.holiday_work_requests (employee_id, att_date)
      select c.employee_id, v_date from public.checkins c
        left join public.attendance a on a.employee_id = c.employee_id and a.att_date = v_date
       where c.att_date = v_date and (a.id is null or a.marked_by is null or (a.marked_by = a.employee_id and a.status in ('P', 'WFH')))
      on conflict do nothing;
    update public.attendance a set status = 'HOL', note = private.auto_hol_note(), marked_by = null, updated_at = now()
     where a.att_date = v_date and a.marked_by = a.employee_id and a.status in ('P', 'WFH')
       and exists (select 1 from public.holiday_work_requests h where h.employee_id = a.employee_id and h.att_date = v_date and h.status = 'pending');
  end if;
  return jsonb_build_object('holiday_date', v_date, 'name', v_name);
exception
  when integrity_constraint_violation or data_exception then raise exception 'invalid_input';
end $$;

create or replace function public.delete_holiday(p_date date)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_me   public.profiles := private.me();
  v_name text;
begin
  if v_me.role <> 'hr' then raise exception 'forbidden'; end if;
  perform private.check_rate('write', private.write_limit());
  if p_date is null then raise exception 'invalid_input'; end if;
  delete from public.holidays where holiday_date = p_date returning name into v_name;
  if not found then raise exception 'invalid_input'; end if;
  insert into public.attendance_audit (changed_by, action, att_date, old_value, new_value) values (v_me.id, 'holiday_change', p_date, v_name, null);
  -- Today or a past day that is not a Sunday: undo what adding the holiday did (the master's ruling, 2026-12-16). Its
  -- automatic HOL becomes the check-in's own P, else the nightly A on a past day where the job's rules hold, else no mark;
  -- waiting holiday-work requests close. Marks a person set, an approved request's P included, stay.
  if p_date <= private.today() and not private.is_off_day(p_date) then
    update public.holiday_work_requests set status = 'closed', decided_by = v_me.id, decided_at = now()
     where att_date = p_date and status = 'pending';
    -- shortcut: a WFH check-in comes back as P (the check-in row does not record that it was WFH); store it if HR minds
    update public.attendance a set status = 'P', note = null, marked_by = a.employee_id, updated_at = now()
     where a.att_date = p_date and a.status = 'HOL' and a.marked_by is null and a.note = private.auto_hol_note()
       and exists (select 1 from public.checkins c where c.employee_id = a.employee_id and c.att_date = p_date);
    update public.attendance a set status = 'A', note = private.auto_absent_note(), updated_at = now()
      from public.profiles p
     where p.id = a.employee_id and a.att_date = p_date and a.status = 'HOL' and a.marked_by is null and a.note = private.auto_hol_note()
       and p_date between private.p_live_from() and private.today() - 1 and private.on_books(p, p_date);
    delete from public.attendance a
     where a.att_date = p_date and a.status = 'HOL' and a.marked_by is null and a.note = private.auto_hol_note();
  end if;
end $$;

-- ===== Slice I: work-hours settings (docs/specs/I-work-hours.md) =====
-- Rules by date: a day uses the row with the latest effective_from on or before it. Before the first row, js/hours.js uses its built-in rules.
-- The ranges below are the only copy of the limits; set_work_rules raises invalid_input outside them.
create table if not exists public.work_rules (
  effective_from date primary key,  -- the India date the rule starts; one rule per start date
  start_min      int not null check (start_min between 0 and 1439),
  grace_min      int not null check (grace_min between 0 and 120),
  full_min       int not null check (full_min between 60 and 720),
  lunch_min      int not null check (lunch_min between 0 and 240),
  updated_by     uuid references public.profiles(id),
  updated_at     timestamptz not null default now()
);
alter table public.work_rules enable row level security;  -- no policy: RPCs only
insert into public.work_rules (effective_from, start_min, grace_min, full_min, lunch_min)
values ('2026-01-01', 540, 15, 480, 60) on conflict (effective_from) do nothing;

-- The audit action 'rules_change' is added additively, as slice F does: the constraint keeps every action already in it.
do $$
declare v_def text; v_list text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.attendance_audit'::regclass and conname = 'attendance_audit_action_check';
  if v_def is null or v_def not like '%rules_change%' then
    select string_agg(quote_literal(a), ', ' order by a) into v_list from (
      select m[1] as a from regexp_matches(coalesce(v_def, ''), '''([a-z_]+)''', 'g') m
      union select 'rules_change') s;
    alter table public.attendance_audit drop constraint if exists attendance_audit_action_check;
    execute 'alter table public.attendance_audit add constraint attendance_audit_action_check check (action in (' || v_list || '))';
  end if;
end $$;

-- get_work_rules: every signed-in person reads the rules, oldest first (each screen works out the hours of each day from them).
create or replace function public.get_work_rules()
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform private.me();
  perform private.check_rate('read', private.read_limit());
  return coalesce((
    select jsonb_agg(jsonb_build_object('effective_from', r.effective_from, 'start_min', r.start_min, 'grace_min', r.grace_min,
                                        'full_min', r.full_min, 'lunch_min', r.lunch_min, 'updated_by', r.updated_by, 'updated_at', r.updated_at)
                     order by r.effective_from)
    from public.work_rules r
  ), '[]');
end $$;

-- set_work_rules(p jsonb): HR only. The rule takes effect on an India date that is today or later. Saving the same date again replaces it. Audited.
create or replace function public.set_work_rules(p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me public.profiles; v_from date; v_start int; v_grace int; v_full int; v_lunch int; v_old text;
begin
  v_me := private.require_hr();
  perform private.check_rate('write', private.write_limit());
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'invalid_input'; end if;
  -- Only YYYY-MM-DD: a date cast also reads words ('tomorrow', 'infinity') and other layouts.
  if coalesce(p->>'effective_from', '') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'invalid_input'; end if;
  begin
    v_from  := (p->>'effective_from')::date;
    v_start := (p->>'start_min')::int;
    v_grace := (p->>'grace_min')::int;
    v_full  := (p->>'full_min')::int;
    v_lunch := (p->>'lunch_min')::int;
  exception when others then
    raise exception 'invalid_input';
  end;
  if v_from is null or v_start is null or v_grace is null or v_full is null or v_lunch is null
     or v_start not between 0 and 1439 or v_grace not between 0 and 120
     or v_full not between 60 and 720 or v_lunch not between 0 and 240 then
    raise exception 'invalid_input';
  end if;
  if v_from < private.today() then raise exception 'rules_past'; end if;

  select jsonb_build_object('start_min', r.start_min, 'grace_min', r.grace_min, 'full_min', r.full_min, 'lunch_min', r.lunch_min)::text
    into v_old from public.work_rules r where r.effective_from = v_from;
  insert into public.work_rules (effective_from, start_min, grace_min, full_min, lunch_min, updated_by, updated_at)
  values (v_from, v_start, v_grace, v_full, v_lunch, v_me.id, now())
  on conflict (effective_from) do update set start_min = excluded.start_min, grace_min = excluded.grace_min,
    full_min = excluded.full_min, lunch_min = excluded.lunch_min, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  insert into public.attendance_audit (changed_by, action, att_date, old_value, new_value)
  values (v_me.id, 'rules_change', v_from, v_old,
          jsonb_build_object('start_min', v_start, 'grace_min', v_grace, 'full_min', v_full, 'lunch_min', v_lunch)::text);
end $$;

-- ===== Slice G: leave requests (docs/specs/G-leave.md) =====
-- A person asks for leave on their own days; HR decides (the owner, 2026-12-16: not supervisors). Approving writes the leave code, as the
-- decider, on each working day that has no mark yet; the attendance trigger writes the usual audit rows. A waiting request
-- can be cancelled by its owner. Defaults to confirm: 7 days back to 90 ahead, at most 31 days; HL is one day and counts
-- 0.5; CO needs the comp-off balance; no yearly limits (each request shows its "days").
create or replace function private.leave_codes()      returns text[] language sql immutable set search_path = '' as $$ select '{CL,SL,HL,LOP,CO,EL}'::text[] $$;
create or replace function private.leave_back_days()  returns int language sql immutable set search_path = '' as 'select 7';   -- request_leave: the first day at most this far back
create or replace function private.leave_ahead_days() returns int language sql immutable set search_path = '' as 'select 90';  -- the last day at most this far ahead
create or replace function private.leave_max_days()   returns int language sql immutable set search_path = '' as 'select 31';  -- calendar days in one request

create table if not exists public.leave_requests (
  id          bigint generated always as identity primary key,
  employee_id uuid not null references public.profiles(id),
  from_date   date not null,
  to_date     date not null,
  code        text not null references public.status_codes(code),
  reason      text not null check (reason = btrim(reason) and char_length(reason) between 1 and 300),
  status      text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  decided_by  uuid references public.profiles(id),  -- the owner themselves for 'cancelled'
  decided_at  timestamptz,
  created_at  timestamptz not null default now(),
  check (to_date >= from_date),
  check ((status = 'pending' and decided_by is null and decided_at is null) or (status <> 'pending' and decided_by is not null and decided_at is not null))
);
create index if not exists leave_requests_employee_idx on public.leave_requests (employee_id, from_date);
alter table public.leave_requests enable row level security;  -- no policy: RPCs only

-- Leave days a request takes: its working days (not private.is_off_day), 0.5 each for HL.
create or replace function private.leave_days(p_from date, p_to date, p_code text) returns numeric
language sql stable set search_path = '' as $$
  select count(*) * case when p_code = 'HL' then 0.5 else 1 end
  from generate_series(0, p_to - p_from) i where not private.is_off_day(p_from + i)
$$;

-- private.comp_off_left (comp-off days left) is defined in slice O's block, with the rule for what earns.

create or replace function private.leave_json(r public.leave_requests, p_me public.profiles) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', r.id, 'employee_id', r.employee_id,
    'full_name', (select p.full_name from public.profiles p where p.id = r.employee_id),
    'code', r.code, 'from_date', r.from_date, 'to_date', r.to_date, 'days', private.leave_days(r.from_date, r.to_date, r.code),
    'reason', r.reason, 'status', r.status,
    'decided_by_name', (select p.full_name from public.profiles p where p.id = r.decided_by),
    'decided_at', r.decided_at, 'created_at', r.created_at,
    'can_decide', r.status = 'pending' and r.employee_id <> p_me.id and p_me.role = 'hr')  -- HR only (the owner, 2026-12-16)
$$;

-- p = {code, from_date, to_date 'YYYY-MM-DD', reason}. Always the caller's own leave, with at least one working day.
-- overlap: a waiting or approved request already covers one of the days. CO: no_comp_off unless the balance covers
-- this request and the caller's other waiting CO requests.
create or replace function public.request_leave(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me   public.profiles := private.me();
  v_code text;
  v_from date;
  v_to   date;
  v_r    public.leave_requests;
begin
  perform private.check_rate('write', private.write_limit());
  if jsonb_typeof(p) is distinct from 'object' then raise exception 'invalid_input'; end if;
  v_code := p ->> 'code';
  if not coalesce(v_code = any (private.leave_codes()), false)
     or coalesce(p ->> 'from_date', '') !~ '^\d{4}-\d{2}-\d{2}$' or coalesce(p ->> 'to_date', '') !~ '^\d{4}-\d{2}-\d{2}$'
     or not private.plain(p ->> 'reason') then
    raise exception 'invalid_input';
  end if;
  v_from := (p ->> 'from_date')::date;
  v_to := (p ->> 'to_date')::date;
  if v_to < v_from or v_to - v_from >= private.leave_max_days() or (v_code = 'HL' and v_to <> v_from)
     or v_from < private.today() - private.leave_back_days() or v_to > private.today() + private.leave_ahead_days()
     or private.leave_days(v_from, v_to, v_code) = 0 or extract(year from v_from) <> extract(year from v_to) then  -- one leave year
    raise exception 'invalid_input';
  end if;
  if not exists (select 1 from public.status_codes where code = v_code and active) then raise exception 'unknown_code'; end if;
  if v_code = 'EL' and not private.el_eligible(v_me.worker_type, v_me.role) then raise exception 'el_not_allowed'; end if;
  if v_code = 'EL' and v_from < private.el_unlocks_on(v_me.doj) then raise exception 'el_locked'; end if;
  perform 1 from public.profiles where id = v_me.id for update;  -- one request at a time per person, so the checks below cannot race
  if exists (select 1 from public.leave_requests r where r.employee_id = v_me.id and r.status in ('pending', 'approved')
             and r.from_date <= v_to and r.to_date >= v_from) then
    raise exception 'overlap';
  end if;
  if v_code = 'CO' and private.comp_off_left(v_me.id) < private.leave_days(v_from, v_to, v_code) + coalesce((
       select sum(private.leave_days(r.from_date, r.to_date, r.code)) from public.leave_requests r
        where r.employee_id = v_me.id and r.status = 'pending' and r.code = 'CO'), 0) then
    raise exception 'no_comp_off';
  end if;
  -- Slice P: CL (HL is 0.5 of it), SL and EL need the year's balance to cover this request and the caller's other waiting ones.
  if v_code in ('CL', 'HL', 'SL', 'EL') and (private.leave_balance(v_me, extract(year from v_from)::int)
       -> case v_code when 'HL' then 'cl' else lower(v_code) end ->> 'balance')::numeric
     < private.leave_days(v_from, v_to, v_code) + coalesce((
       select sum(private.leave_days(r.from_date, r.to_date, r.code)) from public.leave_requests r
        where r.employee_id = v_me.id and r.status = 'pending' and extract(year from r.from_date) = extract(year from v_from)
          and case r.code when 'HL' then 'CL' else r.code end = case v_code when 'HL' then 'CL' else v_code end), 0) then
    raise exception 'no_balance';
  end if;
  insert into public.leave_requests (employee_id, from_date, to_date, code, reason)
  values (v_me.id, v_from, v_to, v_code, btrim(p ->> 'reason'))
  returning * into v_r;
  return private.leave_json(v_r, v_me);
exception
  when integrity_constraint_violation or data_exception then raise exception 'invalid_input';
end $$;

-- HR all; everyone else, supervisors too, their own (HR decides them). p_status: pending, approved, rejected,
-- cancelled or all. Newest first, at most private.max_page().
create or replace function public.get_leave_requests(p_status text default 'pending')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me public.profiles := private.me();
begin
  perform private.check_rate('read', private.read_limit());
  if p_status is null or p_status not in ('pending', 'approved', 'rejected', 'cancelled', 'all') then raise exception 'invalid_input'; end if;
  return coalesce((
    select jsonb_agg(private.leave_json(r, v_me) order by r.id desc)
    from public.leave_requests r
    where r.id in (select q.id from public.leave_requests q
                   where (p_status = 'all' or q.status = p_status) and (v_me.role = 'hr' or q.employee_id = v_me.id)
                   order by q.id desc limit private.max_page())
  ), '[]');
end $$;

-- HR only (the owner, 2026-12-16: a supervisor gets forbidden); nobody for themselves. Approving needs an active person and code and
-- writes the code on each working day that has no mark; off days and marked days come back in skipped, as {date, why}.
-- CO: no_comp_off, and nothing changes, unless the balance covers the days written. Returns the request plus written and skipped.
create or replace function public.decide_leave(p_id bigint, p_approve boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me      public.profiles := private.me();
  v_r       public.leave_requests;
  v_days    date[] := '{}';
  v_skipped jsonb := '[]';
  v_written int := 0;
  d         date;
begin
  if v_me.role <> 'hr' then raise exception 'forbidden'; end if;
  perform private.check_rate('write', private.write_limit());
  select * into v_r from public.leave_requests where id = p_id for update;
  if not found or p_approve is null then raise exception 'invalid_input'; end if;
  if v_r.employee_id = v_me.id then raise exception 'forbidden'; end if;
  if v_r.status <> 'pending' then raise exception 'already_decided'; end if;
  if p_approve then
    if not exists (select 1 from public.profiles where id = v_r.employee_id and active) then raise exception 'invalid_input'; end if;
    if not exists (select 1 from public.status_codes where code = v_r.code and active) then raise exception 'unknown_code'; end if;
    if v_r.code = 'EL' and not exists (select 1 from public.profiles e where e.id = v_r.employee_id and private.el_eligible(e.worker_type, e.role)) then
      raise exception 'el_not_allowed';
    end if;
    perform 1 from public.profiles where id = v_r.employee_id for update;  -- the same per-person lock as request_leave
    for d in select v_r.from_date + i from generate_series(0, v_r.to_date - v_r.from_date) i loop
      if private.is_off_day(d) then
        v_skipped := v_skipped || jsonb_build_object('date', d, 'why', 'off_day');
      elsif exists (select 1 from public.attendance a where a.employee_id = v_r.employee_id and a.att_date = d and not private.is_auto_absent(a.status, a.note, a.marked_by)) then
        v_skipped := v_skipped || jsonb_build_object('date', d, 'why', 'marked');
      else
        v_days := v_days || d;
      end if;
    end loop;
    if v_r.code = 'CO' and private.comp_off_left(v_r.employee_id) < cardinality(v_days) then raise exception 'no_comp_off'; end if;
    insert into public.attendance (employee_id, att_date, status, marked_by)
    select v_r.employee_id, x, v_r.code, v_me.id from unnest(v_days) x
    on conflict (employee_id, att_date) do update set status = excluded.status, note = null, marked_by = excluded.marked_by, updated_at = now()
      where private.is_auto_absent(public.attendance.status, public.attendance.note, public.attendance.marked_by);  -- only an automatic A (the skip above)
    get diagnostics v_written = row_count;
  end if;
  update public.leave_requests set status = case when p_approve then 'approved' else 'rejected' end,
    decided_by = v_me.id, decided_at = now() where id = v_r.id returning * into v_r;
  return private.leave_json(v_r, v_me) || jsonb_build_object('written', v_written, 'skipped', v_skipped);
exception
  when integrity_constraint_violation or data_exception then raise exception 'invalid_input';
end $$;

-- The owner withdraws a waiting request. Nothing was written for it, so nothing is removed.
create or replace function public.cancel_leave(p_id bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me public.profiles := private.me();
  v_r  public.leave_requests;
begin
  perform private.check_rate('write', private.write_limit());
  select * into v_r from public.leave_requests where id = p_id for update;
  if not found then raise exception 'invalid_input'; end if;
  if v_r.employee_id <> v_me.id then raise exception 'forbidden'; end if;
  if v_r.status <> 'pending' then raise exception 'already_decided'; end if;
  update public.leave_requests set status = 'cancelled', decided_by = v_me.id, decided_at = now() where id = v_r.id returning * into v_r;
  return private.leave_json(v_r, v_me);
end $$;

-- ===== Slice P (Thursday): date of leaving =====
-- HR sets it through upsert_employee / import (audited there as profile_change). It deactivates nobody; HR still does that.
alter table public.profiles add column if not exists date_of_leaving date;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.profiles'::regclass and conname = 'profiles_leaving_after_doj') then
    alter table public.profiles add constraint profiles_leaving_after_doj check (date_of_leaving >= doj);
  end if;
end $$;

-- ===== Slice H: import employees from Excel (docs/specs/H-import.md) =====
-- p = [{row, emp_code, full_name, email, department, phone, doj, wfh_eligible, worker_type}], 1 to private.max_rows() rows. Rows match
-- people by emp_code; a new code creates a person. A blank cell (missing, null or '') keeps the value. Role, team and active
-- are never changed here, and an email change is refused (it would unlink the Google sign-in). One transaction and one
-- write: the first bad row stops it with invalid_input or duplicate, detail 'row <n>'. Returns {created, updated, unchanged}.
create or replace function public.import_employees(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me      public.profiles := private.require_hr();
  v_row     jsonb;
  v_n       text;
  v_q       jsonb;
  v_was     jsonb;
  v_now     jsonb;
  v_codes   text[] := '{}';
  v_emails  text[] := '{}';
  v_created int := 0;
  v_updated int := 0;
  v_same    int := 0;
begin
  perform private.check_rate('write', private.write_limit());
  if jsonb_typeof(p) is distinct from 'array' or jsonb_array_length(p) = 0 then raise exception 'invalid_input'; end if;
  if jsonb_array_length(p) > private.max_rows() then raise exception 'too_many_rows'; end if;
  for v_row in select value from jsonb_array_elements(p) loop
    v_n := coalesce(v_row ->> 'row', '?');
    begin
      if jsonb_typeof(v_row) is distinct from 'object' then raise exception 'invalid_input'; end if;
      select coalesce(jsonb_object_agg(key, value), '{}') into v_q from jsonb_each(v_row)
       where key in ('emp_code', 'full_name', 'email', 'department', 'phone', 'doj', 'wfh_eligible', 'worker_type')
         and jsonb_typeof(value) <> 'null' and btrim(value #>> '{}') <> '';
      if v_q ? 'worker_type' then v_q := v_q || jsonb_build_object('worker_type', lower(btrim(v_q ->> 'worker_type'))); end if;  -- Staff or Labour, any case
      if btrim(v_q ->> 'emp_code') = any (v_codes) or lower(btrim(v_q ->> 'email')) = any (v_emails) then raise exception 'duplicate'; end if;
      v_codes := v_codes || btrim(v_q ->> 'emp_code');
      v_emails := v_emails || lower(btrim(v_q ->> 'email'));
      select to_jsonb(x) - 'user_id' - 'created_at' into v_was from public.profiles x where x.emp_code = btrim(v_q ->> 'emp_code');
      if v_was is not null then
        if v_q ? 'email' and lower(btrim(v_q ->> 'email')) <> v_was ->> 'email' then raise exception 'invalid_input'; end if;
        v_q := (v_q - 'email' - 'emp_code') || jsonb_build_object('id', v_was ->> 'id');
      end if;
      v_now := private.save_profile(v_q, v_me);
    exception
      when unique_violation then raise exception 'duplicate' using detail = 'row ' || v_n;
      when integrity_constraint_violation or data_exception then raise exception 'invalid_input' using detail = 'row ' || v_n;
      when raise_exception then raise exception '%', sqlerrm using detail = 'row ' || v_n;
    end;
    if v_was is null then v_created := v_created + 1;
    elsif v_now is distinct from v_was then v_updated := v_updated + 1;
    else v_same := v_same + 1;
    end if;
  end loop;
  return jsonb_build_object('created', v_created, 'updated', v_updated, 'unchanged', v_same);
end $$;

-- ===== Slice N: HR's full export =====
-- The audit action export_all, added the same additive way as slice F's actions.
do $$
declare v_def text; v_list text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.attendance_audit'::regclass and conname = 'attendance_audit_action_check';
  if v_def is null or v_def not like '%''export_all''%' then
    select string_agg(quote_literal(a), ', ' order by a) into v_list from (
      select m[1] as a from regexp_matches(coalesce(v_def, ''), '''([a-z_]+)''', 'g') m union select 'export_all') s;
    alter table public.attendance_audit drop constraint if exists attendance_audit_action_check;
    execute 'alter table public.attendance_audit add constraint attendance_audit_action_check check (action in (' || v_list || '))';
  end if;
end $$;

-- HR's one-workbook download of one year (audit c), as {table: [rows]}; profiles without the Google link (user_id).
-- p_year null: this year, India time. Tables with a date give that year's rows by their own date (leave: any day in the
-- year; leave_adjustments: leave_year); the reference tables are whole. checkins and attendance_audit are left out: the
-- Drive backup holds both, and the audit log has its own screen. Read budget; audit export_all with the year and the row
-- counts. A new table must be added here or to the left-out list (tests/db/import_export.test.js checks).
-- shortcut: one reply holds a year (fine for ~120 people); page it by table if the reply passes ~20 MB.
drop function if exists public.export_all();  -- before audit c it took no year
create or replace function public.export_all(p_year int default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me   public.profiles := private.require_hr();
  v_year int := coalesce(p_year, extract(year from private.today())::int);
  v_from date;
  v_to   date;
  v_out  jsonb;
begin
  perform private.check_rate('read', private.read_limit());
  if v_year not between 2000 and 9999 then raise exception 'invalid_input'; end if;
  v_from := make_date(v_year, 1, 1);
  v_to   := make_date(v_year, 12, 31);
  select jsonb_build_object(
    'profiles',            (select coalesce(jsonb_agg(to_jsonb(x) - 'user_id' order by x.emp_code), '[]') from public.profiles x),
    'status_codes',        (select coalesce(jsonb_agg(to_jsonb(x) order by x.sort, x.code), '[]') from public.status_codes x),
    'attendance',          (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from public.attendance x where x.att_date between v_from and v_to),
    'zones',               (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from public.zones x),
    'zone_people',         (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from public.zone_people x),  -- spec R1
    'correction_requests', (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from public.correction_requests x where x.att_date between v_from and v_to),
    'holidays',            (select coalesce(jsonb_agg(to_jsonb(x) order by x.holiday_date), '[]') from public.holidays x),
    'work_rules',          (select coalesce(jsonb_agg(to_jsonb(x) order by x.effective_from), '[]') from public.work_rules x),
    'leave_requests',      (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from public.leave_requests x where x.from_date <= v_to and x.to_date >= v_from),
    'overtime_requests',   (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from public.overtime_requests x where x.att_date between v_from and v_to),
    'od_requests',         (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from public.od_requests x where x.att_date between v_from and v_to),
    'leave_adjustments',   (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from public.leave_adjustments x where x.leave_year = v_year),
    'permission_requests', (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from public.permission_requests x where x.att_date between v_from and v_to),
    'policies',            (select coalesce(jsonb_agg(to_jsonb(x) order by x.key), '[]') from public.policies x),
    'departments',         (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from public.departments x),
    'holiday_work_requests', (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from public.holiday_work_requests x where x.att_date between v_from and v_to)
  ) into v_out;
  insert into public.attendance_audit (changed_by, action, new_value)
  values (v_me.id, 'export_all', (jsonb_build_object('year', v_year) || (select jsonb_object_agg(key, jsonb_array_length(value)) from jsonb_each(v_out)))::text);
  return v_out;
end $$;

-- ===== Slice O: worker type, the comp-off rule, overtime, OD requests, the 18:00 automatic check-out =====
-- The owner's rules, docs/orders/2026-12-17.md. No O spec exists: CONTRACT marks this interface as proposed by backend.
create or replace function private.ot_day_min()   returns int language sql immutable set search_path = '' as 'select 480';   -- approved overtime minutes that earn a labourer 1 comp-off day
create or replace function private.auto_out_min() returns int language sql immutable set search_path = '' as 'select 1110';  -- 18:30 India (spec M, R4): the evening check-out, the start of overtime, check-in closed but for labourers

-- 'labour' or 'staff'; HR sets it in People or the import (audited there as profile_change).
alter table public.profiles add column if not exists worker_type text not null default 'staff';
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.profiles'::regclass and conname = 'profiles_worker_type_check') then
    alter table public.profiles add constraint profiles_worker_type_check check (worker_type in ('labour', 'staff'));
  end if;
end $$;

create table if not exists public.overtime_requests (
  id          bigint generated always as identity primary key,
  employee_id uuid not null references public.profiles(id),
  att_date    date not null,
  from_min    int not null check (from_min between 0 and 1439),  -- India minutes after midnight, one day (no overnight entry)
  to_min      int not null check (to_min between 1 and 1440),
  note        text not null check (note = btrim(note) and char_length(note) between 1 and 300),
  status      text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  decided_by  uuid references public.profiles(id),
  decided_at  timestamptz,
  created_at  timestamptz not null default now(),
  check (to_min > from_min),
  check ((status = 'pending') = (decided_at is null))
);
create index if not exists overtime_requests_employee_idx on public.overtime_requests (employee_id, att_date);
alter table public.overtime_requests enable row level security;
alter table public.overtime_requests add column if not exists minutes int check (minutes between 0 and 1440);  -- spec M: the hours; null on old typed rows (to - from)
alter table public.overtime_requests add column if not exists minutes_by uuid references public.profiles(id);  -- spec M: the HR who set minutes; null = the server
create or replace function private.auto_ot_note() returns text language sql immutable set search_path = '' as $$ select 'Recorded automatically from the switch' $$;

create table if not exists public.od_requests (
  id           bigint generated always as identity primary key,
  employee_id  uuid not null references public.profiles(id),
  att_date     date not null,
  place        text not null check (place = btrim(place) and char_length(place) between 1 and 100),
  reason       text not null check (reason = btrim(reason) and char_length(reason) between 1 and 300),
  status       text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by uuid not null references public.profiles(id),
  decided_by   uuid references public.profiles(id),
  decided_at   timestamptz,
  created_at   timestamptz not null default now(),
  check ((status = 'pending') = (decided_at is null))
);
create index if not exists od_requests_employee_idx on public.od_requests (employee_id, att_date);
alter table public.od_requests enable row level security;
-- Spec R2: the OD window, India minutes from midnight, to by 18:30. Both null on a request made before spec R: the whole day.
-- Added here, not in the create above, so a new and an upgraded database keep the same column order (the backup's restore).
alter table public.od_requests add column if not exists from_min int;
alter table public.od_requests add column if not exists to_min int;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'od_requests_window' and conrelid = 'public.od_requests'::regclass) then
    alter table public.od_requests add constraint od_requests_window check ((from_min is null) = (to_min is null)
      and (from_min is null or (from_min >= 0 and from_min < to_min and to_min <= private.auto_out_min())));
  end if;
end $$;

-- A worked day (a mark with present_value > 0) earns 1 comp-off day when it is a company holiday (everyone, a Sunday too),
-- or a Sunday: for everyone before private.sunday_rule_from(), from then for labourers only.
create or replace function private.earns_day(p_day date, p_worker text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.holidays h where h.holiday_date = p_day)
      or (extract(isodow from p_day) = 7 and (p_day < private.sunday_rule_from() or p_worker = 'labour'))
$$;

-- Comp-off earned, all time (it never expires): the worked days that earn (private.earns_day); and for a labourer one day per
-- private.ot_day_min() minutes of approved overtime, summed over all time; plus HR's CO adjustments (slice P; plpgsql, as
-- leave_adjustments is created further down).
create or replace function private.comp_off_earned(p_employee uuid) returns numeric
language plpgsql stable security definer set search_path = '' as $$
begin
  return (with w as (select x.worker_type from public.profiles x where x.id = p_employee),
  m as (select a.att_date from public.attendance a join public.status_codes s on s.code = a.status
         where a.employee_id = p_employee and s.present_value > 0
           and (extract(isodow from a.att_date) = 7 or a.att_date in (select h.holiday_date from public.holidays h))  -- speed: only these can earn
           and private.earns_day(a.att_date, (select worker_type from w)))
  select (select count(*) from m)
       + case when (select worker_type from w) = 'labour'
              then floor(coalesce((select sum(coalesce(o.minutes, o.to_min - o.from_min)) from public.overtime_requests o
                                    where o.employee_id = p_employee and o.status = 'approved'), 0)::numeric / private.ot_day_min())
              else 0 end)
       + coalesce((select sum(x.days) from public.leave_adjustments x where x.employee_id = p_employee and x.code = 'CO'), 0);
end $$;

create or replace function private.comp_off_used(p_employee uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select count(*)::numeric from public.attendance a join public.status_codes s on s.code = a.status
   where a.employee_id = p_employee and s.is_comp_off
$$;

create or replace function private.comp_off_left(p_employee uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select private.comp_off_earned(p_employee) - private.comp_off_used(p_employee)
$$;

-- Team requests (overtime, OD): HR decides for anyone; a supervisor for their team while the day is at most
-- private.sup_days() back (date_locked); nobody for themselves (forbidden).
create or replace function private.team_can_decide(p_me public.profiles, p_emp uuid, p_day date) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_emp <> p_me.id and (p_me.role = 'hr' or (p_me.role = 'supervisor' and p_day >= private.today() - private.sup_days()
     and exists (select 1 from public.profiles t where t.id = p_emp and t.supervisor_id = p_me.id)))
$$;

create or replace function private.check_team_decider(p_me public.profiles, p_emp uuid, p_day date) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_emp = p_me.id then raise exception 'forbidden'; end if;
  if p_me.role = 'hr' then return; end if;
  if p_me.role <> 'supervisor' or not exists (select 1 from public.profiles t where t.id = p_emp and t.supervisor_id = p_me.id) then
    raise exception 'forbidden';
  end if;
  if p_day < private.today() - private.sup_days() then raise exception 'date_locked'; end if;
end $$;

create or replace function private.hhmm(p_min int) returns text language sql immutable set search_path = '' as $$
  select lpad((p_min / 60)::text, 2, '0') || ':' || lpad((p_min % 60)::text, 2, '0')
$$;

create or replace function private.overtime_json(r public.overtime_requests, p_me public.profiles) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', r.id, 'employee_id', r.employee_id, 'full_name', p.full_name,
    'att_date', r.att_date, 'from', private.hhmm(r.from_min), 'to', private.hhmm(r.to_min), 'minutes', coalesce(r.minutes, r.to_min - r.from_min),
    'auto', r.note = private.auto_ot_note(), 'hr_set', r.minutes_by is not null, 'note', r.note, 'status', r.status,
    'decided_by_name', (select d.full_name from public.profiles d where d.id = r.decided_by),
    'decided_at', r.decided_at, 'created_at', r.created_at,
    'check_in', c.check_in, 'check_out', c.check_out, 'auto_out', c.auto_out,  -- the day's times, read live (T-117)
    'on_at', c.on_at, 'last_inside_at', c.last_inside_at,  -- the last ON and the last sighting (R18)
    'can_decide', r.status = 'pending' and private.team_can_decide(p_me, r.employee_id, r.att_date)) || private.position_json(c, p_me)
  from public.profiles p left join public.checkins c on c.employee_id = r.employee_id and c.att_date = r.att_date
  where p.id = r.employee_id
$$;

-- An overtime entry (spec M): not on a Sunday or company holiday (off_day), a labourer's (forbidden), from private.auto_out_min()
-- (overtime_outside). request_overtime and decide_overtime (approving) both call it. p_to is kept for the callers.
create or replace function private.check_overtime(p_emp uuid, p_day date, p_from int, p_to int) returns void
language plpgsql stable set search_path = '' as $$
begin
  if private.is_off_day(p_day) then raise exception 'off_day'; end if;
  if (select worker_type from public.profiles where id = p_emp) is distinct from 'labour' then raise exception 'forbidden'; end if;
  if p_from < private.auto_out_min() then raise exception 'overtime_outside'; end if;
end $$;

-- p = {employee_id, att_date 'YYYY-MM-DD', from 'HH:MM', to 'HH:MM', note}: HR adds a labourer's evening the switch missed (a dead
-- phone; spec M, R7), never their own (R18). India times, to after from, today back to private.corr_days() days, not ahead of now. One waiting or
-- approved entry per person and day (overlap). Audited as overtime_change.
create or replace function public.request_overtime(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me   public.profiles := private.require_hr();
  v_now  timestamp := now() at time zone private.tz();
  v_emp  uuid;
  v_day  date;
  v_from int;
  v_to   int;
  v_r    public.overtime_requests;
begin
  perform private.check_rate('write', private.write_limit());
  if jsonb_typeof(p) is distinct from 'object' or coalesce(p ->> 'att_date', '') !~ '^\d{4}-\d{2}-\d{2}$'
     or coalesce(p ->> 'from', '') !~ '^([01]\d|2[0-3]):[0-5]\d$' or coalesce(p ->> 'to', '') !~ '^([01]\d|2[0-3]):[0-5]\d$'
     or not private.plain(p ->> 'note') then
    raise exception 'invalid_input';
  end if;
  v_emp := (p ->> 'employee_id')::uuid;
  v_day := (p ->> 'att_date')::date;
  v_from := split_part(p ->> 'from', ':', 1)::int * 60 + split_part(p ->> 'from', ':', 2)::int;
  v_to := split_part(p ->> 'to', ':', 1)::int * 60 + split_part(p ->> 'to', ':', 2)::int;
  if v_to <= v_from or v_day > private.today() or v_day < private.today() - private.corr_days()
     or (v_day = private.today() and v_to > extract(hour from v_now) * 60 + extract(minute from v_now))
     or not exists (select 1 from public.profiles where id = v_emp and active) then
    raise exception 'invalid_input';
  end if;
  if v_emp = v_me.id then raise exception 'forbidden'; end if;
  perform private.check_overtime(v_emp, v_day, v_from, v_to);
  perform 1 from public.profiles where id = v_emp for update;  -- one entry at a time per person (the switch takes it too)
  if exists (select 1 from public.overtime_requests r where r.employee_id = v_emp and r.att_date = v_day
             and r.status in ('pending', 'approved')) then
    raise exception 'overlap';
  end if;
  insert into public.overtime_requests (employee_id, att_date, from_min, to_min, note)
  values (v_emp, v_day, v_from, v_to, btrim(p ->> 'note')) returning * into v_r;
  insert into public.attendance_audit (changed_by, action, employee_id, att_date, old_value, new_value)
  values (v_me.id, 'overtime_change', v_emp, v_day, null,
          jsonb_build_object('id', v_r.id, 'from', p ->> 'from', 'to', p ->> 'to', 'minutes', v_to - v_from, 'note', v_r.note)::text);
  return private.overtime_json(v_r, v_me);
exception
  when integrity_constraint_violation or data_exception then raise exception 'invalid_input';
end $$;

-- Own entries; a supervisor also their team's; HR all. p_status: pending, approved, rejected, cancelled or all. Newest first.
create or replace function public.get_overtime(p_status text default 'pending')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me public.profiles := private.me();
begin
  perform private.check_rate('read', private.read_limit());
  if p_status is null or p_status not in ('pending', 'approved', 'rejected', 'cancelled', 'all') then raise exception 'invalid_input'; end if;
  return coalesce((
    select jsonb_agg(private.overtime_json(r, v_me) order by r.id desc)
    from public.overtime_requests r
    where r.id in (select q.id from public.overtime_requests q
                   where (p_status = 'all' or q.status = p_status) and private.can_see(q.employee_id)
                   order by q.id desc limit private.max_page())
  ), '[]');
end $$;

-- Approved minutes count towards a labourer's comp-off (private.comp_off_earned). Approving needs an active person.
create or replace function public.decide_overtime(p_id bigint, p_approve boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me public.profiles := private.me();
  v_r  public.overtime_requests;
begin
  if v_me.role not in ('hr', 'supervisor') then raise exception 'forbidden'; end if;
  perform private.check_rate('write', private.write_limit());
  select * into v_r from public.overtime_requests where id = p_id for update;
  if not found or p_approve is null then raise exception 'invalid_input'; end if;
  perform private.check_team_decider(v_me, v_r.employee_id, v_r.att_date);
  if v_r.status <> 'pending' then raise exception 'already_decided'; end if;
  if p_approve and not exists (select 1 from public.profiles where id = v_r.employee_id and active) then raise exception 'invalid_input'; end if;
  if p_approve then perform private.check_overtime(v_r.employee_id, v_r.att_date, v_r.from_min, v_r.to_min); end if;  -- again: times can change
  update public.overtime_requests set status = case when p_approve then 'approved' else 'rejected' end,
    decided_by = v_me.id, decided_at = now() where id = v_r.id returning * into v_r;
  return private.overtime_json(v_r, v_me);
end $$;

create or replace function public.cancel_overtime(p_id bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me public.profiles := private.me();
  v_r  public.overtime_requests;
begin
  perform private.check_rate('write', private.write_limit());
  select * into v_r from public.overtime_requests where id = p_id for update;
  if not found then raise exception 'invalid_input'; end if;
  if v_r.employee_id <> v_me.id then raise exception 'forbidden'; end if;
  if v_r.status <> 'pending' then raise exception 'already_decided'; end if;
  update public.overtime_requests set status = 'cancelled', decided_by = v_me.id, decided_at = now() where id = v_r.id returning * into v_r;
  return private.overtime_json(v_r, v_me);
end $$;

-- Spec R2. Inside an approved OD's window this India minute (a request without times: all day), check-in skips the zone
-- check and ping_location never checks out (they are at a site). One approved OD per person and day at most (request_od).
drop function if exists private.on_od(uuid, date);
create or replace function private.in_od(p_emp uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.od_requests r
    where r.employee_id = p_emp and r.att_date = private.today() and r.status = 'approved'
      and (r.from_min is null or extract(hour from now() at time zone private.tz()) * 60 + extract(minute from now() at time zone private.tz())
                                 between r.from_min and r.to_min))
$$;

-- When the approved OD window of a person's day ends, or null (no OD, or one for the whole day).
create or replace function private.od_end(p_emp uuid, p_day date) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select (r.att_date + make_interval(mins => r.to_min)) at time zone private.tz() from public.od_requests r
   where r.employee_id = p_emp and r.att_date = p_day and r.status = 'approved' and r.to_min is not null limit 1
$$;

-- Where the evening jobs close a row still ON at p_at, its day's 18:30: on a day whose OD window ended with no sighting inside a
-- zone after the end, at the OD end (never before the last ON); otherwise at p_at.
create or replace function private.close_at(p_row public.checkins, p_at timestamptz) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select case when e is not null and (p_row.last_inside_at is null or p_row.last_inside_at <= e)
              then greatest(e, coalesce(p_row.on_at, p_row.check_in)) else p_at end
    from private.od_end(p_row.employee_id, p_row.att_date) e
$$;

create or replace function private.od_json(r public.od_requests, p_me public.profiles) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', r.id, 'employee_id', r.employee_id,
    'full_name', (select p.full_name from public.profiles p where p.id = r.employee_id),
    'att_date', r.att_date, 'from', private.hhmm(r.from_min), 'to', private.hhmm(r.to_min),  -- null on a request from before spec R
    'place', r.place, 'reason', r.reason, 'status', r.status,
    'requested_by_name', (select p.full_name from public.profiles p where p.id = r.requested_by),
    'decided_by_name', (select p.full_name from public.profiles p where p.id = r.decided_by),
    'decided_at', r.decided_at, 'created_at', r.created_at,
    'can_decide', r.status = 'pending' and p_me.role = 'hr' and r.employee_id <> p_me.id)  -- spec R2: HR only, never their own
$$;

-- p = {employee_id (left out: the caller), att_date, from, to, place, reason}: for oneself, or a supervisor for their team.
-- from and to are 'HH:MM' India time, to after from and by 18:30 (spec R2). The day is
-- today back to private.sup_days() days, up to private.leave_ahead_days() ahead; the person is active. One waiting or
-- approved request per person and day (overlap).
create or replace function public.request_od(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me  public.profiles := private.me();
  v_emp uuid;
  v_day date;
  v_from int;
  v_to  int;
  v_r   public.od_requests;
begin
  perform private.check_rate('write', private.write_limit());
  if jsonb_typeof(p) is distinct from 'object' or coalesce(p ->> 'att_date', '') !~ '^\d{4}-\d{2}-\d{2}$'
     or coalesce(p ->> 'from', '') !~ '^([01]\d|2[0-3]):[0-5]\d$' or coalesce(p ->> 'to', '') !~ '^([01]\d|2[0-3]):[0-5]\d$'
     or not private.plain(p ->> 'place') or not private.plain(p ->> 'reason') then
    raise exception 'invalid_input';
  end if;
  v_from := split_part(p ->> 'from', ':', 1)::int * 60 + split_part(p ->> 'from', ':', 2)::int;
  v_to := split_part(p ->> 'to', ':', 1)::int * 60 + split_part(p ->> 'to', ':', 2)::int;
  if v_to <= v_from or v_to > private.auto_out_min() then raise exception 'invalid_input'; end if;
  v_emp := coalesce((p ->> 'employee_id')::uuid, v_me.id);
  if v_emp <> v_me.id and not (v_me.role = 'supervisor'
     and exists (select 1 from public.profiles t where t.id = v_emp and t.supervisor_id = v_me.id)) then
    raise exception 'forbidden';
  end if;
  if not exists (select 1 from public.profiles where id = v_emp and active) then raise exception 'invalid_input'; end if;
  v_day := (p ->> 'att_date')::date;
  if v_day < private.today() - private.sup_days() or v_day > private.today() + private.leave_ahead_days() then
    raise exception 'invalid_input';
  end if;
  if private.is_off_day(v_day) then raise exception 'off_day'; end if;  -- no OD on a Sunday or company holiday (the owner, 2026-12-16)
  perform 1 from public.profiles where id = v_emp for update;  -- one request at a time per person
  if exists (select 1 from public.od_requests r where r.employee_id = v_emp and r.att_date = v_day and r.status in ('pending', 'approved'))
             or exists (select 1 from public.leave_requests l where l.employee_id = v_emp and l.status = 'approved'  -- a day of approved leave (LH-01, LH-02)
                        and v_day between l.from_date and l.to_date) then
    raise exception 'overlap';
  end if;
  insert into public.od_requests (employee_id, att_date, from_min, to_min, place, reason, requested_by)
  values (v_emp, v_day, v_from, v_to, btrim(p ->> 'place'), btrim(p ->> 'reason'), v_me.id) returning * into v_r;
  return private.od_json(v_r, v_me);
exception
  when integrity_constraint_violation or data_exception then raise exception 'invalid_input';
end $$;

-- Requests for or by the caller; a supervisor also their team's; HR all. Newest first.
create or replace function public.get_od_requests(p_status text default 'pending')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me public.profiles := private.me();
begin
  perform private.check_rate('read', private.read_limit());
  if p_status is null or p_status not in ('pending', 'approved', 'rejected', 'cancelled', 'all') then raise exception 'invalid_input'; end if;
  return coalesce((
    select jsonb_agg(private.od_json(r, v_me) order by r.id desc)
    from public.od_requests r
    where r.id in (select q.id from public.od_requests q
                   where (p_status = 'all' or q.status = p_status) and (private.can_see(q.employee_id) or q.requested_by = v_me.id)
                   order by q.id desc limit private.max_page())
  ), '[]');
end $$;

-- Approving writes OD on the day when it is empty or P (marked_by the decider, audited by the attendance trigger); any other
-- mark is day_marked and nothing changes. Approving needs an active person. Only HR decides, never their own (spec R2).
create or replace function public.decide_od(p_id bigint, p_approve boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me  public.profiles := private.me();
  v_r   public.od_requests;
  v_old text;
begin
  if v_me.role <> 'hr' then raise exception 'forbidden'; end if;
  perform private.check_rate('write', private.write_limit());
  select * into v_r from public.od_requests where id = p_id for update;
  if not found or p_approve is null then raise exception 'invalid_input'; end if;
  if v_r.employee_id = v_me.id then raise exception 'forbidden'; end if;
  if v_r.status <> 'pending' then raise exception 'already_decided'; end if;
  if p_approve then
    if not exists (select 1 from public.profiles where id = v_r.employee_id and active) then raise exception 'invalid_input'; end if;
    select case when private.is_auto_absent(a.status, a.note, a.marked_by) then null else a.status end into v_old  -- an automatic A counts as empty
      from public.attendance a where a.employee_id = v_r.employee_id and a.att_date = v_r.att_date for update;
    if private.is_off_day(v_r.att_date) then raise exception 'off_day'; end if;  -- the day became a holiday after the request
    if v_old is not null and v_old not in ('P', 'OD') then raise exception 'day_marked'; end if;
    insert into public.attendance (employee_id, att_date, status, marked_by) values (v_r.employee_id, v_r.att_date, 'OD', v_me.id)
    on conflict (employee_id, att_date) do update set status = 'OD', marked_by = excluded.marked_by, updated_at = now(),
      note = case when private.is_auto_absent(public.attendance.status, public.attendance.note, public.attendance.marked_by) then null else public.attendance.note end
     where public.attendance.status <> 'OD';
  end if;
  update public.od_requests set status = case when p_approve then 'approved' else 'rejected' end,
    decided_by = v_me.id, decided_at = now() where id = v_r.id returning * into v_r;
  return private.od_json(v_r, v_me);
end $$;

-- The person it is for, or whoever asked, withdraws a waiting request. Nothing was written for it.
create or replace function public.cancel_od(p_id bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me public.profiles := private.me();
  v_r  public.od_requests;
begin
  perform private.check_rate('write', private.write_limit());
  select * into v_r from public.od_requests where id = p_id for update;
  if not found then raise exception 'invalid_input'; end if;
  if v_me.id not in (v_r.employee_id, v_r.requested_by) then raise exception 'forbidden'; end if;
  if v_r.status <> 'pending' then raise exception 'already_decided'; end if;
  update public.od_requests set status = 'cancelled', decided_by = v_me.id, decided_at = now() where id = v_r.id returning * into v_r;
  return private.od_json(v_r, v_me);
end $$;

-- At private.auto_out_min() India time pg_cron switches OFF everyone still ON today, stamped then, auto_out = true
-- (private.switch_off). A labourer may switch ON again; that time is overtime. Returns how many rows it closed.
-- Spec R2: a day whose OD window ended, with no sighting inside a zone after it, closes at the OD end (private.close_at).
create or replace function private.auto_checkout() returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_at  timestamptz := (private.today() + make_interval(mins => private.auto_out_min())) at time zone private.tz();
  v_row public.checkins;
  v_n   int := 0;
begin
  for v_row in select * from public.checkins c where c.att_date = private.today() and c.check_out is null
                  and coalesce(c.on_at, c.check_in) <= v_at for update loop
    perform private.switch_off(v_row, private.close_at(v_row, v_at), true);
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

-- pg_cron runs the job daily at 13:00 UTC (18:30 India). Supabase: enable the pg_cron extension, then re-run this file.
-- Without pg_cron (tests, a fresh project) nothing is scheduled. cron.schedule with the same name replaces the job.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('auto-checkout', '0 13 * * *', 'select private.auto_checkout()');
  end if;
end $$;

-- ===========================================================================
-- ===== Slice P (Friday): leave balances, EL and HR adjustments =====
-- The owner's rules, docs/orders/2026-12-17.md. The leave year is the calendar year, with no carry-forward. A balance is
-- allowance + HR adjustments - days marked that year (HL is 0.5 CL), computed from the marks and never stored.
-- Comp-off stays all-time (get_comp_off). HR may mark beyond a balance; an employee's own request may not (no_balance).

insert into public.status_codes (code, label, present_value, is_comp_off, sort) values ('EL', 'Earned leave', 0, false, 85)
on conflict (code) do nothing;

-- The audit action leave_adjust, added the same additive way as slice F's actions.
do $$
declare v_def text; v_list text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.attendance_audit'::regclass and conname = 'attendance_audit_action_check';
  if v_def is null or v_def not like '%''leave_adjust''%' then
    select string_agg(quote_literal(a), ', ' order by a) into v_list from (
      select m[1] as a from regexp_matches(coalesce(v_def, ''), '''([a-z_]+)''', 'g') m union select 'leave_adjust') s;
    alter table public.attendance_audit drop constraint if exists attendance_audit_action_check;
    execute 'alter table public.attendance_audit add constraint attendance_audit_action_check check (action in (' || v_list || '))';
  end if;
end $$;

-- HR's additions (+) and removals (-) to a person's CL, SL or EL for one leave year, or to their comp-off (CO, all-time).
create table if not exists public.leave_adjustments (
  id          bigint generated always as identity primary key,
  employee_id uuid not null references public.profiles(id),
  leave_year  int not null check (leave_year between 2020 and 2100),
  code        text not null check (code in ('CL', 'SL', 'EL', 'CO')),
  days        numeric not null check (days <> 0 and abs(days) <= 31 and days * 2 = trunc(days * 2)),  -- steps of 0.5
  reason      text not null check (reason = btrim(reason) and char_length(reason) between 1 and 300),
  created_by  uuid not null references public.profiles(id),
  created_at  timestamptz not null default now()
);
create index if not exists leave_adjustments_employee_idx on public.leave_adjustments (employee_id, leave_year);
alter table public.leave_adjustments enable row level security;  -- no policy: RPCs only

-- CL (12) or SL (9) for a leave year. A joiner whose doj is in that year and on or after private.p_live_from() gets CL 1
-- and SL 0.75 per counted month (the joining month counts when doj is the 1st to 3rd), rounded to the nearest half day,
-- halves up. Nothing for a year before the joining year; the full year for everyone else and for no doj.
create or replace function private.leave_allowance(p_doj date, p_year int, p_code text) returns numeric
language sql immutable set search_path = '' as $$
  select case
    when p_doj is not null and extract(year from p_doj) > p_year then 0
    when p_doj is null or extract(year from p_doj) < p_year or p_doj < private.p_live_from() then case p_code when 'CL' then 12 else 9 end
    else round((12 - extract(month from p_doj) + case when extract(day from p_doj) <= 3 then 1 else 0 end)
               * case p_code when 'CL' then 1 else 0.75 end * 2) / 2
  end
$$;

-- EL (15 a year) is for staff and for every supervisor, a labour-type one too. It unlocks the day after the first work
-- anniversary (no doj: unlocked); in the year it unlocks it is the full 15, and EL marked earlier that year counts against it.
create or replace function private.el_eligible(p_worker text, p_role text) returns boolean
language sql immutable set search_path = '' as $$ select p_worker = 'staff' or p_role = 'supervisor' $$;
create or replace function private.el_unlocks_on(p_doj date) returns date
language sql immutable set search_path = '' as $$ select (p_doj + interval '1 year')::date + 1 $$;

create or replace function private.leave_balance(p public.profiles, p_year int) returns jsonb
language sql stable security definer set search_path = '' as $$
  with m as (select a.status, count(*) as n from public.attendance a
              where a.employee_id = p.id and a.status in ('CL', 'HL', 'SL', 'EL')
                and a.att_date between make_date(p_year, 1, 1) and make_date(p_year, 12, 31) group by a.status),
  j as (select x.code, sum(x.days) as d from public.leave_adjustments x where x.employee_id = p.id and x.leave_year = p_year group by x.code),
  v as (select
    private.leave_allowance(p.doj, p_year, 'CL') as cl_a, coalesce((select d from j where code = 'CL'), 0) as cl_j,
    coalesce((select n from m where status = 'CL'), 0) + 0.5 * coalesce((select n from m where status = 'HL'), 0) as cl_u,
    private.leave_allowance(p.doj, p_year, 'SL') as sl_a, coalesce((select d from j where code = 'SL'), 0) as sl_j,
    coalesce((select n from m where status = 'SL'), 0) as sl_u,
    private.el_eligible(p.worker_type, p.role) as el_ok, private.el_unlocks_on(p.doj) as el_on,
    coalesce((select d from j where code = 'EL'), 0) as el_j, coalesce((select n from m where status = 'EL'), 0) as el_u,
    private.comp_off_earned(p.id) as co_e, private.comp_off_used(p.id) as co_u),
  e as (select v.*, case when el_ok and (el_on is null or extract(year from el_on) <= p_year) then 15 else 0 end as el_a from v)
  select jsonb_build_object('employee_id', p.id, 'full_name', p.full_name, 'year', p_year,
    'cl', jsonb_build_object('allowance', cl_a, 'adjusted', cl_j, 'used', cl_u, 'balance', cl_a + cl_j - cl_u),
    'sl', jsonb_build_object('allowance', sl_a, 'adjusted', sl_j, 'used', sl_u, 'balance', sl_a + sl_j - sl_u),
    'el', jsonb_build_object('eligible', el_ok, 'unlocks_on', el_on, 'allowance', el_a, 'adjusted', el_j, 'used', el_u,
                             'balance', el_a + el_j - el_u),
    'co', jsonb_build_object('earned', co_e, 'used', co_u, 'balance', co_e - co_u),
    'adjustments', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'code', x.code, 'days', x.days, 'reason', x.reason,
        'created_by_name', (select q.full_name from public.profiles q where q.id = x.created_by), 'created_at', x.created_at) order by x.id)
      from public.leave_adjustments x where x.employee_id = p.id and x.leave_year = p_year), '[]'))
  from e
$$;

-- Balances for a leave year (left out: this year), by name: p_employee, or everyone the caller may see (the visibility rule).
create or replace function public.get_leave_balance(p_employee uuid default null, p_year int default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me   public.profiles := private.me();
  v_year int := coalesce(p_year, extract(year from private.today())::int);
begin
  perform private.check_rate('read', private.read_limit());
  if v_year not between 2020 and 2100 then raise exception 'invalid_input'; end if;
  if p_employee is not null and not private.can_see(p_employee) then raise exception 'forbidden'; end if;
  return coalesce((select jsonb_agg(private.leave_balance(p, v_year) order by p.full_name, p.id)
    from public.profiles p where (p_employee is null or p.id = p_employee) and private.can_see(p.id)), '[]');
end $$;

-- p = {employee_id, code CL|SL|EL|CO, days (a non-zero multiple of 0.5, -31..31), reason, leave_year (left out: this year)}.
-- HR only. Audited as leave_adjust; the person sees it in get_leave_balance. A CO adjustment counts in comp-off, all-time.
create or replace function public.adjust_leave(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me public.profiles := private.require_hr();
  v_a  public.leave_adjustments;
begin
  perform private.check_rate('write', private.write_limit());
  if jsonb_typeof(p) is distinct from 'object' or jsonb_typeof(p -> 'days') is distinct from 'number' or not private.plain(p ->> 'reason') then
    raise exception 'invalid_input';
  end if;
  if (p ->> 'employee_id')::uuid = v_me.id then raise exception 'forbidden'; end if;  -- nobody adjusts their own balance (the owner, 2026-12-16)
  insert into public.leave_adjustments (employee_id, leave_year, code, days, reason, created_by)
  values ((p ->> 'employee_id')::uuid, coalesce((p ->> 'leave_year')::int, extract(year from private.today())::int),
          p ->> 'code', (p ->> 'days')::numeric, btrim(p ->> 'reason'), v_me.id)
  returning * into v_a;
  insert into public.attendance_audit (changed_by, action, employee_id, new_value)
  values (v_me.id, 'leave_adjust', v_a.employee_id,
          jsonb_build_object('code', v_a.code, 'days', v_a.days, 'leave_year', v_a.leave_year, 'reason', v_a.reason)::text);
  return jsonb_build_object('id', v_a.id, 'employee_id', v_a.employee_id, 'leave_year', v_a.leave_year, 'code', v_a.code,
    'days', v_a.days, 'reason', v_a.reason, 'created_by_name', v_me.full_name, 'created_at', v_a.created_at);
exception
  when integrity_constraint_violation or data_exception then raise exception 'invalid_input';
end $$;

-- ===== Slice P (Friday): permissions, the automatic Absent, the policies page =====
-- The owner's rules, docs/orders/2026-12-17.md. PERM marks are the one source of truth for permissions: 2 free per calendar
-- month, the 3rd and later show "0.5 day deducted" (counted by the screens from the marks, in days, never money).
create or replace function private.perm_max_min() returns int language sql immutable set search_path = '' as 'select 120';  -- the longest permission, in minutes

-- The audit action policy_edit, added the same additive way as slice F's actions.
do $$
declare v_def text; v_list text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.attendance_audit'::regclass and conname = 'attendance_audit_action_check';
  if v_def is null or v_def not like '%''policy_edit''%' then
    select string_agg(quote_literal(a), ', ' order by a) into v_list from (
      select m[1] as a from regexp_matches(coalesce(v_def, ''), '''([a-z_]+)''', 'g') m union select 'policy_edit') s;
    alter table public.attendance_audit drop constraint if exists attendance_audit_action_check;
    execute 'alter table public.attendance_audit add constraint attendance_audit_action_check check (action in (' || v_list || '))';
  end if;
end $$;

create table if not exists public.permission_requests (
  id          bigint generated always as identity primary key,
  employee_id uuid not null references public.profiles(id),
  att_date    date not null,
  from_min    int not null check (from_min between 0 and 1439),  -- India minutes after midnight
  to_min      int not null check (to_min between 1 and 1440),
  reason      text not null check (reason = btrim(reason) and char_length(reason) between 1 and 300),
  status      text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  decided_by  uuid references public.profiles(id),
  decided_at  timestamptz,
  created_at  timestamptz not null default now(),
  check (to_min > from_min and to_min - from_min <= 120),
  check ((status = 'pending') = (decided_at is null))
);
create index if not exists permission_requests_employee_idx on public.permission_requests (employee_id, att_date);
alter table public.permission_requests enable row level security;  -- no policy: RPCs only

-- A day's work hours from the work rule in force (slice I): start, to start + full day + lunch. Null before the first rule.
create or replace function private.work_hours(p_day date, out start_min int, out end_min int)
language sql stable security definer set search_path = '' as $$
  select r.start_min, r.start_min + r.full_min + r.lunch_min from public.work_rules r
   where r.effective_from <= p_day order by r.effective_from desc limit 1
$$;

-- An approved permission covers this India minute: check-in skips the zone check and ping_location never checks out.
-- Still outside when the window ends: the normal rule applies.
create or replace function private.on_permission(p_emp uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.permission_requests r
    where r.employee_id = p_emp and r.att_date = private.today() and r.status = 'approved'
      and extract(hour from now() at time zone private.tz()) * 60 + extract(minute from now() at time zone private.tz())
          between r.from_min and r.to_min)
$$;

create or replace function private.permission_json(r public.permission_requests, p_me public.profiles) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', r.id, 'employee_id', r.employee_id,
    'full_name', (select p.full_name from public.profiles p where p.id = r.employee_id),
    'att_date', r.att_date, 'from', private.hhmm(r.from_min), 'to', private.hhmm(r.to_min), 'minutes', r.to_min - r.from_min,
    'reason', r.reason, 'status', r.status,
    'decided_by_name', (select p.full_name from public.profiles p where p.id = r.decided_by),
    'decided_at', r.decided_at, 'created_at', r.created_at,
    'can_decide', r.status = 'pending' and p_me.role = 'hr' and r.employee_id <> p_me.id)
$$;

-- p = {att_date 'YYYY-MM-DD', from 'HH:MM', to 'HH:MM', reason}: the caller's own time off on one working day, inside that
-- day's work hours, at most private.perm_max_min() minutes (permission_too_long), on the leave request dates (today back
-- private.leave_back_days(), ahead private.leave_ahead_days()). One waiting or approved permission per day (overlap).
create or replace function public.request_permission(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me   public.profiles := private.me();
  v_day  date;
  v_from int;
  v_to   int;
  v_h    record;
  v_r    public.permission_requests;
begin
  perform private.check_rate('write', private.write_limit());
  if jsonb_typeof(p) is distinct from 'object' or coalesce(p ->> 'att_date', '') !~ '^\d{4}-\d{2}-\d{2}$'
     or coalesce(p ->> 'from', '') !~ '^([01]\d|2[0-3]):[0-5]\d$' or coalesce(p ->> 'to', '') !~ '^([01]\d|2[0-3]):[0-5]\d$'
     or not private.plain(p ->> 'reason') then
    raise exception 'invalid_input';
  end if;
  v_day := (p ->> 'att_date')::date;
  v_from := split_part(p ->> 'from', ':', 1)::int * 60 + split_part(p ->> 'from', ':', 2)::int;
  v_to := split_part(p ->> 'to', ':', 1)::int * 60 + split_part(p ->> 'to', ':', 2)::int;
  if v_to <= v_from then raise exception 'invalid_input'; end if;
  if v_to - v_from > private.perm_max_min() then raise exception 'permission_too_long'; end if;
  select * into v_h from private.work_hours(v_day);
  if v_h.start_min is null or v_from < v_h.start_min or v_to > v_h.end_min or private.is_off_day(v_day)
     or v_day < private.today() - private.leave_back_days() or v_day > private.today() + private.leave_ahead_days() then
    raise exception 'invalid_input';
  end if;
  perform 1 from public.profiles where id = v_me.id for update;  -- one request at a time per person
  if exists (select 1 from public.permission_requests r where r.employee_id = v_me.id and r.att_date = v_day
             and r.status in ('pending', 'approved'))
             or exists (select 1 from public.leave_requests l where l.employee_id = v_me.id and l.status = 'approved'  -- a day of approved leave (LH-01, LH-02)
                        and v_day between l.from_date and l.to_date) then
    raise exception 'overlap';
  end if;
  insert into public.permission_requests (employee_id, att_date, from_min, to_min, reason)
  values (v_me.id, v_day, v_from, v_to, btrim(p ->> 'reason')) returning * into v_r;
  return private.permission_json(v_r, v_me);
exception
  when integrity_constraint_violation or data_exception then raise exception 'invalid_input';
end $$;

-- HR sees all; everyone else, supervisors too, their own. p_status as get_leave_requests. Newest first.
create or replace function public.get_permissions(p_status text default 'pending')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me public.profiles := private.me();
begin
  perform private.check_rate('read', private.read_limit());
  if p_status is null or p_status not in ('pending', 'approved', 'rejected', 'cancelled', 'all') then raise exception 'invalid_input'; end if;
  return coalesce((
    select jsonb_agg(private.permission_json(r, v_me) order by r.id desc)
    from public.permission_requests r
    where r.id in (select q.id from public.permission_requests q
                   where (p_status = 'all' or q.status = p_status) and (v_me.role = 'hr' or q.employee_id = v_me.id)
                   order by q.id desc limit private.max_page())
  ), '[]');
end $$;

-- HR only, never their own. Approving writes PERM on the day when it is empty or P (marked_by HR, audited as a mark);
-- any other mark is day_marked and nothing changes. Approving needs an active person.
create or replace function public.decide_permission(p_id bigint, p_approve boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me  public.profiles := private.me();
  v_r   public.permission_requests;
  v_old text;
begin
  if v_me.role <> 'hr' then raise exception 'forbidden'; end if;
  perform private.check_rate('write', private.write_limit());
  select * into v_r from public.permission_requests where id = p_id for update;
  if not found or p_approve is null then raise exception 'invalid_input'; end if;
  if v_r.employee_id = v_me.id then raise exception 'forbidden'; end if;
  if v_r.status <> 'pending' then raise exception 'already_decided'; end if;
  if p_approve then
    if not exists (select 1 from public.profiles where id = v_r.employee_id and active) then raise exception 'invalid_input'; end if;
    if private.is_off_day(v_r.att_date) then raise exception 'off_day'; end if;  -- the day became a holiday after the request
    select case when private.is_auto_absent(a.status, a.note, a.marked_by) then null else a.status end into v_old  -- an automatic A counts as empty
      from public.attendance a where a.employee_id = v_r.employee_id and a.att_date = v_r.att_date for update;
    if v_old is not null and v_old not in ('P', 'PERM') then raise exception 'day_marked'; end if;
    insert into public.attendance (employee_id, att_date, status, marked_by) values (v_r.employee_id, v_r.att_date, 'PERM', v_me.id)
    on conflict (employee_id, att_date) do update set status = 'PERM', marked_by = excluded.marked_by, updated_at = now(),
      note = case when private.is_auto_absent(public.attendance.status, public.attendance.note, public.attendance.marked_by) then null else public.attendance.note end
     where public.attendance.status <> 'PERM';
  end if;
  update public.permission_requests set status = case when p_approve then 'approved' else 'rejected' end,
    decided_by = v_me.id, decided_at = now() where id = v_r.id returning * into v_r;
  return private.permission_json(v_r, v_me);
end $$;

-- The owner withdraws a waiting request. After approval HR changes the mark in the grid, as with leave.
create or replace function public.cancel_permission(p_id bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me public.profiles := private.me();
  v_r  public.permission_requests;
begin
  perform private.check_rate('write', private.write_limit());
  select * into v_r from public.permission_requests where id = p_id for update;
  if not found then raise exception 'invalid_input'; end if;
  if v_r.employee_id <> v_me.id then raise exception 'forbidden'; end if;
  if v_r.status <> 'pending' then raise exception 'already_decided'; end if;
  update public.permission_requests set status = 'cancelled', decided_by = v_me.id, decided_at = now() where id = v_r.id returning * into v_r;
  return private.permission_json(v_r, v_me);
end $$;

-- pg_cron, 00:10 India: yesterday becomes A for every active person who had joined (doj on or before it, or no doj) and had
-- not left (no date_of_leaving before it), with no mark and no check-in that day. A Sunday or company holiday becomes HOL
-- instead, check-in or not (the owner, 2026-12-16). Nothing before private.p_live_from(); never over a mark. Nobody is
-- signed in, so the audit rows have changed_by null and the note says it was automatic. Returns how many it marked.
create or replace function private.auto_absent_note() returns text language sql immutable set search_path = '' as $$ select 'Marked automatically: no mark and no check-in' $$;
-- The nightly job's own A, not a person's: an approved leave, OD or permission, or a fix that adds the check-in, writes over it
-- (the owner, 2026-12-16). Any mark a person set, an HR-set A included, stays.
create or replace function private.is_auto_absent(p_status text, p_note text, p_marked_by uuid) returns boolean language sql immutable set search_path = '' as
$$ select coalesce(p_status = 'A' and p_marked_by is null and p_note = private.auto_absent_note(), false) $$;
create or replace function private.auto_hol_note() returns text language sql immutable set search_path = '' as $$ select 'Marked automatically: Sunday or company holiday' $$;

-- On the books that day: active, joined (no doj after it) and not left (no date_of_leaving before it).
create or replace function private.on_books(p public.profiles, d date) returns boolean language sql immutable set search_path = '' as
$$ select p.active and (p.doj is null or p.doj <= d) and (p.date_of_leaving is null or p.date_of_leaving >= d) $$;

create or replace function private.auto_absent() returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_day date := private.today() - 1;
  v_off boolean := private.is_off_day(v_day);
  v_n   int;
begin
  if v_day < private.p_live_from() then return 0; end if;
  insert into public.attendance (employee_id, att_date, status, note)
  select p.id, v_day, case when v_off then 'HOL' else 'A' end, case when v_off then private.auto_hol_note() else private.auto_absent_note() end
    from public.profiles p
   where private.on_books(p, v_day)
     and (v_off or not exists (select 1 from public.checkins c where c.employee_id = p.id and c.att_date = v_day))
  on conflict (employee_id, att_date) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('auto-absent', '40 18 * * *', 'select private.auto_absent()');  -- 18:40 UTC = 00:10 India
  end if;
end $$;

-- The policies page: the leave policy and the staff privacy notice, plain text that HR edits. Every signed-in person reads it.
create table if not exists public.policies (
  key        text primary key check (key in ('leave', 'privacy')),
  body       text not null default '' check (char_length(body) <= 20000),
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now()
);
alter table public.policies enable row level security;  -- no policy: RPCs only
insert into public.policies (key) values ('leave'), ('privacy') on conflict (key) do nothing;

create or replace function private.policy_json(x public.policies) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('key', x.key, 'body', x.body, 'updated_at', x.updated_at,
    'updated_by_name', (select p.full_name from public.profiles p where p.id = x.updated_by))
$$;

create or replace function public.get_policies()
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform private.me();
  perform private.check_rate('read', private.read_limit());
  return coalesce((select jsonb_agg(private.policy_json(x) order by x.key) from public.policies x), '[]');
end $$;

-- HR only. p_key 'leave' or 'privacy'; p_body plain text with line breaks (\n; no \r, tab or other invisible characters),
-- at most 20000 characters. Audited as policy_edit with the old and the new text.
create or replace function public.save_policy(p_key text, p_body text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me  public.profiles := private.require_hr();
  v_old public.policies;
  v_new public.policies;
begin
  perform private.check_rate('write', private.write_limit());
  if p_body is null or not private.plain(replace(p_body, E'\n', '')) then raise exception 'invalid_input'; end if;
  select * into v_old from public.policies where key = p_key for update;
  if not found then raise exception 'invalid_input'; end if;
  update public.policies set body = p_body, updated_by = v_me.id, updated_at = now() where key = p_key returning * into v_new;
  insert into public.attendance_audit (changed_by, action, old_value, new_value)
  values (v_me.id, 'policy_edit', p_key || ': ' || v_old.body, p_key || ': ' || p_body);
  return private.policy_json(v_new);
exception
  when integrity_constraint_violation then raise exception 'invalid_input';
end $$;

-- ===== Slice Q (Friday): attendance history =====
-- The history screen's one read (docs/orders/2026-12-17.md, "Attendance history"). The screen works out hours worked, late
-- minutes, the monthly summaries and 12-hour times from these rows, the work rules and get_leave_balance.
-- p_person: one person (someone the caller may not see → forbidden), at most private.max_days() days. Left out: everyone the
-- caller may see (the visibility rule), at most 31 days. Otherwise range_too_large. Returns {people, days}: people = the
-- profiles in scope (the header, and the "-" days from doj); days = only the days with a mark, a check-in or an approved
-- permission, oldest first. marked_by_name is HR's only; the check-in position (in_lat, in_lng, in_accuracy_m) HR's and the person's supervisor's (O7). auto = the automatic Absent's mark.
create or replace function public.get_history(p_from date, p_to date, p_person uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me public.profiles := private.me();
begin
  perform private.check_rate('read', private.read_limit());
  if p_from is null or p_to is null then raise exception 'invalid_input'; end if;
  if p_to < p_from or p_to - p_from >= (case when p_person is null then 31 else private.max_days() end) then
    raise exception 'range_too_large';
  end if;
  if p_person is not null and not private.can_see(p_person) then raise exception 'forbidden'; end if;
  return (
    with v as (select p.* from public.profiles p where (p_person is null or p.id = p_person) and private.can_see(p.id)),
    k as (select a.employee_id, a.att_date from public.attendance a join v on v.id = a.employee_id where a.att_date between p_from and p_to
          union select c.employee_id, c.att_date from public.checkins c join v on v.id = c.employee_id where c.att_date between p_from and p_to
          union select r.employee_id, r.att_date from public.permission_requests r join v on v.id = r.employee_id
                 where r.status = 'approved' and r.att_date between p_from and p_to)
    select jsonb_build_object(
      'people', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'full_name', v.full_name, 'emp_code', v.emp_code,
          'department', v.department, 'worker_type', v.worker_type, 'role', v.role,
          'supervisor_name', (select s.full_name from public.profiles s where s.id = v.supervisor_id),
          'doj', v.doj, 'date_of_leaving', v.date_of_leaving, 'phone', v.phone, 'wfh_eligible', v.wfh_eligible, 'active', v.active)
          order by v.full_name, v.id) from v), '[]'),
      'days', coalesce((select jsonb_agg(jsonb_build_object('employee_id', k.employee_id, 'att_date', k.att_date,
          'status', a.status, 'note', a.note, 'auto', coalesce(a.marked_by is null and a.note in (private.auto_absent_note(), private.auto_hol_note()), false),
          'marked_by_name', case when v_me.role = 'hr' then (select m.full_name from public.profiles m where m.id = a.marked_by) end,
          'check_in', c.check_in, 'lunch_start', c.lunch_start, 'lunch_end', c.lunch_end, 'check_out', c.check_out,
          'auto_out', coalesce(c.auto_out, false), 'perm_from', private.hhmm(r.from_min), 'perm_to', private.hhmm(r.to_min))
          || private.position_json(c, v_me) order by k.att_date, k.employee_id)
        from k
        left join public.attendance a on a.employee_id = k.employee_id and a.att_date = k.att_date
        left join public.checkins c on c.employee_id = k.employee_id and c.att_date = k.att_date
        left join public.permission_requests r on r.employee_id = k.employee_id and r.att_date = k.att_date and r.status = 'approved'), '[]')));
end $$;

-- ===== Slice HW (Friday): holiday work requests (docs/orders/2026-12-17.md, the owner, 2026-12-16) =====
-- A check-in on a Sunday (labourers) or a company holiday (everyone) waits here for HR; only HR's approval makes the day P.
-- check_in and upsert_holiday create the rows; save_day closes a waiting one when HR marks the day by hand.
create table if not exists public.holiday_work_requests (
  id          bigint generated always as identity primary key,
  employee_id uuid not null references public.profiles(id),
  att_date    date not null,
  status      text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'closed')),
  reason      text check (reason = btrim(reason) and char_length(reason) between 1 and 300),
  decided_by  uuid references public.profiles(id),
  decided_at  timestamptz,
  created_at  timestamptz not null default now(),
  unique (employee_id, att_date),
  check ((status = 'pending') = (decided_at is null)),
  check ((status = 'rejected') = (reason is not null))
);
alter table public.holiday_work_requests enable row level security;

-- Staff can't work a Sunday (the owner, 2026-12-16): check_in, and a time fix that adds a check-in, refuse with sunday_closed.
create or replace function private.sunday_closed(p_worker_type text, p_day date) returns boolean language sql immutable set search_path = '' as
$$ select extract(isodow from p_day) = 7 and p_worker_type = 'staff' $$;

-- A check-in on a Sunday or company holiday, by check_in or an approved time fix: staff on a Sunday get sunday_closed;
-- otherwise the work waits for HR as one holiday-work request per person and day, and no P is written. True on an off day.
create or replace function private.off_day_work(p_emp uuid, p_day date) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if private.sunday_closed((select worker_type from public.profiles where id = p_emp), p_day) then raise exception 'sunday_closed'; end if;
  if not private.is_off_day(p_day) then return false; end if;
  insert into public.holiday_work_requests (employee_id, att_date) values (p_emp, p_day) on conflict do nothing;
  return true;
end $$;

-- The times are read live from the day's check-ins; earns says whether a P on that day earns comp-off.
create or replace function private.holiday_work_json(r public.holiday_work_requests, p_me public.profiles) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', r.id, 'employee_id', r.employee_id, 'full_name', p.full_name, 'att_date', r.att_date,
    'status', r.status, 'reason', r.reason,
    'decided_by_name', (select d.full_name from public.profiles d where d.id = r.decided_by),
    'decided_at', r.decided_at, 'created_at', r.created_at,
    'check_in', c.check_in, 'lunch_start', c.lunch_start, 'lunch_end', c.lunch_end, 'check_out', c.check_out,
    'earns', private.earns_day(r.att_date, p.worker_type),
    'can_decide', r.status = 'pending' and p_me.role = 'hr' and r.employee_id <> p_me.id) || private.position_json(c, p_me)
  from public.profiles p left join public.checkins c on c.employee_id = r.employee_id and c.att_date = r.att_date
  where p.id = r.employee_id
$$;

-- HR sees all; everyone else, supervisors too, only their own (supervisors never see their team's). Newest first.
create or replace function public.get_holiday_work_requests(p_status text default 'pending')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me public.profiles := private.me();
begin
  perform private.check_rate('read', private.read_limit());
  if p_status is null or p_status not in ('pending', 'approved', 'rejected', 'closed', 'all') then raise exception 'invalid_input'; end if;
  return coalesce((
    select jsonb_agg(private.holiday_work_json(r, v_me) order by r.id desc)
    from public.holiday_work_requests r
    where r.id in (select q.id from public.holiday_work_requests q
                   where (p_status = 'all' or q.status = p_status) and (v_me.role = 'hr' or q.employee_id = v_me.id)
                   order by q.id desc limit private.max_page())
  ), '[]');
end $$;

-- HR only, never their own. Approve writes P (marked_by HR, audited by the attendance trigger) on an empty day or over the
-- nightly job's own mark; a mark a person set is day_marked. The person must be active. Reject needs a plain reason
-- (1..300) and leaves the day as it is.
create or replace function public.decide_holiday_work(p_id bigint, p_approve boolean, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me public.profiles := private.me();
  v_r  public.holiday_work_requests;
begin
  if v_me.role <> 'hr' then raise exception 'forbidden'; end if;
  perform private.check_rate('write', private.write_limit());
  select * into v_r from public.holiday_work_requests where id = p_id for update;
  if not found or p_approve is null then raise exception 'invalid_input'; end if;
  if v_r.employee_id = v_me.id then raise exception 'forbidden'; end if;
  if v_r.status <> 'pending' then raise exception 'already_decided'; end if;
  if p_approve then
    if not (select active from public.profiles where id = v_r.employee_id) then raise exception 'invalid_input'; end if;
    insert into public.attendance as a (employee_id, att_date, status, marked_by) values (v_r.employee_id, v_r.att_date, 'P', v_me.id)
    on conflict (employee_id, att_date) do update set status = 'P', note = null, marked_by = excluded.marked_by, updated_at = now()
      where a.marked_by is null and a.note in (private.auto_absent_note(), private.auto_hol_note());
    if not found then raise exception 'day_marked'; end if;
  elsif coalesce(btrim(p_reason), '') = '' or not private.plain(p_reason) then
    raise exception 'invalid_input';
  end if;
  update public.holiday_work_requests set status = case when p_approve then 'approved' else 'rejected' end,
    reason = case when p_approve then null else btrim(p_reason) end, decided_by = v_me.id, decided_at = now()
   where id = v_r.id returning * into v_r;
  return private.holiday_work_json(v_r, v_me);
exception
  when integrity_constraint_violation or data_exception then raise exception 'invalid_input';
end $$;

-- ===== Slice L: owners and departments (docs/specs/L-owner-and-departments.md, update #2) =====
-- An owner is an HR with a protected flag, so the role = 'hr' checks stay as they are.
alter table public.profiles add column if not exists is_owner boolean not null default false;
-- Spec S4: HR ticked "may check in on the website" (someone without an Android phone); everyone else checks in in the app.
alter table public.profiles add column if not exists web_checkin boolean not null default false;

create table if not exists public.departments (
  id     bigint generated always as identity primary key,
  name   text not null unique check (char_length(name) between 1 and 100 and name = btrim(name)),
  active boolean not null default true
);
create unique index if not exists departments_name_ci on public.departments (lower(name));
alter table public.departments enable row level security;  -- no policy and no grant: read through get_departments
insert into public.departments (name) select n from (values ('IT'), ('Logistics'), ('Others')) v(n)
 where not exists (select 1 from public.departments);  -- the first time only, so a re-run never brings back a renamed one

do $$
declare v_def text; v_list text;
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.profiles'::regclass and conname = 'profiles_owner_is_hr') then
    alter table public.profiles add constraint profiles_owner_is_hr check (not is_owner or role = 'hr');
  end if;
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.attendance_audit'::regclass and conname = 'attendance_audit_action_check';
  if v_def is null or v_def not like '%''department_change''%' then
    select string_agg(quote_literal(a), ', ' order by a) into v_list from (
      select m[1] as a from regexp_matches(coalesce(v_def, ''), '''([a-z_]+)''', 'g') m
      union select 'owner_change' union select 'department_change') s;
    alter table public.attendance_audit drop constraint if exists attendance_audit_action_check;
    execute 'alter table public.attendance_audit add constraint attendance_audit_action_check check (action in (' || v_list || '))';
  end if;
end $$;

-- Moves profiles.department text into the list; a re-run finds nothing to do. It runs at deploy (just below), and the
-- deploy guard (CI-08) does not read function bodies, so note what it writes: only a department's letter case and outer
-- spaces (to the list's spelling) and blank to null, each with a profile_change audit row (changed_by null = deploy).
create or replace function private.migrate_departments() returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.departments (name)
  select min(btrim(department) collate "C") from public.profiles where btrim(department) <> ''
   group by lower(btrim(department))
  on conflict do nothing;
  with x as (select p.id, p.department as was, d.name as fixed
               from public.profiles p left join public.departments d on lower(d.name) = lower(btrim(p.department))
              where p.department is distinct from d.name),
       a as (insert into public.attendance_audit (action, employee_id, old_value, new_value)
             select 'profile_change', x.id, jsonb_build_object('department', x.was)::text, jsonb_build_object('department', x.fixed)::text
               from x)
  update public.profiles p set department = x.fixed from x where p.id = x.id;
end $$;
select private.migrate_departments();

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.profiles'::regclass and conname = 'profiles_department_fk') then
    alter table public.profiles add constraint profiles_department_fk
      foreign key (department) references public.departments (name) on update cascade;  -- a rename carries through
  end if;
end $$;

-- Raises last_owner unless an active owner other than p_profile remains. Locks every active owner row first, like guard_last_hr.
create or replace function private.guard_last_owner(p_profile uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.lock_hr();  -- owners are active HR: the same rows, in the same order, as guard_last_hr
  if not exists (select 1 from public.profiles where is_owner and active and id <> p_profile) then
    raise exception 'last_owner';
  end if;
end $$;

-- The first owner, typed once in the SQL Editor:  select private.make_first_owner('OWNER_GMAIL_HERE');
-- Only while no active owner exists (also the recovery path). Not callable through the API: private is not exposed,
-- execute is revoked below, and a signed-in session is refused. Audited with changed_by null (the SQL Editor).
create or replace function private.make_first_owner(p_email text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_email text := lower(btrim(p_email));
  v_old   public.profiles;
begin
  if auth.uid() is not null then raise exception 'make_first_owner: run this in the SQL Editor'; end if;
  if coalesce(v_email, '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'make_first_owner: put the owner''s Google address in place of the placeholder first';
  end if;
  if exists (select 1 from public.profiles where is_owner and active) then
    raise exception 'make_first_owner: an active owner exists; an owner adds more owners in the app';
  end if;
  select * into v_old from public.profiles where email = v_email and active for update;
  if not found then
    raise exception 'make_first_owner: no active person has this email; add them on People (or run first_hr.sql) first';
  end if;
  update public.profiles set role = 'hr', is_owner = true, supervisor_id = null where id = v_old.id;
  if v_old.role <> 'hr' then
    insert into public.attendance_audit (action, employee_id, old_value, new_value) values ('role_change', v_old.id, v_old.role, 'hr');
  end if;
  if v_old.supervisor_id is not null then
    insert into public.attendance_audit (action, employee_id, old_value, new_value)
    values ('team_change', v_old.id, v_old.supervisor_id::text, null);
  end if;
  insert into public.attendance_audit (action, employee_id, old_value, new_value) values ('owner_change', v_old.id, 'false', 'true');
  return v_old.full_name;
end $$;

-- An owner makes an active HR an owner, or clears the flag (their own too) while another active owner remains.
create or replace function public.set_owner(p_profile uuid, p_owner boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me public.profiles; v_old public.profiles;
begin
  v_me := private.require_hr();
  if not v_me.is_owner then raise exception 'owner_only'; end if;
  perform private.check_rate('write', private.write_limit());
  perform private.lock_hr();
  select * into v_old from public.profiles where id = p_profile for update;
  if not found or p_owner is null or (p_owner and not (v_old.role = 'hr' and v_old.active)) then raise exception 'invalid_input'; end if;
  if v_old.is_owner = p_owner then return; end if;
  if p_owner and v_old.user_id is null then raise exception 'not_linked'; end if;
  if not p_owner and v_old.active then perform private.guard_last_owner(p_profile); end if;
  update public.profiles set is_owner = p_owner where id = p_profile;
  insert into public.attendance_audit (changed_by, action, employee_id, old_value, new_value)
  values (v_me.id, 'owner_change', p_profile, v_old.is_owner::text, p_owner::text);
end $$;

-- Every signed-in user: the whole list, turned-off ones too (pickers offer the active ones).
create or replace function public.get_departments()
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform private.me();
  perform private.check_rate('read', private.read_limit());
  return coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'active', d.active) order by lower(d.name), d.id)
                     from public.departments d), '[]');
end $$;

-- p = {name} adds; {id, name} renames (profiles follow through the foreign key); {id, active} turns it on or off; or both.
-- HR only. A name is plain text, 1 to 100 after trimming, not starting with = + @ - (it reaches Excel), unique in any case.
create or replace function public.save_department(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me   public.profiles := private.require_hr();
  v_name text := btrim(p ->> 'name');
  v_old  public.departments;
  v_new  public.departments;
begin
  perform private.check_rate('write', private.write_limit());
  if jsonb_typeof(p) is distinct from 'object'
     or (p ? 'name' and not coalesce(private.plain(p ->> 'name') and char_length(v_name) between 1 and 100 and v_name !~ '^[=+@-]', false))
     or (p ? 'active' and jsonb_typeof(p -> 'active') <> 'boolean')
     or (p ->> 'id' is null and v_name is null)
     or (p ->> 'id' is not null and not (p ? 'name' or p ? 'active')) then
    raise exception 'invalid_input';
  end if;
  if p ->> 'id' is null then
    insert into public.departments (name) values (v_name) returning * into v_new;
  else
    select * into v_old from public.departments where id = (p ->> 'id')::bigint for update;
    if not found then raise exception 'invalid_input'; end if;
    update public.departments set name = coalesce(v_name, name), active = coalesce((p ->> 'active')::boolean, active)
     where id = v_old.id returning * into v_new;
  end if;
  if v_new is distinct from v_old then
    insert into public.attendance_audit (changed_by, action, old_value, new_value)
    values (v_me.id, 'department_change',
            case when v_old.id is not null then jsonb_build_object('name', v_old.name, 'active', v_old.active)::text end,
            jsonb_build_object('name', v_new.name, 'active', v_new.active)::text);
  end if;
  return jsonb_build_object('id', v_new.id, 'name', v_new.name, 'active', v_new.active);
exception
  when unique_violation then raise exception 'duplicate';
  when integrity_constraint_violation or data_exception then raise exception 'invalid_input';
end $$;

-- ===== Slice M (docs/specs/M-checkin-v2.md): one switch, ON again after OFF, automatic evening overtime =====
create or replace function private.india_min(p_at timestamptz) returns int language sql stable set search_path = '' as $$
  select (extract(hour from p_at at time zone private.tz()) * 60 + extract(minute from p_at at time zone private.tz()))::int
$$;

-- Every OFF: check_out, a zone exit (ping_location), the 6:30 PM check-out and the night close. For a labourer on a working day
-- an interval switched ON at or after private.auto_out_min() (server time, R18), up to the earlier of its OFF and the last sighting (H1),
-- goes to the day's automatic overtime entry (R6): made waiting when
-- the day has no entry at all (a rejected or cancelled day stays closed), then added to while it is waiting, automatic and HR has
-- not set its minutes.
create or replace function private.switch_off(p_row public.checkins, p_at timestamptz, p_auto boolean) returns public.checkins
language plpgsql security definer set search_path = '' as $$
declare
  v_row  public.checkins;
  v_from timestamptz := coalesce(p_row.on_at, p_row.check_in);
  v_end  timestamptz := case when p_row.last_inside_at is not null then least(p_at, p_row.last_inside_at) end;  -- least() skips nulls
  v_min  int := coalesce(floor(extract(epoch from v_end - v_from) / 60), 0);  -- floored per ON interval: toggling can only lose time, never gain it
  v_r    public.overtime_requests;
begin
  update public.checkins set check_out = p_at, auto_out = p_auto,
    lunch_end = case when lunch_start is not null and lunch_end is null then greatest(p_at, lunch_start) else lunch_end end  -- a lunch begun before spec M
  where id = p_row.id returning * into v_row;
  if v_min <= 0 or v_from < (p_row.att_date + make_interval(mins => private.auto_out_min())) at time zone private.tz()
     or private.is_off_day(p_row.att_date)
     or (select worker_type from public.profiles where id = p_row.employee_id) is distinct from 'labour' then
    return v_row;
  end if;
  perform 1 from public.profiles where id = p_row.employee_id for update;  -- as request_overtime: one entry per day
  select * into v_r from public.overtime_requests where employee_id = p_row.employee_id and att_date = p_row.att_date
     and status in ('pending', 'approved') for update;  -- waits for an approval or HR's hours in flight, then reads them
  if v_r.id is null and not exists (select 1 from public.overtime_requests where employee_id = p_row.employee_id and att_date = p_row.att_date) then
    insert into public.overtime_requests (employee_id, att_date, from_min, to_min, note, minutes)
    values (p_row.employee_id, p_row.att_date, private.india_min(v_from),
            greatest(private.india_min(v_end), private.india_min(v_from) + 1), private.auto_ot_note(), v_min);
  elsif v_r.status = 'pending' and v_r.note = private.auto_ot_note() and v_r.minutes_by is null then
    update public.overtime_requests set to_min = greatest(to_min, private.india_min(v_end)), minutes = minutes + v_min where id = v_r.id;
  end if;
  return v_row;
end $$;

-- R8: at 00:05 India, rows of earlier days still ON (yesterday's, and any a missed night left open) close, marked automatic
-- so HR reviews. A row ON by its day's 6:30 PM is one the 6:30 PM job missed: it closes as that job would have (audit b, spec R2).
-- An evening row (ON after 6:30 PM) closes at the last time inside a zone, else at its ON time (0 h, never more).
-- No entry crosses midnight. Returns how many rows it closed.
create or replace function private.night_close() returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.checkins;
  v_six timestamptz;
  v_n   int := 0;
begin
  for v_row in select * from public.checkins c where c.att_date < private.today() and c.check_out is null for update loop
    v_six := (v_row.att_date + make_interval(mins => private.auto_out_min())) at time zone private.tz();  -- as auto_checkout
    perform private.switch_off(v_row, case when coalesce(v_row.on_at, v_row.check_in) <= v_six then private.close_at(v_row, v_six)
                                           else greatest(coalesce(v_row.on_at, v_row.check_in), v_row.last_inside_at) end, true);
    v_n := v_n + 1;
  end loop;
  -- Spec N8: a saved check-in position is erased once its day is more than private.position_days() old (India date); the times stay.
  update public.checkins set in_lat = null, in_lng = null, in_accuracy_m = null
   where att_date < private.today() - private.position_days() and in_lat is not null;
  -- Spec O16: zone-delete codes from before the India day and over an hour old (all expired; the caps count the last hour
  -- and the India day, so a late or manual run keeps them), emails nobody took in time, and earlier days' email counts.
  delete from private.zone_codes
   where created_at < least(now() - interval '1 hour', private.today()::timestamp at time zone private.tz());
  delete from private.mail_outbox where expires_at <= now();
  delete from private.mail_days where day < private.today();
  return v_n;
end $$;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('night-close', '35 18 * * *', 'select private.night_close()');  -- 18:35 UTC = 00:05 India, before auto-absent
  end if;
end $$;

-- ===========================================================================
-- Daily backup to Google Drive (scripts/backup/drive-backup.gs, docs/CONTRACT.md section 13)
-- ===========================================================================
-- The owner's Apps Script calls backup_page as anon with a secret key, page by page, writes the day's folder to Drive,
-- then calls backup_done. The database keeps only the key's sha256 (one row) and each success (for get_job_health).
create table if not exists private.backup_keys (
  id         boolean primary key default true check (id),  -- one row
  hash       bytea not null,
  created_at timestamptz not null default now()
);
create table if not exists private.backup_runs (
  id         bigint generated always as identity primary key,
  done_at    timestamptz not null default now(),
  total_rows bigint not null check (total_rows >= 0)
);
alter table private.backup_keys enable row level security;
alter table private.backup_runs enable row level security;

-- The tables the backup saves, in order, and the key it pages by: scripts/backup/lib.mjs TABLES (tests/db/drive_backup.test.js
-- keeps them equal, and every public table in one or named as left out). Children first (T-141): the script reads the
-- tables one after another in this order, so a row added during the backup never points at a parent it missed.
create or replace function private.backup_tables() returns table (ord int, name text, key text)
language sql immutable set search_path = '' as $$
  select * from (values (1, 'attendance_audit', 'id'), (2, 'attendance', 'id'), (3, 'checkins', 'id'), (4, 'correction_requests', 'id'),
    (5, 'holidays', 'id'), (6, 'work_rules', 'effective_from'), (7, 'leave_requests', 'id'), (8, 'overtime_requests', 'id'),
    (9, 'od_requests', 'id'), (10, 'leave_adjustments', 'id'), (11, 'permission_requests', 'id'), (12, 'policies', 'key'),
    (13, 'holiday_work_requests', 'id'), (14, 'zone_people', 'id'), (15, 'zones', 'id'), (16, 'status_codes', 'code'),
    (17, 'profiles', 'id'), (18, 'departments', 'id')) t(ord, name, key)
$$;

-- The backup key, made once in the SQL Editor:  select private.new_backup_key();  It is shown only now: put it in the Apps
-- Script's Script Properties (BACKUP_KEY) and the password manager. Run again to replace it; the old key stops working.
-- 32 bytes: sha256 of two gen_random_uuid() (the server's strong random, 244 random bits); pgcrypto is not needed.
create or replace function private.new_backup_key() returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_key text := encode(sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), 'hex');
begin
  if auth.uid() is not null then raise exception 'new_backup_key: run this in the SQL Editor'; end if;
  insert into private.backup_keys (id, hash, created_at) values (true, sha256(convert_to(v_key, 'UTF8')), now())
  on conflict (id) do update set hash = excluded.hash, created_at = excluded.created_at;
  return v_key;
end $$;

-- forbidden unless p_key is the current key, writing nothing: a wrong key leaves no row anywhere, so nobody can fill a
-- table or use up the backup's limit. Then p_max right-key calls an hour in bucket p_bucket (anon has no uid: the nil
-- uuid's rows in rate_log): 'backup', 1000, for backup_page and backup_done together (a whole backup is one call per
-- 5000 rows of each table, plus two); 'mail', private.mail_takes(), for mail_take (spec O14).
drop function if exists private.check_backup_key(text);  -- before spec O it had one bucket
create or replace function private.check_backup_key(p_key text, p_bucket text default 'backup', p_max int default 1000) returns void
language plpgsql security definer set search_path = '' as $$
declare
  c_nil constant uuid := '00000000-0000-0000-0000-000000000000';
begin
  if p_key is null or char_length(p_key) > 200
     or not exists (select 1 from private.backup_keys k where k.hash = sha256(convert_to(p_key, 'UTF8'))) then
    raise exception 'forbidden';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(c_nil::text, 0));
  delete from private.rate_log where user_id = c_nil and rpc = p_bucket and called_at < now() - interval '1 hour';
  if (select count(*) from private.rate_log where user_id = c_nil and rpc = p_bucket) >= p_max then raise exception 'rate_limited'; end if;
  insert into private.rate_log (user_id, rpc) values (c_nil, p_bucket);
end $$;

-- p_table null: the head, {format: 'ippe-backup-1', taken_at, tables: [{table, key, rows}]}, in private.backup_tables() order.
-- Else one page of that table in key order: {rows: [rows as stored], next: the page's last key as text, or null on the last
-- page}; pass next as p_after for the following page. p_limit 1 to 5000. Each call is its own snapshot: the script compares
-- the rows it read with the head's count. anon only (the grants below), with the key.
create or replace function public.backup_page(p_key text, p_table text default null, p_after text default null, p_limit int default 2000)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_t     record;
  v_type  text;
  v_limit int := least(greatest(coalesce(p_limit, 2000), 1), 5000);
  v_rows  jsonb;
  v_n     bigint;
  v_head  jsonb := '[]';
begin
  perform private.check_backup_key(p_key);
  if p_table is null then
    for v_t in select * from private.backup_tables() b order by b.ord loop
      execute format('select count(*) from public.%I', v_t.name) into v_n;
      v_head := v_head || jsonb_build_object('table', v_t.name, 'key', v_t.key, 'rows', v_n);
    end loop;
    return jsonb_build_object('format', 'ippe-backup-1', 'taken_at', now(), 'tables', v_head);
  end if;
  select * into v_t from private.backup_tables() b where b.name = p_table;
  if v_t.name is null then raise exception 'invalid_input'; end if;
  select format_type(a.atttypid, a.atttypmod) into v_type from pg_catalog.pg_attribute a
   where a.attrelid = format('public.%I', v_t.name)::regclass and a.attname = v_t.key;
  execute format('select coalesce(jsonb_agg(to_jsonb(x) order by x.%1$I), ''[]''), count(*)
                    from (select * from public.%2$I t where $1 is null or t.%1$I > $1::%3$s order by t.%1$I limit $2) x',
                 v_t.key, v_t.name, v_type)
    into v_rows, v_n using p_after, v_limit;
  return jsonb_build_object('rows', v_rows, 'next', case when v_n = v_limit then v_rows -> -1 ->> v_t.key end);
exception
  when data_exception then raise exception 'invalid_input';  -- a p_after that is no key of that table
end $$;

-- The script's last call, once the day's folder is whole in Drive: records the success get_job_health shows. {done_at}.
create or replace function public.backup_done(p_key text, p_rows bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_at timestamptz;
begin
  perform private.check_backup_key(p_key);
  if p_rows is null or p_rows < 0 then raise exception 'invalid_input'; end if;
  insert into private.backup_runs (total_rows) values (p_rows) returning done_at into v_at;
  return jsonb_build_object('done_at', v_at);
end $$;

-- Spec O14: the Apps Script's every-minute call (anon, with the backup key; its own budget of private.mail_takes() an hour).
-- [{to, subject, body}] of the queued code emails not yet expired, oldest first; the same statement deletes every queued
-- email, so a code's plain text stays about a minute. Nothing else is returned.
create or replace function public.mail_take(p_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_mail jsonb;
begin
  perform private.check_backup_key(p_key, 'mail', private.mail_takes());
  -- where true: live PostgREST sessions load pg-safeupdate, which refuses a DELETE without WHERE (in a CTE too).
  with gone as (delete from private.mail_outbox where true returning *)
  select coalesce(jsonb_agg(jsonb_build_object('to', g.to_addr, 'subject', g.subject, 'body', g.body) order by g.id)
                    filter (where g.expires_at > now()), '[]')
    into v_mail from gone g;
  return v_mail;
end $$;

-- Job health for HR (devops: nobody learned when a pg_cron job failed). One item per job in cron.job, then the Drive backup:
-- {job, last_run, last_ok, fails_7d, late}. A cron job: last_run is the start of its latest run, null if it never ran;
-- last_ok that run's status = 'succeeded'; fails_7d its failed runs in 7 days. 'drive-backup': last_run is the last success
-- (backup_done), last_ok true, fails_7d 0 (a failed run records nothing). late: it ran, but over 26 h ago; never run (null)
-- is no alarm. No command text, no return messages. Without pg_cron the list has the Drive backup only.
create or replace function public.get_job_health()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_cron  jsonb := '[]';
  v_drive timestamptz := (select max(b.done_at) from private.backup_runs b);
begin
  perform private.require_hr();
  perform private.check_rate('read', private.read_limit());
  if to_regclass('cron.job_run_details') is not null then
    v_cron := coalesce((
      select jsonb_agg(jsonb_build_object('job', j.jobname, 'last_run', r.start_time, 'last_ok', r.status = 'succeeded',
               'fails_7d', (select count(*) from cron.job_run_details f
                             where f.jobid = j.jobid and f.status = 'failed' and f.start_time > now() - interval '7 days'),
               'late', coalesce(r.start_time < now() - interval '26 hours', false)) order by j.jobname)
      from cron.job j
      left join lateral (select d.start_time, d.status from cron.job_run_details d
                          where d.jobid = j.jobid order by d.runid desc limit 1) r on true  -- runid rises with each run
    ), '[]');
  end if;
  return v_cron || jsonb_build_array(jsonb_build_object('job', 'drive-backup', 'last_run', v_drive,
    'last_ok', case when v_drive is not null then true end, 'fails_7d', 0, 'late', coalesce(v_drive < now() - interval '26 hours', false)));
end $$;

-- HR sets an entry's hours, waiting or approved (R6), with a plain-text reason (M3): 0 to 480, so work past midnight can be
-- recorded. The labourer and the supervisor then see HR's minutes and the switch stops adding to them. Audited as
-- overtime_change, {id, minutes} to {id, minutes, reason}; no change, no audit.
drop function if exists public.set_overtime_minutes(bigint, int);  -- before M3 it took no reason
create or replace function public.set_overtime_minutes(p_id bigint, p_minutes int, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me  public.profiles := private.require_hr();
  v_r   public.overtime_requests;
  v_old int;
begin
  perform private.check_rate('write', private.write_limit());
  select * into v_r from public.overtime_requests where id = p_id for update;
  if not found or p_minutes is null or p_minutes not between 0 and 480 or coalesce(btrim(p_reason), '') = ''
     or char_length(btrim(p_reason)) > 300 or not private.plain(p_reason) then
    raise exception 'invalid_input';
  end if;
  if v_r.employee_id = v_me.id then raise exception 'forbidden'; end if;  -- R18: not HR's own entry
  if v_r.status not in ('pending', 'approved') then raise exception 'already_decided'; end if;
  v_old := coalesce(v_r.minutes, v_r.to_min - v_r.from_min);
  update public.overtime_requests set minutes = p_minutes, minutes_by = v_me.id where id = v_r.id returning * into v_r;
  if v_old <> p_minutes then
    insert into public.attendance_audit (changed_by, action, employee_id, att_date, old_value, new_value)
    values (v_me.id, 'overtime_change', v_r.employee_id, v_r.att_date, jsonb_build_object('id', v_r.id, 'minutes', v_old)::text,
            jsonb_build_object('id', v_r.id, 'minutes', p_minutes, 'reason', btrim(p_reason))::text);
  end if;
  return private.overtime_json(v_r, v_me);
end $$;

do $$
declare v_def text; v_list text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.attendance_audit'::regclass and conname = 'attendance_audit_action_check';
  if v_def is null or v_def not like '%''overtime_change''%' then
    select string_agg(quote_literal(a), ', ' order by a) into v_list from (
      select m[1] as a from regexp_matches(coalesce(v_def, ''), '''([a-z_]+)''', 'g') m union select 'overtime_change') s;
    alter table public.attendance_audit drop constraint if exists attendance_audit_action_check;
    execute 'alter table public.attendance_audit add constraint attendance_audit_action_check check (action in (' || v_list || '))';
  end if;
end $$;

-- R9: the work day is 9:00 to 6:30 PM with no lunch, from spec M's go-live (HR may set another rule later).
insert into public.work_rules (effective_from, start_min, grace_min, full_min, lunch_min)
values (private.m_live_from(), 540, 15, 570, 0) on conflict (effective_from) do nothing;

-- Grants: replace Supabase's defaults (ALL to anon and authenticated)
-- ===========================================================================
revoke all on all tables    in schema public, private from anon, authenticated;
revoke all on all sequences in schema public, private from anon, authenticated;
grant select on public.profiles, public.status_codes to authenticated;

revoke execute on all functions in schema public, private from public, anon, authenticated;
grant execute on all functions in schema public to authenticated;
grant execute on function public.ping() to anon;
-- The Drive backup's two calls: anon only, and each needs the backup key (the Apps Script has nothing else).
revoke execute on function public.backup_page(text, text, text, int), public.backup_done(text, bigint) from authenticated;
grant execute on function public.backup_page(text, text, text, int), public.backup_done(text, bigint) to anon;
-- The delete-code emails (spec O14): the same script and key, anon only.
revoke execute on function public.mail_take(text) from authenticated;
grant execute on function public.mail_take(text) to anon;

-- pg_net (spec O14) is for our own SECURITY DEFINER code only. Supabase gives anon and authenticated USAGE on schema net
-- and EXECUTE on net.http_post and net.http_get, and net's USAGE and tables are open to PUBLIC, which every role
-- inherits; so this takes it all back from PUBLIC too, not only from anon and authenticated. postgres (which runs this
-- file and owns our functions) keeps the explicit grants Supabase gives it, so the hook still works; if this role would
-- lose net.http_post, the run stops and nothing applies. A revoke takes back only grants this role made or owns: where
-- net's owner made them, a WARNING names the role left with access, so the owner can report it.
do $$
declare r text;
begin
  if exists (select 1 from pg_namespace where nspname = 'net') then
    revoke all on schema net from public, anon, authenticated;
    revoke all on all functions in schema net from public, anon, authenticated;
    revoke all on all tables    in schema net from public, anon, authenticated;
    revoke all on all sequences in schema net from public, anon, authenticated;
    if to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is not null
       and not (has_schema_privilege('net', 'usage')
                and has_function_privilege('net.http_post(text,jsonb,jsonb,jsonb,integer)', 'execute')) then
      raise exception 'net: % would lose net.http_post, so the delete-code hook could not run', current_user;
    end if;
    foreach r in array array['anon', 'authenticated'] loop
      if has_schema_privilege(r, 'net', 'usage')
         or exists (select 1 from pg_proc p where p.pronamespace = 'net'::regnamespace and has_function_privilege(r, p.oid, 'execute')) then
        raise warning 'net: % can still reach schema net; its owner must revoke that', r;
      end if;
    end loop;
  end if;
end $$;

-- The two read policies call these as the signed-in user. PostgREST does not expose this schema.
grant usage on schema private to authenticated;
grant execute on function private.can_see(uuid), private.my_id() to authenticated;

-- ===========================================================================
-- The old GitHub backup's role, retired (docs/CONTRACT.md section 13)
-- ===========================================================================
-- backup_reader was the login of the GitHub backup (export.mjs, removed). The Drive backup reads only through backup_page,
-- with its key. A new database never gets the role. Where it still exists (live), every run takes away its login, its
-- password and every grant it had, so a leaked password or URL reaches nothing. BYPASSRLS is left as it is: with no
-- login and no grants it does nothing, and changing it can need more rights than the SQL editor has.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'backup_reader') then
    alter role backup_reader nologin password null;
    revoke all on all tables in schema public from backup_reader;
    revoke all on schema public from backup_reader;
  end if;
end $$;

commit;
