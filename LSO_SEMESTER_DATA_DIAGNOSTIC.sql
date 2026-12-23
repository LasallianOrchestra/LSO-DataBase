-- ============================================================================
-- LSO Semester Management — DATA DIAGNOSTIC (READ-ONLY)
-- ----------------------------------------------------------------------------
-- Paste this into Supabase SQL Editor and click Run.
-- It does NOT change, delete, or move anything. It only reports where your
-- records are right now, so we can see whether duty hours, attendance, members,
-- and reports are still in the database.
--
-- Copy the result and share it if you need help interpreting it.
-- ============================================================================

-- 1. What is the active semester and how much data is in the LIVE row?
select
  'LIVE (what the app shows right now)' as source,
  coalesce(s.active_academic_year, '(none)') as academic_year,
  coalesce(s.active_semester::text, '(none)') as semester,
  (select count(*) from jsonb_object_keys(coalesce(s.duty_hours -> 'commitments', '{}'::jsonb))) as duty_members,
  case when jsonb_typeof(s.duty_hours -> 'entries') = 'array' then jsonb_array_length(s.duty_hours -> 'entries') else 0 end as duty_entries,
  case when jsonb_typeof(s.attendance) = 'array' then jsonb_array_length(s.attendance) else 0 end as attendance_rows,
  case when jsonb_typeof(s.events) = 'array' then jsonb_array_length(s.events) else 0 end as events,
  case when jsonb_typeof(s.members) = 'array' then jsonb_array_length(s.members) else 0 end as members,
  case when jsonb_typeof(s.monthly_reports -> 'reports') = 'object'
       then (select count(*) from jsonb_object_keys(s.monthly_reports -> 'reports')) else 0 end as monthly_reports,
  s.updated_at
from public.system_state as s
where s.id = 1;

-- 2. Every semester that has an archive copy
select
  'ARCHIVE (saved per semester)' as source,
  a.academic_year,
  a.semester::text as semester,
  (select count(*) from jsonb_object_keys(coalesce(a.snapshot -> 'duty_hours' -> 'commitments', '{}'::jsonb))) as duty_members,
  case when jsonb_typeof(a.snapshot -> 'duty_hours' -> 'entries') = 'array' then jsonb_array_length(a.snapshot -> 'duty_hours' -> 'entries') else 0 end as duty_entries,
  case when jsonb_typeof(a.snapshot -> 'attendance') = 'array' then jsonb_array_length(a.snapshot -> 'attendance') else 0 end as attendance_rows,
  case when jsonb_typeof(a.snapshot -> 'events') = 'array' then jsonb_array_length(a.snapshot -> 'events') else 0 end as events,
  case when jsonb_typeof(a.snapshot -> 'members') = 'array' then jsonb_array_length(a.snapshot -> 'members') else 0 end as members,
  case when jsonb_typeof(a.snapshot -> 'monthly_reports' -> 'reports') = 'object'
       then (select count(*) from jsonb_object_keys(a.snapshot -> 'monthly_reports' -> 'reports')) else 0 end as monthly_reports,
  a.updated_at
from public.lso_semester_archives as a
order by a.academic_year, a.semester;

-- 3. Semester registry (which semester is marked active)
select academic_year, semester, label, is_active, created_at
from public.lso_semesters
order by academic_year, semester;

-- 4. Automatic semester backups (created before every switch by V92)
select
  'SEMESTER BACKUP' as source,
  b.academic_year,
  b.semester::text as semester,
  b.reason,
  case when jsonb_typeof(b.snapshot -> 'duty_hours' -> 'entries') = 'array' then jsonb_array_length(b.snapshot -> 'duty_hours' -> 'entries') else 0 end as duty_entries,
  case when jsonb_typeof(b.snapshot -> 'attendance') = 'array' then jsonb_array_length(b.snapshot -> 'attendance') else 0 end as attendance_rows,
  case when jsonb_typeof(b.snapshot -> 'members') = 'array' then jsonb_array_length(b.snapshot -> 'members') else 0 end as members,
  b.created_at
from public.lso_semester_backups as b
order by b.created_at desc
limit 20;

-- 5. Recovery Center points (if the Recovery Center is installed)
select
  'RECOVERY POINT' as source,
  r.label,
  r.reason,
  case when jsonb_typeof(r.snapshot -> 'duty_hours' -> 'entries') = 'array' then jsonb_array_length(r.snapshot -> 'duty_hours' -> 'entries') else 0 end as duty_entries,
  case when jsonb_typeof(r.snapshot -> 'attendance') = 'array' then jsonb_array_length(r.snapshot -> 'attendance') else 0 end as attendance_rows,
  case when jsonb_typeof(r.snapshot -> 'members') = 'array' then jsonb_array_length(r.snapshot -> 'members') else 0 end as members,
  r.created_at
from public.lso_recovery_points as r
order by r.created_at desc
limit 20;

-- 6. Permanent member directory (created by V92)
select
  'PERMANENT MEMBER DIRECTORY' as source,
  count(*) as members_kept_permanently
from public.lso_member_directory;

-- 7. Duty entries found anywhere (a total above 0 means your data is recoverable)
select
  (select case when jsonb_typeof(duty_hours -> 'entries') = 'array' then jsonb_array_length(duty_hours -> 'entries') else 0 end from public.system_state where id = 1)
  + (select coalesce(sum(case when jsonb_typeof(snapshot -> 'duty_hours' -> 'entries') = 'array' then jsonb_array_length(snapshot -> 'duty_hours' -> 'entries') else 0 end), 0) from public.lso_semester_archives)
  as total_duty_entries_in_database,
  (select case when jsonb_typeof(activity_log) = 'array' then jsonb_array_length(activity_log) else 0 end from public.system_state where id = 1)
  + (select coalesce(sum(case when jsonb_typeof(snapshot -> 'activity_log') = 'array' then jsonb_array_length(snapshot -> 'activity_log') else 0 end), 0) from public.lso_semester_archives)
  as total_activity_log_rows_in_database;

-- 8. Is lso_get_state role-aware and does it expose the active semester?
select
  p.proname as function_name,
  pg_get_functiondef(p.oid) like '%lso_trainee_scoped_state_v85%' as role_scoping_present,
  pg_get_functiondef(p.oid) like '%active_academic_year%' as active_semester_exposed
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'lso_get_state';

-- 9. Recent activity log entries mentioning a semester switch (shows what happened)
select
  entry ->> 'timestamp' as timestamp,
  entry ->> 'action' as action,
  entry ->> 'details' as details
from public.system_state as s,
     jsonb_array_elements(case when jsonb_typeof(s.activity_log) = 'array' then s.activity_log else '[]'::jsonb end) as entry
where s.id = 1
  and (entry ->> 'action') ilike '%semester%'
limit 20;
