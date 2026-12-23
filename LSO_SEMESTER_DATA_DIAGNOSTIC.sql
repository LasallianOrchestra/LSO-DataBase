-- ============================================================================
-- LSO Semester Management — DATA DIAGNOSTIC (READ-ONLY, VERSION 2)
-- ----------------------------------------------------------------------------
-- Paste this into Supabase SQL Editor and click Run.
--
-- * It does NOT change, delete, or move anything.
-- * It is safe to run BEFORE or AFTER the V92 installer: every section that
--   needs a table which does not exist yet simply reports
--   "(not installed yet)" instead of raising an error.
--
-- HOW TO READ THE RESULT
--   The last line is the important one:
--     total_duty_entries_in_database above 0 -> your duty hours are still in
--                                                the database and recoverable.
--     total_duty_entries_in_database = 0     -> tell me, and send the output.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. What is the active semester and how much data is in the LIVE row?
--    (this is what the app shows right now)
-- ---------------------------------------------------------------------------
select
  'LIVE (what the app shows right now)' as source,
  case when exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = 'system_state'
                      and column_name = 'active_academic_year')
       then coalesce((select active_academic_year from public.system_state where id = 1), '(not set)')
       else '(not installed yet)' end as academic_year,
  case when exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = 'system_state'
                      and column_name = 'active_semester')
       then coalesce((select active_semester::text from public.system_state where id = 1), '(not set)')
       else '(not installed yet)' end as semester,
  case when exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = 'system_state'
                      and column_name = 'duty_hours')
       then (select count(*) from jsonb_object_keys(coalesce(duty_hours -> 'commitments', '{}'::jsonb)))
       else -1 end as duty_members,
  case when exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = 'system_state'
                      and column_name = 'duty_hours')
       then (select case when jsonb_typeof(duty_hours -> 'entries') = 'array' then jsonb_array_length(duty_hours -> 'entries') else 0 end
             from public.system_state where id = 1)
       else -1 end as duty_entries,
  (select case when jsonb_typeof(attendance) = 'array' then jsonb_array_length(attendance) else 0 end from public.system_state where id = 1) as attendance_rows,
  (select case when jsonb_typeof(events) = 'array' then jsonb_array_length(events) else 0 end from public.system_state where id = 1) as events,
  (select case when jsonb_typeof(members) = 'array' then jsonb_array_length(members) else 0 end from public.system_state where id = 1) as members,
  (select case when jsonb_typeof(monthly_reports -> 'reports') = 'object'
               then (select count(*) from jsonb_object_keys(monthly_reports -> 'reports')) else 0 end
   from public.system_state where id = 1) as monthly_reports,
  (select updated_at from public.system_state where id = 1) as updated_at;

-- ---------------------------------------------------------------------------
-- 2..7  Tables that may not exist yet.
--       The block below checks each table FIRST and only then queries it, so
--       this script never fails on a project that does not have V92 installed.
--       Every result is returned as a table of text, in order.
-- ---------------------------------------------------------------------------
do $lso_diag$
declare
  v_out text := '';
  v_live_duty integer := 0;
  v_live_log integer := 0;
  v_arch_duty integer := 0;
  v_arch_log integer := 0;
  v_line text;
begin
  -- ---------- 2. Semester archives ----------
  if to_regclass('public.lso_semester_archives') is null then
    v_out := v_out || E'\n--- 2. ARCHIVE (saved per semester) ---\n(lso_semester_archives: not installed yet)';
  else
    v_out := v_out || E'\n--- 2. ARCHIVE (saved per semester) ---';
    for v_line in
      select format('%s | %s %s | duty members=%s | duty entries=%s | attendance=%s | events=%s | members=%s | reports=%s | updated %s',
                    'ARCHIVE',
                    a.academic_year, a.semester,
                    (select count(*) from jsonb_object_keys(coalesce(a.snapshot -> 'duty_hours' -> 'commitments', '{}'::jsonb))),
                    case when jsonb_typeof(a.snapshot -> 'duty_hours' -> 'entries') = 'array' then jsonb_array_length(a.snapshot -> 'duty_hours' -> 'entries') else 0 end,
                    case when jsonb_typeof(a.snapshot -> 'attendance') = 'array' then jsonb_array_length(a.snapshot -> 'attendance') else 0 end,
                    case when jsonb_typeof(a.snapshot -> 'events') = 'array' then jsonb_array_length(a.snapshot -> 'events') else 0 end,
                    case when jsonb_typeof(a.snapshot -> 'members') = 'array' then jsonb_array_length(a.snapshot -> 'members') else 0 end,
                    case when jsonb_typeof(a.snapshot -> 'monthly_reports' -> 'reports') = 'object' then (select count(*) from jsonb_object_keys(a.snapshot -> 'monthly_reports' -> 'reports')) else 0 end,
                    a.updated_at)
      from public.lso_semester_archives as a
      order by a.academic_year, a.semester
    loop
      v_out := v_out || E'\n' || v_line;
    end loop;
    if (select count(*) from public.lso_semester_archives) = 0 then
      v_out := v_out || E'\n(no archived semester yet)';
    end if;
  end if;

  -- ---------- 3. Semester registry ----------
  if to_regclass('public.lso_semesters') is null then
    v_out := v_out || E'\n\n--- 3. SEMESTER REGISTRY ---\n(lso_semesters: not installed yet)';
  else
    v_out := v_out || E'\n\n--- 3. SEMESTER REGISTRY ---';
    for v_line in
      select format('%s %s | label=%s | active=%s | created %s', s.academic_year, s.semester, s.label, s.is_active, s.created_at)
      from public.lso_semesters as s
      order by s.academic_year, s.semester
    loop
      v_out := v_out || E'\n' || v_line;
    end loop;
    if (select count(*) from public.lso_semesters) = 0 then
      v_out := v_out || E'\n(no semester registered yet)';
    end if;
  end if;

  -- ---------- 4. Automatic semester backups ----------
  if to_regclass('public.lso_semester_backups') is null then
    v_out := v_out || E'\n\n--- 4. SEMESTER BACKUPS (automatic, created by V92) ---\n(lso_semester_backups: not installed yet — this is the table the old diagnostic complained about)';
  else
    v_out := v_out || E'\n\n--- 4. SEMESTER BACKUPS (automatic, created by V92) ---';
    for v_line in
      select format('%s %s | reason=%s | duty entries=%s | attendance=%s | members=%s | created %s',
                    b.academic_year, b.semester, left(coalesce(b.reason, ''), 90),
                    case when jsonb_typeof(b.snapshot -> 'duty_hours' -> 'entries') = 'array' then jsonb_array_length(b.snapshot -> 'duty_hours' -> 'entries') else 0 end,
                    case when jsonb_typeof(b.snapshot -> 'attendance') = 'array' then jsonb_array_length(b.snapshot -> 'attendance') else 0 end,
                    case when jsonb_typeof(b.snapshot -> 'members') = 'array' then jsonb_array_length(b.snapshot -> 'members') else 0 end,
                    b.created_at)
      from public.lso_semester_backups as b
      order by b.created_at desc
      limit 20
    loop
      v_out := v_out || E'\n' || v_line;
    end loop;
    if (select count(*) from public.lso_semester_backups) = 0 then
      v_out := v_out || E'\n(no automatic backup yet — one is created on the next semester switch)';
    end if;
  end if;

  -- ---------- 5. Recovery Center points ----------
  if to_regclass('public.lso_recovery_points') is null then
    v_out := v_out || E'\n\n--- 5. RECOVERY CENTER POINTS ---\n(lso_recovery_points: not installed yet)';
  else
    v_out := v_out || E'\n\n--- 5. RECOVERY CENTER POINTS ---';
    for v_line in
      select format('%s | reason=%s | duty entries=%s | attendance=%s | members=%s | created %s',
                    r.label, left(coalesce(r.reason, ''), 70),
                    case when jsonb_typeof(r.snapshot -> 'duty_hours' -> 'entries') = 'array' then jsonb_array_length(r.snapshot -> 'duty_hours' -> 'entries') else 0 end,
                    case when jsonb_typeof(r.snapshot -> 'attendance') = 'array' then jsonb_array_length(r.snapshot -> 'attendance') else 0 end,
                    case when jsonb_typeof(r.snapshot -> 'members') = 'array' then jsonb_array_length(r.snapshot -> 'members') else 0 end,
                    r.created_at)
      from public.lso_recovery_points as r
      order by r.created_at desc
      limit 20
    loop
      v_out := v_out || E'\n' || v_line;
    end loop;
    if (select count(*) from public.lso_recovery_points) = 0 then
      v_out := v_out || E'\n(no recovery point stored)';
    end if;
  end if;

  -- ---------- 6. Permanent member directory ----------
  if to_regclass('public.lso_member_directory') is null then
    v_out := v_out || E'\n\n--- 6. PERMANENT MEMBER DIRECTORY (created by V92) ---\n(lso_member_directory: not installed yet)';
  else
    v_out := v_out || E'\n\n--- 6. PERMANENT MEMBER DIRECTORY (created by V92) ---'
      || E'\nmembers kept permanently: ' || (select count(*) from public.lso_member_directory)::text;
  end if;

  -- ---------- 7. TOTALS (the important result) ----------
  select case when jsonb_typeof(duty_hours -> 'entries') = 'array' then jsonb_array_length(duty_hours -> 'entries') else 0 end,
         case when jsonb_typeof(activity_log) = 'array' then jsonb_array_length(activity_log) else 0 end
    into v_live_duty, v_live_log
  from public.system_state where id = 1;

  if to_regclass('public.lso_semester_archives') is not null then
    select coalesce(sum(case when jsonb_typeof(snapshot -> 'duty_hours' -> 'entries') = 'array' then jsonb_array_length(snapshot -> 'duty_hours' -> 'entries') else 0 end), 0),
           coalesce(sum(case when jsonb_typeof(snapshot -> 'activity_log') = 'array' then jsonb_array_length(snapshot -> 'activity_log') else 0 end), 0)
      into v_arch_duty, v_arch_log
    from public.lso_semester_archives;
  end if;

  v_out := v_out || E'\n\n--- 7. TOTALS (important) ---'
    || E'\ntotal_duty_entries_in_database   = ' || (v_live_duty + v_arch_duty)::text
    || E'\n   (live row: ' || v_live_duty::text || ', semester archives: ' || v_arch_duty::text || ')'
    || E'\ntotal_activity_log_rows_in_database = ' || (v_live_log + v_arch_log)::text
    || E'\n   (live row: ' || v_live_log::text || ', semester archives: ' || v_arch_log::text || ')';

  raise notice '%', v_out;
end
$lso_diag$;

-- ---------------------------------------------------------------------------
-- 8. Is lso_get_state role-aware and does it expose the active semester?
--    role_scoping_present = true  -> the V92 privacy fix is installed
--    active_semester_exposed = true -> the active semester is returned
-- ---------------------------------------------------------------------------
select
  p.proname as function_name,
  pg_get_functiondef(p.oid) like '%lso_trainee_scoped_state_v85%' as role_scoping_present,
  pg_get_functiondef(p.oid) like '%active_academic_year%' as active_semester_exposed
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'lso_get_state';

-- ---------------------------------------------------------------------------
-- 9. Recent activity log entries mentioning a semester switch
--    (shows what happened during the transition)
-- ---------------------------------------------------------------------------
select
  entry ->> 'timestamp' as timestamp,
  entry ->> 'action' as action,
  entry ->> 'details' as details
from public.system_state as s,
     jsonb_array_elements(case when jsonb_typeof(s.activity_log) = 'array' then s.activity_log else '[]'::jsonb end) as entry
where s.id = 1
  and (entry ->> 'action') ilike '%semester%'
limit 20;
