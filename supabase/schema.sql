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

-- Append-only: written only by the trigger and RPCs below; no role but the owner may change it.
create table if not exists public.attendance_audit (
  id          bigint generated always as identity primary key,
  changed_at  timestamptz not null default now(),
  changed_by  uuid references public.profiles(id),  -- null = SQL editor / service role
  action      text not null check (action in ('insert', 'update', 'delete', 'role_change', 'team_change',
                                              'profile_change', 'active_change', 'code_change', 'link')),
  employee_id uuid references public.profiles(id),
  att_date    date,
  old_value   text,  -- e.g. 'P' or 'P: note text'
  new_value   text
);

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
-- backup_reader reads every row of the four data tables and nothing else. BYPASSRLS rather than USING (true)
-- policies: what it can reach is exactly its grants below. Created NOLOGIN; the owner enables it once in the
-- SQL editor with: alter role backup_reader login password '...';  A re-run never touches LOGIN or the password.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'backup_reader') then
    create role backup_reader nologin bypassrls;
  end if;
end $$;
grant usage on schema public to backup_reader;
grant select on public.profiles, public.status_codes, public.attendance, public.attendance_audit to backup_reader;

commit;
