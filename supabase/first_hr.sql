-- First HR profile. Run once in the Supabase SQL editor, after supabase/schema.sql.
-- 1. Replace YOUR_GMAIL_HERE with the Google (Gmail) address HR signs in with. Change the name and code if you like.
-- 2. Run it. Left unedited, it stops with an error and changes nothing.
-- 3. Open the app and sign in with that Google account: the first login links it to this profile.
-- Re-running it makes the profile with this email an active HR again (recovery if HR access is ever lost).
do $$
declare
  v_email text := lower(btrim('YOUR_GMAIL_HERE'));
  v_name  text := 'HR Person';
  v_code  text := 'HR001';
begin
  -- The placeholder has no @, so this also catches a file run without editing.
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'first_hr.sql: put the HR Gmail address in place of the placeholder first (got "%")', v_email;
  end if;
  insert into public.profiles (email, full_name, emp_code, role)
  values (v_email, v_name, v_code, 'hr')
  on conflict (email) do update set role = 'hr', active = true;
end $$;
