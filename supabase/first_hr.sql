-- First HR profile. Run once in the Supabase SQL editor, after supabase/schema.sql.
-- 1. Replace the three placeholder values: the Google (Gmail) address HR signs in with, the name, the employee code.
-- 2. Run it.
-- 3. Open the app and sign in with that Google account: the first login links it to this profile.
-- Re-running it makes the profile with this email an active HR again (recovery if HR access is ever lost).
insert into public.profiles (email, full_name, emp_code, role)
values (lower(btrim('hr.person@gmail.com')), 'HR Person', 'HR001', 'hr')
on conflict (email) do update set role = 'hr', active = true;
