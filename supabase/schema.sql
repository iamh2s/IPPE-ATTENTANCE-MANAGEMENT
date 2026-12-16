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
create or replace function private.max_page()    returns int language sql immutable set search_path = '' as 'select 1000'; -- largest get_audit p_limit
create or replace function private.max_accuracy() returns int language sql immutable set search_path = '' as 'select 150';  -- a position worse than this many metres is location_unclear
create or replace function private.out_secs()     returns int language sql immutable set search_path = '' as 'select 60';   -- ping_location: outside this long before the automatic check-out
create or replace function private.corr_days()    returns int language sql immutable set search_path = '' as 'select 31';   -- request_correction: how many days back a day may be corrected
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

-- Places where check-in is allowed. 'everyone' zones are made by HR, 'team' zones by a supervisor for their own team.
-- RPCs only (no policy). A person's position is never stored anywhere: only the zone they were in and the times.
create table if not exists public.zones (
  id         bigint generated always as identity primary key,
  name       text not null check (name = btrim(name) and char_length(name) between 1 and 60),
  lat        double precision not null check (lat between -90 and 90),
  lng        double precision not null check (lng between -180 and 180),
  radius_m   int not null default 150 check (radius_m between 100 and 2000),
  scope      text not null check (scope in ('everyone', 'team')),
  active     boolean not null default true,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now()
);

alter table public.checkins add column if not exists in_zone_id     bigint references public.zones(id);  -- the zone checked in from
alter table public.checkins add column if not exists auto_out       boolean not null default false;      -- check_out was set by ping_location
alter table public.checkins add column if not exists last_inside_at timestamptz;                         -- last ping inside a zone
alter table public.checkins add column if not exists first_out_at   timestamptz;                         -- first ping outside, since last inside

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
  rpc       text not null,  -- rate class: 'write', 'read' or 'link'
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

-- Raises last_hr unless an active HR other than p_profile remains.
-- Locks every active HR row first, so two HRs cannot remove each other at the same moment.
create or replace function private.guard_last_hr(p_profile uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.profiles where role = 'hr' and active for update;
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

-- The zones that apply to a person: active, and either for everyone or made by that person's supervisor
-- (a supervisor's own zones therefore never apply to the supervisor). A demoted or deactivated creator's team zones stop applying.
create or replace function private.zones_for(p_person uuid) returns setof public.zones
language sql stable security definer set search_path = '' as $$
  select z.* from public.zones z
  where z.active and (z.scope = 'everyone'
     or (z.scope = 'team' and z.created_by = (select p.supervisor_id from public.profiles p where p.id = p_person)
         and exists (select 1 from public.profiles s where s.id = z.created_by and s.role = 'supervisor' and s.active)))
$$;

create or replace function private.zone_json(z public.zones, p_me public.profiles) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', z.id, 'name', z.name, 'lat', z.lat, 'lng', z.lng, 'radius_m', z.radius_m,
    'scope', z.scope, 'active', z.active, 'created_by', z.created_by,
    'created_by_name', (select p.full_name from public.profiles p where p.id = z.created_by),
    'can_edit', p_me.role = 'hr' or (z.created_by = p_me.id and z.scope = 'team'))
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

-- Earned = Sunday rows whose code counts as present; used = rows whose code is_comp_off (same rule as compOffBalance).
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
      select p.id,
             count(*) filter (where extract(dow from a.att_date) = 0 and s.present_value > 0) as earned,
             count(*) filter (where s.is_comp_off) as used
      from public.profiles p
      left join public.attendance a on a.employee_id = p.id
      left join public.status_codes s on s.code = a.status
      where (p_employee is null or p.id = p_employee) and private.can_see(p.id)
      group by p.id
    ) x
  ), '[]');
end $$;

-- Check-in, lunch and check-out for the caller, today (Asia/Kolkata), by the server clock. Each returns today's row
-- without its id (check_in and ping_location add zone_name).
-- check_in also marks P, unless that day already has a mark (a supervisor's mark stays) or it is a Sunday.
-- When a zone applies to the caller the position must be inside one, else out_of_zone and nothing is written.
-- Someone allowed to work from home gets WFH instead of a refusal. The position is only compared, never stored.
drop function if exists public.check_in();  -- step A's version; the one below has defaults, so a no-argument call still works
create or replace function public.check_in(p_lat double precision default null, p_lng double precision default null,
                                           p_accuracy double precision default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me     public.profiles := private.me();
  v_row    public.checkins;
  v_zone   public.zones;  -- the nearest applicable zone the caller is inside, if any
  v_ok     boolean := private.position_ok(p_lat, p_lng, p_accuracy);
  v_status text := 'P';
begin
  perform private.check_rate('write', private.write_limit());
  if exists (select 1 from public.checkins where employee_id = v_me.id and att_date = private.today()) then
    raise exception 'already_checked_in';
  end if;
  if exists (select 1 from private.zones_for(v_me.id)) then
    if v_ok then
      select z.* into v_zone from private.zones_for(v_me.id) z
       where private.dist_m(p_lat, p_lng, z.lat, z.lng) <= z.radius_m
       order by private.dist_m(p_lat, p_lng, z.lat, z.lng) limit 1;
    end if;
    if v_me.wfh_eligible then
      if v_zone.id is null then v_status := 'WFH'; end if;
    elsif not v_ok then raise exception 'location_unclear';
    elsif v_zone.id is null then raise exception 'out_of_zone';
    end if;
  end if;
  insert into public.checkins (employee_id, att_date, in_zone_id, last_inside_at)
    values (v_me.id, private.today(), v_zone.id, case when v_zone.id is not null then now() end)
    on conflict (employee_id, att_date) do nothing returning * into v_row;
  if v_row.id is null then raise exception 'already_checked_in'; end if;
  -- A Sunday P would earn a comp-off: on a Sunday only the times are kept, and the supervisor marks the day.
  -- shortcut: holidays get the same rule when the holiday calendar exists.
  if extract(dow from v_row.att_date) <> 0 then
    insert into public.attendance (employee_id, att_date, status, marked_by)
      values (v_me.id, v_row.att_date, v_status, v_me.id) on conflict (employee_id, att_date) do nothing;
  end if;
  return to_jsonb(v_row) - 'id' || jsonb_build_object('zone_name', v_zone.name);
end $$;

-- The app sends its position now and then while the day is open. Inside: remember when. Outside for private.out_secs()
-- or more: check out automatically, stamped at the last time they were inside (never before lunch_end).
-- The reply adds inside: true or false only when this ping was judged and an automatic check-out is possible (in_zone_id set); else null.
-- Automatic check-out only for a check-in made inside a zone (in_zone_id set).
-- Ignored (row returned as is) once checked out, during lunch, for people allowed to work from home, and when no zone applies.
create or replace function public.ping_location(p_lat double precision default null, p_lng double precision default null,
                                                p_accuracy double precision default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me  public.profiles := private.me();
  v_row public.checkins;
  v_in  boolean;  -- set only when THIS ping was judged against the zones; null otherwise
begin
  perform private.check_rate('write', private.write_limit());
  select * into v_row from public.checkins where employee_id = v_me.id and att_date = private.today() for update;
  if not found then raise exception 'not_checked_in'; end if;
  if v_row.check_out is null and not (v_row.lunch_start is not null and v_row.lunch_end is null)
     and not v_me.wfh_eligible and exists (select 1 from private.zones_for(v_me.id)) then
    if not private.position_ok(p_lat, p_lng, p_accuracy) then raise exception 'location_unclear'; end if;
    select exists (select 1 from private.zones_for(v_me.id) z where private.dist_m(p_lat, p_lng, z.lat, z.lng) <= z.radius_m) into v_in;
    if v_in then
      update public.checkins set last_inside_at = now(), first_out_at = null where id = v_row.id returning * into v_row;
    elsif v_row.first_out_at is null then
      update public.checkins set first_out_at = now() where id = v_row.id returning * into v_row;
    elsif v_row.in_zone_id is not null and now() - v_row.first_out_at >= make_interval(secs => private.out_secs()) then  -- only people who checked in inside a zone
      update public.checkins set auto_out = true,
        check_out = greatest(coalesce(v_row.last_inside_at, v_row.check_in), coalesce(v_row.lunch_end, v_row.check_in))
      where id = v_row.id returning * into v_row;
    end if;
  end if;
  return to_jsonb(v_row) - 'id' || jsonb_build_object('zone_name', (select z.name from public.zones z where z.id = v_row.in_zone_id), 'inside', case when v_row.in_zone_id is not null then v_in end);
end $$;

create or replace function public.start_lunch()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me public.profiles := private.me();
  v_row public.checkins;
begin
  perform private.check_rate('write', private.write_limit());
  select * into v_row from public.checkins where employee_id = v_me.id and att_date = private.today() for update;
  if not found then raise exception 'not_checked_in'; end if;
  if v_row.check_out is not null then raise exception 'already_checked_out'; end if;
  if v_row.lunch_start is not null then raise exception 'lunch_taken'; end if;
  update public.checkins set lunch_start = now(), first_out_at = null where id = v_row.id returning * into v_row;
  return to_jsonb(v_row) - 'id';
end $$;

create or replace function public.end_lunch()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me public.profiles := private.me();
  v_row public.checkins;
begin
  perform private.check_rate('write', private.write_limit());
  select * into v_row from public.checkins where employee_id = v_me.id and att_date = private.today() for update;
  if not found then raise exception 'not_checked_in'; end if;
  if v_row.lunch_start is null or v_row.lunch_end is not null then raise exception 'not_on_lunch'; end if;
  update public.checkins set lunch_end = now(), first_out_at = null where id = v_row.id returning * into v_row;
  return to_jsonb(v_row) - 'id';
end $$;

create or replace function public.check_out()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me public.profiles := private.me();
  v_row public.checkins;
begin
  perform private.check_rate('write', private.write_limit());
  select * into v_row from public.checkins where employee_id = v_me.id and att_date = private.today() for update;
  if not found then raise exception 'not_checked_in'; end if;
  if v_row.check_out is not null then raise exception 'already_checked_out'; end if;
  if v_row.lunch_start is not null and v_row.lunch_end is null then raise exception 'lunch_running'; end if;
  update public.checkins set check_out = now() where id = v_row.id returning * into v_row;
  return to_jsonb(v_row) - 'id';
end $$;

create or replace function public.get_checkins(p_from date, p_to date, p_employee uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform private.me();
  perform private.check_rate('read', private.read_limit());
  if p_from is null or p_to is null then raise exception 'invalid_input'; end if;
  if p_to < p_from or p_to - p_from > private.max_days() then raise exception 'range_too_large'; end if;
  if p_employee is not null and not private.can_see(p_employee) then raise exception 'forbidden'; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(c) - 'id' - 'in_zone_id' - 'last_inside_at' - 'first_out_at' order by c.att_date, c.employee_id)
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
    'can_decide', r.status = 'pending' and r.employee_id <> p_me.id and ((p_me.role = 'hr' and r.att_date >= private.today() - private.corr_days()) or (p_me.role = 'supervisor'
       and r.att_date between private.today() - private.sup_days() and private.today()  -- the same window as save_day
       and exists (select 1 from public.profiles t where t.id = r.employee_id and t.supervisor_id = p_me.id and t.role <> 'hr'))))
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
     or coalesce(p ->> 'time', '') !~ '^([01]\d|2[0-3]):[0-5]\d$' then
    raise exception 'invalid_input';
  end if;
  if not private.plain(p ->> 'reason') then raise exception 'invalid_input'; end if;
  v_date := (p ->> 'att_date')::date;
  if v_date not between private.today() - private.corr_days() and private.today() then raise exception 'invalid_input'; end if;
  v_time := ((p ->> 'att_date') || ' ' || (p ->> 'time'))::timestamp at time zone private.tz();
  if v_time > now() then raise exception 'invalid_input'; end if;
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
                   where (p_status = 'all' or q.status = p_status) and private.can_see(q.employee_id)
                   and (not coalesce(p_mine, false) or q.employee_id = v_me.id)
                   order by q.id desc limit private.max_page())
  ), '[]');
end $$;

-- A supervisor decides for their team, HR for anyone; nobody for themselves. A supervisor only for days save_day lets
-- them mark (date_locked otherwise); HR only within private.corr_days() days. Approving writes the time into that day's
-- checkins row (check_in on a day with no row creates it), which must keep the table's time order, else invalid_input and
-- nothing changes. An approved check_out clears auto_out: a person confirmed it. An approved check_in also marks P
-- (decider as marked_by) unless the day has a mark or is a Sunday, as check_in does.
create or replace function public.decide_correction(p_id bigint, p_approve boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me  public.profiles := private.me();
  v_r   public.correction_requests;
  v_c   public.checkins;
  v_old timestamptz;
  v_fmt constant text := 'YYYY-MM-DD"T"HH24:MI:SS"Z"';
begin
  if v_me.role not in ('hr', 'supervisor') then raise exception 'forbidden'; end if;
  perform private.check_rate('write', private.write_limit());
  select * into v_r from public.correction_requests where id = p_id for update;
  if not found or p_approve is null then raise exception 'invalid_input'; end if;
  if v_r.employee_id = v_me.id then raise exception 'forbidden'; end if;
  if v_me.role <> 'hr' and not exists (select 1 from public.profiles t where t.id = v_r.employee_id and t.supervisor_id = v_me.id and t.role <> 'hr') then
    raise exception 'forbidden';
  end if;
  if v_me.role = 'supervisor' and v_r.att_date not between private.today() - private.sup_days() and private.today() then
    raise exception 'date_locked';  -- the window save_day gives a supervisor; older days are HR's
  end if;
  if v_me.role = 'hr' and v_r.att_date < private.today() - private.corr_days() then raise exception 'date_locked'; end if;  -- HR too: the request window
  if v_r.status <> 'pending' then raise exception 'already_decided'; end if;
  if p_approve and not (select active from public.profiles where id = v_r.employee_id) then raise exception 'invalid_input'; end if;
  if p_approve then
    select * into v_c from public.checkins where employee_id = v_r.employee_id and att_date = v_r.att_date for update;
    if not found then
      if v_r.field <> 'check_in' then raise exception 'invalid_input'; end if;
      insert into public.checkins (employee_id, att_date, check_in) values (v_r.employee_id, v_r.att_date, v_r.new_time);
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
    if v_r.field = 'check_in' and extract(dow from v_r.att_date) <> 0 then
      insert into public.attendance (employee_id, att_date, status, marked_by) values (v_r.employee_id, v_r.att_date, 'P', v_me.id)
        on conflict (employee_id, att_date) do nothing;
    end if;
  end if;
  update public.correction_requests set status = case when p_approve then 'approved' else 'rejected' end,
    decided_by = v_me.id, decided_at = now() where id = v_r.id returning * into v_r;
  return private.correction_json(v_r, v_me);
exception
  when integrity_constraint_violation or data_exception then raise exception 'invalid_input';
end $$;

-- HR sees every zone, a supervisor the 'everyone' zones and their own. can_edit: HR any, a supervisor their own.
create or replace function public.get_zones()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me public.profiles := private.me();
begin
  if v_me.role not in ('hr', 'supervisor') then raise exception 'forbidden'; end if;
  perform private.check_rate('read', private.read_limit());
  return coalesce((
    select jsonb_agg(private.zone_json(z, v_me) order by z.id) from public.zones z
    where v_me.role = 'hr' or z.scope = 'everyone' or z.created_by = v_me.id
  ), '[]');
end $$;

-- Create (no id) or edit (id). The scope comes from the role: HR makes 'everyone' zones, a supervisor 'team' zones, and
-- it never changes. Keys left out keep their value. A supervisor may only edit their own zones.
create or replace function public.upsert_zone(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me      public.profiles := private.me();
  v_scope   text;
  v_z       public.zones;
  v_old     jsonb := '{}';  -- the fields below before this call; empty when creating
  v_new     jsonb;
  v_changed jsonb;
  v_created boolean := p ->> 'id' is null;
begin
  if v_me.role not in ('hr', 'supervisor') then raise exception 'forbidden'; end if;
  perform private.check_rate('write', private.write_limit());
  if jsonb_typeof(p) is distinct from 'object' or not private.plain(p ->> 'name') then raise exception 'invalid_input'; end if;
  if v_created then
    v_scope := case when v_me.role = 'hr' then 'everyone' else 'team' end;
    if p ? 'scope' and p ->> 'scope' is distinct from v_scope then raise exception 'forbidden'; end if;
    insert into public.zones (name, lat, lng, scope, created_by)
    values (btrim(p ->> 'name'), (p ->> 'lat')::double precision, (p ->> 'lng')::double precision, v_scope, v_me.id)
    returning * into v_z;
  else
    select * into v_z from public.zones where id = (p ->> 'id')::bigint for update;
    if not found then raise exception 'invalid_input'; end if;
    if v_me.role <> 'hr' and (v_z.created_by <> v_me.id or v_z.scope <> 'team') then raise exception 'forbidden'; end if;
    if p ? 'scope' and p ->> 'scope' is distinct from v_z.scope then raise exception 'forbidden'; end if;
    v_old := jsonb_build_object('name', v_z.name, 'lat', v_z.lat, 'lng', v_z.lng, 'radius_m', v_z.radius_m, 'active', v_z.active);
  end if;
  update public.zones set
    name     = case when p ? 'name'     then btrim(p ->> 'name')                     else name end,
    lat      = case when p ? 'lat'      then (p ->> 'lat')::double precision         else lat end,
    lng      = case when p ? 'lng'      then (p ->> 'lng')::double precision         else lng end,
    radius_m = case when p ? 'radius_m' then (p ->> 'radius_m')::int                 else radius_m end,
    active   = case when p ? 'active'   then (p ->> 'active')::boolean               else active end
  where id = v_z.id returning * into v_z;
  v_new := jsonb_build_object('name', v_z.name, 'lat', v_z.lat, 'lng', v_z.lng, 'radius_m', v_z.radius_m, 'active', v_z.active);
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
begin
  v_me := private.me();
  if v_me.role not in ('hr', 'supervisor') then raise exception 'forbidden'; end if;
  perform private.check_rate('write', private.write_limit());
  if p_date is null or abs(p_date - private.today()) > private.max_days() then raise exception 'invalid_input'; end if;
  if v_me.role = 'supervisor' and p_date not between private.today() - private.sup_days() and private.today() then
    raise exception 'date_locked';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'invalid_input';
  end if;
  if jsonb_array_length(p_rows) > private.max_rows() then raise exception 'too_many_rows'; end if;

  for v_row in select * from jsonb_to_recordset(p_rows) as x(employee_id uuid, status text, note text) loop
    select * into v_emp from public.profiles where id = v_row.employee_id;
    if v_me.role = 'supervisor' and (v_emp.supervisor_id is distinct from v_me.id or v_emp.id = v_me.id) then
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
  end loop;
  return jsonb_build_object('saved', v_saved, 'deleted', v_deleted);
exception
  when integrity_constraint_violation or data_exception then raise exception 'invalid_input';
end $$;

-- Keys left out keep their value (a new profile needs email, full_name, emp_code).
create or replace function public.upsert_employee(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me  public.profiles;
  v_id  uuid;
  v_old jsonb;  -- null when creating
  v_new jsonb;
begin
  v_me := private.require_hr();
  perform private.check_rate('write', private.write_limit());
  if jsonb_typeof(p) is distinct from 'object' then raise exception 'invalid_input'; end if;
  -- doj: ISO yyyy-mm-dd only (the cast alone would take 'infinity', 'today', '12/31/2024'), between 1950 and a year ahead; '' clears it.
  if nullif(btrim(p ->> 'doj'), '') is not null
     and (btrim(p ->> 'doj') !~ '^\d{4}-\d{2}-\d{2}$' or (btrim(p ->> 'doj'))::date not between date '1950-01-01' and current_date + 365) then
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
  update public.profiles x set
    email        = case when p ? 'email'        then lower(btrim(p ->> 'email'))           else email end,
    full_name    = case when p ? 'full_name'    then btrim(p ->> 'full_name')              else full_name end,
    emp_code     = case when p ? 'emp_code'     then btrim(p ->> 'emp_code')               else emp_code end,
    department   = case when p ? 'department'   then nullif(btrim(p ->> 'department'), '') else department end,
    wfh_eligible = case when p ? 'wfh_eligible' then (p ->> 'wfh_eligible')::boolean      else wfh_eligible end,
    doj          = case when p ? 'doj'          then nullif(btrim(p ->> 'doj'), '')::date  else doj end,
    phone        = case when p ? 'phone'        then nullif(btrim(p ->> 'phone'), '')      else phone end,
    -- the linked Google account belongs to the old email: unlink so the new email links on its first login
    user_id      = case when p ? 'email' and lower(btrim(p ->> 'email')) is distinct from email then null else user_id end
  where x.id = v_id
  returning to_jsonb(x) - 'user_id' - 'created_at' into v_new;
  if v_new is distinct from v_old then
    insert into public.attendance_audit (changed_by, action, employee_id, old_value, new_value)
    values (v_me.id, 'profile_change', v_id, v_old::text, v_new::text);
  end if;
  return v_new;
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
  select * into v_old from public.profiles where id = p_profile;
  if not found or p_active is null then raise exception 'invalid_input'; end if;
  if v_old.active = p_active then return; end if;
  if not p_active and v_old.role = 'hr' then perform private.guard_last_hr(p_profile); end if;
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
  select * into v_old from public.profiles where id = p_profile;
  if not found or p_role is null or p_role not in ('hr', 'supervisor', 'employee') then
    raise exception 'invalid_input';
  end if;
  if v_old.role = p_role then return; end if;
  if v_old.role = 'hr' and v_old.active then perform private.guard_last_hr(p_profile); end if;
  update public.profiles set role = p_role where id = p_profile;
  insert into public.attendance_audit (changed_by, action, employee_id, old_value, new_value)
  values (v_me.id, 'role_change', p_profile, v_old.role, p_role);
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

-- ===========================================================================
-- Grants: replace Supabase's defaults (ALL to anon and authenticated)
-- ===========================================================================
revoke all on all tables    in schema public, private from anon, authenticated;
revoke all on all sequences in schema public, private from anon, authenticated;
grant select on public.profiles, public.status_codes to authenticated;

revoke execute on all functions in schema public, private from public, anon, authenticated;
grant execute on all functions in schema public to authenticated;
grant execute on function public.ping() to anon;

-- The two read policies call these as the signed-in user. PostgREST does not expose this schema.
grant usage on schema private to authenticated;
grant execute on function private.can_see(uuid), private.my_id() to authenticated;

-- ===========================================================================
-- Daily backup (scripts/backup/export.mjs, docs/CONTRACT.md section 13)
-- ===========================================================================
-- backup_reader reads every row of the tables the backup saves (the grant below) and nothing else. BYPASSRLS rather than USING (true)
-- policies: what it can reach is exactly its grants below. Created NOLOGIN; the owner enables it once in the
-- SQL editor with: alter role backup_reader login password '...';  A re-run never touches LOGIN or the password.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'backup_reader') then
    create role backup_reader nologin bypassrls;
  end if;
end $$;
grant usage on schema public to backup_reader;
grant select on public.profiles, public.status_codes, public.attendance, public.attendance_audit, public.checkins, public.zones, public.correction_requests to backup_reader;

commit;
