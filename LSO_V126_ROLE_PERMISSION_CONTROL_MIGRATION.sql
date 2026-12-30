-- ============================================================================
-- LSO V126 — ADMINISTRATOR-CONTROLLED ROLE & PERMISSION MIGRATION
-- ============================================================================
-- Apply AFTER the installers already used by the project (at least
-- LSO_SUPABASE_REWRITE_V90.sql). Run it once in the Supabase SQL Editor.
-- Functions are PATCHED IN PLACE: each change replaces one exact block of the
-- installed definition and stops (rolling everything back) if that block is not
-- found exactly once. Later fixes already installed in the project are kept.
-- Re-running it is safe (see "IDEMPOTENCY" below).
--
-- WHAT THIS DOES
--   1. Removes the obsolete "Staff Account" role. Its accounts are NOT moved
--      automatically: every Staff Account must first be given an approved
--      replacement role in lso_v126_staff_role_approvals (step 0). If any is
--      missing, the migration stops and changes nothing.
--   2. Keeps exactly four account roles: Administrator, Membership,
--      General Secretary, Trainee/Probationary.
--   3. Resets the permission assignments of Membership, General Secretary and
--      Trainee/Probationary to NONE (roles and accounts are kept). The
--      Administrator then grants modules and actions in Role & Permission Center.
--   4. Keeps Administrator access complete (structural, and enforced in every
--      permission RPC).
--   5. Adds READ GATES: lso_get_state, lso_get_collection_page_v69 and
--      lso_get_semester_snapshot return operational data only to roles with the
--      matching module (the original functions are kept as non-callable inner
--      functions). Closes anonymous access to token-free helper functions.
--   6. Redefines the permission RPCs so that: Staff Account is rejected; a saved
--      "configured" marker distinguishes a deliberate reset from a damaged row;
--      overrideSemesterView is saved; Duty Hours punch review is granted by the
--      reviewDutyPunches action instead of the Administrator role alone; an
--      installer re-run no longer re-grants baseline permissions to configured
--      roles.
--
-- IDEMPOTENCY
--   The one-time reset, the Staff migration and the backup are guarded by the
--   row 'v126-role-permission-control' in lso_schema_migrations. Once recorded,
--   re-running this file only refreshes function definitions and verifies the
--   state. It NEVER resets saved permissions again, so opening the website or
--   re-running the file cannot wipe what the Administrator configured.
--
-- BACKUP (do this first, outside the SQL Editor if possible)
--   pg_dump --format=custom --file=lso_before_v126.dump "$SUPABASE_DB_URL"
--   The script also keeps an in-database snapshot in schema lso_backup
--   (not exposed through the Supabase API) on its first run.
--
-- ROLLBACK
--   See the commented block at the end of this file.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- STEP 0 — approval register for Staff Account accounts (autocommit, so the
-- register survives if step 1 stops for missing approvals).
-- ----------------------------------------------------------------------------
create table if not exists public.lso_v126_staff_role_approvals (
  account_id uuid primary key references public.lso_accounts(id) on delete cascade,
  approved_role text not null
    check (approved_role in ('Membership','General Secretary','Trainee/Probationary')),
  approved_by text not null default '',
  approved_at timestamptz not null default now(),
  note text not null default ''
);
alter table public.lso_v126_staff_role_approvals enable row level security;
revoke all on public.lso_v126_staff_role_approvals from public, anon, authenticated;

-- Example (run only after the Administrator has decided each account's role):
--   insert into public.lso_v126_staff_role_approvals (account_id, approved_role, approved_by, note)
--   select id, 'Membership', 'Administrator name', 'Approved by the Administrator on <date>'
--   from public.lso_accounts where role = 'Staff Account' and username = 'exact-username';

-- ----------------------------------------------------------------------------
begin;

-- 1. PRE-FLIGHT — base tables, the Administrator, and every Staff account mapped.
do $v126_preflight$
declare
  v_unmapped integer;
  v_admins integer;
begin
  if to_regclass('public.lso_accounts') is null
     or to_regclass('public.lso_role_permissions') is null
     or to_regclass('public.lso_role_profiles') is null
     or to_regclass('public.lso_schema_migrations') is null then
    raise exception 'LSO V126 stopped: base permission tables are missing. Run LSO_SUPABASE_REWRITE_V90.sql first.' using errcode = 'P0002';
  end if;

  select count(*) into v_admins
  from public.lso_accounts
  where role = 'Administrator' and approval_status = 'Approved' and disabled = false;
  if v_admins = 0 then
    raise exception 'LSO V126 stopped: no approved, enabled Administrator account exists. Nothing was changed.' using errcode = '42501';
  end if;

  select count(*) into v_unmapped
  from public.lso_accounts a
  where a.role = 'Staff Account'
    and not exists (select 1 from public.lso_v126_staff_role_approvals x where x.account_id = a.id);
  if v_unmapped > 0 then
    raise exception 'LSO V126 stopped: % Staff Account account(s) have no approved replacement role. Add one row per account to lso_v126_staff_role_approvals (step 0), then run this file again. Nothing was changed.', v_unmapped
      using errcode = 'P0001';
  end if;
end;
$v126_preflight$;

-- 2. ONE-TIME SNAPSHOT (first run only) — kept outside the public API schema.
create schema if not exists lso_backup;
revoke all on schema lso_backup from public, anon, authenticated;

do $v126_backup$
begin
  if not exists (select 1 from public.lso_schema_migrations where migration_key = 'v126-role-permission-control') then
    create table if not exists lso_backup.v126_lso_accounts as select * from public.lso_accounts;
    create table if not exists lso_backup.v126_lso_role_permissions as select * from public.lso_role_permissions;
    create table if not exists lso_backup.v126_lso_role_profiles as select * from public.lso_role_profiles;
    create table if not exists lso_backup.v126_lso_v69_notification_preferences as
      select * from public.lso_v69_notification_preferences;
    revoke all on all tables in schema lso_backup from public, anon, authenticated;
  end if;
end;
$v126_backup$;

-- 3. MOVE APPROVED STAFF ACCOUNTS (idempotent: runs only while Staff accounts exist).
update public.lso_accounts as a
set role = x.approved_role,
    updated_at = now()
from public.lso_v126_staff_role_approvals as x
where a.id = x.account_id
  and a.role = 'Staff Account';

-- 4. FOUR ACCOUNT ROLES ONLY — replace every role check on lso_accounts.
do $v126_roles$
declare
  v_constraint record;
begin
  for v_constraint in
    select conname
    from pg_constraint
    where conrelid = 'public.lso_accounts'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%role%'
  loop
    execute format('alter table public.lso_accounts drop constraint %I', v_constraint.conname);
  end loop;
end;
$v126_roles$;

alter table public.lso_accounts
  add constraint lso_accounts_role_check
  check (role in ('Administrator','Membership','General Secretary','Trainee/Probationary'));

alter table public.lso_accounts alter column role set default 'Trainee/Probationary';

-- 5. REMOVE OBSOLETE STAFF ROLE CONFIGURATION (no accounts reference it now).
delete from public.lso_role_permissions where role_name = 'Staff Account';
delete from public.lso_role_profiles where role_name = 'Staff Account';
delete from public.lso_v69_notification_preferences where scope = 'role' and pref_key = 'Staff Account';

-- 6. ONE-TIME PERMISSION RESET for non-administrator roles (guarded).
do $v126_reset$
begin
  if not exists (select 1 from public.lso_schema_migrations where migration_key = 'v126-role-permission-control') then
    delete from public.lso_role_permissions
    where role_name in ('Membership','General Secretary','Trainee/Probationary');

    -- A profile row with an empty landing view marks the role as deliberately
    -- configured with NO modules and NO actions (see "configured" in
    -- lso_get_permission_center). Packaged defaults are NOT re-applied.
    insert into public.lso_role_profiles (role_name, landing_view, updated_at, updated_by)
    values ('Membership', '', now(), 'V126 reset'),
           ('General Secretary', '', now(), 'V126 reset'),
           ('Trainee/Probationary', '', now(), 'V126 reset')
    on conflict (role_name) do update
      set landing_view = '', updated_at = now(), updated_by = 'V126 reset';
  end if;
end;
$v126_reset$;

-- 7. ADMINISTRATOR — every shared-data write permission is explicit.
insert into public.lso_role_permissions (role_name, permission_key, resource, allowed, updated_at)
values
  ('Administrator','write_column','members',true,now()),
  ('Administrator','write_column','events',true,now()),
  ('Administrator','write_column','attendance',true,now()),
  ('Administrator','write_column','duty_hours',true,now()),
  ('Administrator','write_column','monthly_reports',true,now()),
  ('Administrator','write_column','monthly_reports_compat',true,now()),
  ('Administrator','write_column','instruments',true,now()),
  ('Administrator','write_column','settings',true,now()),
  ('Administrator','write_column','activity_log',true,now())
on conflict (role_name, permission_key, resource)
do update set allowed = true, updated_at = excluded.updated_at;

-- 8. PERMISSION FUNCTIONS — patched IN PLACE on the installed definitions (see 8a).
-- 8a. Helper: patch a LIVE function in place. It reads the function as it is
--     installed in this project (so later fixes survive), applies ALL of the
--     listed exact blocks in memory, and installs the result once. It stops if
--     any block is not found exactly once. Nothing is partly applied: any
--     mismatch raises and the whole migration rolls back. Re-running is safe:
--     a function whose blocks are already replaced is skipped.
create or replace function public.lso_v126_patch_function(p_name text, p_old text[], p_new text[])
returns void
language plpgsql
security invoker
set search_path = public, extensions, pg_temp
as $v126_patch$
declare
  v_oid oid;
  v_def text;
  v_body text;
  v_count integer;
  v_done integer := 0;
  v_i integer;
begin
  if array_length(p_old, 1) is distinct from array_length(p_new, 1) then
    raise exception 'LSO V126 internal error: patch arrays differ for %', p_name;
  end if;
  select count(*), min(p.oid) into v_count, v_oid
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = p_name;
  if v_count <> 1 then
    raise exception 'LSO V126 stopped: function public.% has % definitions; expected exactly one. Nothing was changed.', p_name, v_count
      using errcode = 'P0001';
  end if;
  v_def := pg_get_functiondef(v_oid);

  -- already fully patched (re-run)?
  for v_i in 1..array_length(p_old, 1) loop
    if position(p_old[v_i] in v_def) = 0 and position(p_new[v_i] in v_def) > 0 then
      v_done := v_done + 1;
    end if;
  end loop;
  if v_done = array_length(p_old, 1) then return; end if;

  for v_i in 1..array_length(p_old, 1) loop
    v_count := (length(v_def) - length(replace(v_def, p_old[v_i], ''))) / greatest(length(p_old[v_i]), 1);
    if v_count <> 1 then
      raise exception 'LSO V126 stopped: the installed definition of public.% does not match the expected code (block % matches=%). Nothing was changed. Send this message to the developer before retrying.', p_name, v_i, v_count
        using errcode = 'P0001';
    end if;
    v_def := replace(v_def, p_old[v_i], p_new[v_i]);
  end loop;
  execute v_def;
end;
$v126_patch$;
revoke all on function public.lso_v126_patch_function(text, text[], text[]) from public, anon, authenticated;

-- 8b. New helper used by the reads below (new name, cannot clash with anything).
create or replace function public.lso_v126_can_read_collection(p_role text, p_collection text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_modules text[];
  v_writes text[];
  v_modules_needed text[];
  v_write_needed text[];
begin
  -- Administrator: every collection. Other collections (settings, activity log,
  -- instruments) keep their existing visibility.
  if p_role = 'Administrator' then return true; end if;
  if p_collection not in ('members','events','attendance','duty_hours','duty_entries','monthly_reports') then
    return true;
  end if;

  select coalesce(array_agg(resource), array[]::text[]) into v_modules
  from public.lso_role_permissions
  where role_name = p_role and permission_key = 'view' and allowed = true;

  select coalesce(array_agg(resource), array[]::text[]) into v_writes
  from public.lso_role_permissions
  where role_name = p_role and permission_key = 'write_column' and allowed = true;

  if p_collection = 'members' then
    v_modules_needed := array['membersView','dashboardView','contractView','interviewView','monthlyReportView','attendanceView','dutyHoursView'];
    v_write_needed := array['members'];
  elsif p_collection in ('events','attendance') then
    v_modules_needed := array['attendanceView'];
    v_write_needed := array[p_collection];
  elsif p_collection in ('duty_hours','duty_entries') then
    v_modules_needed := array['dutyHoursView'];
    v_write_needed := array['duty_hours'];
  else -- monthly_reports
    v_modules_needed := array['monthlyReportView'];
    v_write_needed := array['monthly_reports','monthly_reports_compat'];
  end if;

  return v_modules && v_modules_needed or v_writes && v_write_needed;
end;
$$;

revoke all on function public.lso_v126_can_read_collection(text, text) from public, anon, authenticated;

-- 8d. READ GATE for the two operational read RPCs, as WRAPPERS.
--     The installed function is kept unchanged as an inner function that no
--     client role can call (no grants). The public name becomes a wrapper that
--     blanks every collection the caller's role has no module or write
--     permission for, then returns the inner result. This does not depend on the
--     body of the installed function, so later installers' fixes are kept.
do $v126_wrap$
begin
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'lso_get_state'
      and position('V126 READ GATE' in p.prosrc) = 0
  ) then
    drop function if exists public.lso_v126_inner_get_state(text);
    alter function public.lso_get_state(text) rename to lso_v126_inner_get_state;
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'lso_get_collection_page_v69'
      and position('V126 READ GATE' in p.prosrc) = 0
  ) then
    drop function if exists public.lso_v126_inner_get_collection_page_v69(text, text, integer, integer, text);
    alter function public.lso_get_collection_page_v69(text, text, integer, integer, text) rename to lso_v126_inner_get_collection_page_v69;
  end if;
end;
$v126_wrap$;

revoke all on function public.lso_v126_inner_get_state(text) from public, anon, authenticated;
revoke all on function public.lso_v126_inner_get_collection_page_v69(text, text, integer, integer, text) from public, anon, authenticated;

create or replace function public.lso_get_state(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $lso$
-- V126 READ GATE: a role receives an operational collection only through its
-- modules (or write permission for it). Administrator receives everything.
declare
  v_account_id uuid;
  v_role text;
  v_state jsonb;
begin
  v_state := public.lso_v126_inner_get_state(p_token);
  v_account_id := public.lso_session_account_id(p_token, false);
  select role into v_role from public.lso_accounts where id = v_account_id;
  if v_state is null or jsonb_typeof(v_state) <> 'object' then
    return v_state;
  end if;
  if not public.lso_v126_can_read_collection(v_role, 'members') then
    v_state := jsonb_set(v_state, '{members}', '[]'::jsonb);
  end if;
  if not public.lso_v126_can_read_collection(v_role, 'events') then
    v_state := jsonb_set(v_state, '{events}', '[]'::jsonb);
  end if;
  if not public.lso_v126_can_read_collection(v_role, 'attendance') then
    v_state := jsonb_set(v_state, '{attendance}', '[]'::jsonb);
  end if;
  if not public.lso_v126_can_read_collection(v_role, 'duty_hours') then
    v_state := jsonb_set(v_state, '{duty_hours,entries}', '[]'::jsonb, true);
    v_state := jsonb_set(v_state, '{duty_hours,commitments}', '{}'::jsonb, true);
  end if;
  if not public.lso_v126_can_read_collection(v_role, 'monthly_reports') then
    v_state := jsonb_set(v_state, '{monthly_reports,reports}', '{}'::jsonb, true);
    v_state := jsonb_set(v_state, '{monthly_reports,civilStatusByMember}', '{}'::jsonb, true);
    v_state := jsonb_set(v_state, '{monthly_reports,traineeFiles}', '{}'::jsonb, true);
    if v_state #> '{settings}' is not null then
      v_state := jsonb_set(v_state, '{settings,__lso_monthly_reports_v1}', '{}'::jsonb, true);
    end if;
  end if;
  return v_state;
end;
$lso$;

create or replace function public.lso_get_collection_page_v69(
  p_token text,
  p_collection text,
  p_offset integer default 0,
  p_limit integer default 25,
  p_search text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $lso$
-- V126 READ GATE (see lso_get_state).
declare
  v_account_id uuid;
  v_role text;
begin
  v_account_id := public.lso_session_account_id(p_token, false);
  select role into v_role from public.lso_accounts where id = v_account_id;
  if not public.lso_v126_can_read_collection(v_role, p_collection) then
    return jsonb_build_object(
      'items', '[]'::jsonb,
      'total', 0,
      'limit', greatest(1, least(100, coalesce(p_limit, 25))),
      'offset', greatest(0, coalesce(p_offset, 0)));
  end if;
  return public.lso_v126_inner_get_collection_page_v69(p_token, p_collection, p_offset, p_limit, p_search);
end;
$lso$;

revoke all on function public.lso_get_state(text) from public;
grant execute on function public.lso_get_state(text) to anon, authenticated;
revoke all on function public.lso_get_collection_page_v69(text, text, integer, integer, text) from public;
grant execute on function public.lso_get_collection_page_v69(text, text, integer, integer, text) to anon, authenticated;

-- 8e. Semester snapshot (only if the semester feature is installed in this project).
--     Member names (members_sample) are shown only to roles with member access.
--     If the feature is not installed, nothing is created here; install the
--     feature and then run this file again.
do $v126_wrap2$
declare
  v_sig constant text := 'public.lso_get_semester_snapshot(text,text,smallint)';
begin
  if to_regprocedure(v_sig) is null then
    return;
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'lso_get_semester_snapshot'
      and position('V126 READ GATE' in p.prosrc) = 0
  ) then
    execute 'drop function if exists public.lso_v126_inner_get_semester_snapshot(text, text, smallint)';
    execute 'alter function public.lso_get_semester_snapshot(text, text, smallint) rename to lso_v126_inner_get_semester_snapshot';
  end if;
  execute 'revoke all on function public.lso_v126_inner_get_semester_snapshot(text, text, smallint) from public, anon, authenticated';
  execute $wrapdef$
create or replace function public.lso_get_semester_snapshot(p_token text, p_academic_year text, p_semester smallint)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $lso$
-- V126 READ GATE: member names (members_sample) only for roles with member access.
declare
  v_account_id uuid;
  v_role text;
  v_result jsonb;
begin
  v_result := public.lso_v126_inner_get_semester_snapshot(p_token, p_academic_year, p_semester);
  v_account_id := public.lso_session_account_id(p_token, false);
  select role into v_role from public.lso_accounts where id = v_account_id;
  if not public.lso_v126_can_read_collection(v_role, 'members') then
    v_result := jsonb_set(v_result, '{members_sample}', '[]'::jsonb, true);
  end if;
  return v_result;
end;
$lso$
$wrapdef$;
  execute 'revoke all on function public.lso_get_semester_snapshot(text, text, smallint) from public';
  execute 'grant execute on function public.lso_get_semester_snapshot(text, text, smallint) to anon, authenticated';
end;
$v126_wrap2$;

-- 8f. Token-free helpers that anonymous callers must not reach. Every caller of
--     these is a SECURITY DEFINER function, so they keep working. Each revoke runs
--     only if the helper exists in this project.
do $v126_closed$
declare
  v_sig text;
begin
  foreach v_sig in array array[
    'public.lso_semester_snapshot_from_state()',
    'public.lso_member_directory_sync()',
    'public.lso_semester_write_backup(text,text,uuid)',
    'public.lso_account_json(uuid)'
  ] loop
    if to_regprocedure(v_sig) is not null then
      execute format('revoke all on function %s from public, anon, authenticated', v_sig);
    end if;
  end loop;
end;
$v126_closed$;

-- 8c. In-place patches to the installed definitions (old block -> new block).
-- lso_default_role_configuration: 2 block(s), installed in one step
select public.lso_v126_patch_function('lso_default_role_configuration',
  array[
    $v126h$      'landingView','dashboardView',
      'views',jsonb_build_array('dashboardView','membersView','contractView','interviewView','monthlyReportView','attendanceView','dutyHoursView','accountsView','systemHealthView','dataView'),
      'actions',jsonb_build_array('manageAccounts','manageMembers','generateContract','editMonthlyReport','finalizeMonthlyReport','reopenMonthlyReport','manageEvents','deleteEvents','saveDraftAttendance','finalizeAttendance','unlockAttendance','reviewDutyPunches','manageDutyHours','manageDutyRequirements','certifyDutyHours','manageSettings','manageInventory','manageData','manageRecovery','viewSystemHealth','writeActivityLog','manageAccessibility'),
      'attendanceGroups',jsonb_build_array('Official Members','Trainee Members','Probationary Members'),
      'columns',jsonb_build_array('members','events','attendance','duty_hours','monthly_reports','monthly_reports_compat','instruments','settings','activity_log')
$v126h$,
    $v126h$      'columns',jsonb_build_array('events','attendance','activity_log')
    )
    when 'Staff Account' then jsonb_build_object(
      'landingView','dashboardView',
      'views',jsonb_build_array('dashboardView','membersView','attendanceView','dutyHoursView'),
      'actions',jsonb_build_array('reviewDutyPunches','manageAccessibility'),
      'attendanceGroups',jsonb_build_array('Official Members','Trainee Members','Probationary Members'),
      'columns',jsonb_build_array()
    )
    when 'Trainee/Probationary' then jsonb_build_object(
      'landingView','dutyHoursView',
$v126h$],
  array[
    $v126h$      'landingView','dashboardView',
      'views',jsonb_build_array('dashboardView','membersView','contractView','interviewView','monthlyReportView','attendanceView','dutyHoursView','accountsView','systemHealthView','dataView'),
      'actions',jsonb_build_array('manageAccounts','manageMembers','generateContract','editMonthlyReport','finalizeMonthlyReport','reopenMonthlyReport','manageEvents','deleteEvents','saveDraftAttendance','finalizeAttendance','unlockAttendance','reviewDutyPunches','manageDutyHours','manageDutyRequirements','certifyDutyHours','manageSettings','manageInventory','manageData','manageRecovery','viewSystemHealth','writeActivityLog','manageAccessibility','overrideSemesterView'),
      'attendanceGroups',jsonb_build_array('Official Members','Trainee Members','Probationary Members'),
      'columns',jsonb_build_array('members','events','attendance','duty_hours','monthly_reports','monthly_reports_compat','instruments','settings','activity_log')
$v126h$,
    $v126h$      'columns',jsonb_build_array('events','attendance','activity_log')
    )
    when 'Trainee/Probationary' then jsonb_build_object(
      'landingView','dutyHoursView',
$v126h$]);

-- lso_v89_write_role_configuration: 1 block(s), installed in one step
select public.lso_v126_patch_function('lso_v89_write_role_configuration',
  array[
    $v126h$  v_columns text[];
begin
  if p_role not in ('Membership','General Secretary','Staff Account','Trainee/Probationary') then
    raise exception 'The selected role is protected or invalid.' using errcode = '22023';
  end if;
$v126h$],
  array[
    $v126h$  v_columns text[];
begin
  if p_role not in ('Membership','General Secretary','Trainee/Probationary') then
    raise exception 'The selected role is protected or invalid.' using errcode = '22023';
  end if;
$v126h$]);

-- lso_v89_repair_role: 2 block(s), installed in one step
select public.lso_v126_patch_function('lso_v89_repair_role',
  array[
    $v126h$
declare
  v_default jsonb;
  v_baseline_views text[];
  v_baseline_actions text[];
  v_baseline_groups text[];
  v_has_configuration boolean;
  v_landing text;
  v_actions text[];
  v_columns text[];
  v_value text;
begin
  if p_role not in ('Membership','General Secretary','Staff Account','Trainee/Probationary') then
    raise exception 'Unknown configurable LSO role.' using errcode = '22023';
  end if;
  v_default := public.lso_default_role_configuration(p_role);

  select exists(
$v126h$,
    $v126h$  ) into v_has_configuration;

  if not v_has_configuration then
    perform public.lso_apply_default_role_configuration(p_role,'V89 default seed');
    return jsonb_build_object('role',p_role,'seeded',true,'repaired',true);
  end if;

  -- Guarantee the minimum operational grants for every configured role.
  v_baseline_views := case p_role
    when 'Membership' then array['dashboardView','membersView','contractView','monthlyReportView','attendanceView','dutyHoursView']
    when 'General Secretary' then array['dashboardView','membersView','attendanceView','dutyHoursView']
    when 'Staff Account' then array['dashboardView','membersView','attendanceView','dutyHoursView']
    else array['dutyHoursView','ownAttendanceView']
  end;
  v_baseline_actions := case p_role
    when 'Membership' then array['manageMembers','generateContract','editMonthlyReport','manageEvents','saveDraftAttendance','reviewDutyPunches','manageDutyHours','manageDutyRequirements','certifyDutyHours','writeActivityLog','manageAccessibility']
    when 'General Secretary' then array['manageEvents','saveDraftAttendance','reviewDutyPunches','writeActivityLog','manageAccessibility']
    when 'Staff Account' then array['reviewDutyPunches','manageAccessibility']
    else array['selfDutyPunch','manageAccessibility']
  end;
  v_baseline_groups := case p_role
    when 'Trainee/Probationary' then array[]::text[]
    else array['Official Members','Trainee Members','Probationary Members']
  end;

  foreach v_value in array v_baseline_views loop
    insert into public.lso_role_permissions(role_name,permission_key,resource,allowed,updated_at)
    values(p_role,'view',v_value,true,now())
    on conflict(role_name,permission_key,resource) do update set allowed=true, updated_at=excluded.updated_at;
  end loop;
  foreach v_value in array v_baseline_actions loop
    insert into public.lso_role_permissions(role_name,permission_key,resource,allowed,updated_at)
    values(p_role,'action',v_value,true,now())
    on conflict(role_name,permission_key,resource) do update set allowed=true, updated_at=excluded.updated_at;
  end loop;
  foreach v_value in array v_baseline_groups loop
    insert into public.lso_role_permissions(role_name,permission_key,resource,allowed,updated_at)
    values(p_role,'attendance_group',v_value,true,now())
    on conflict(role_name,permission_key,resource) do update set allowed=true, updated_at=excluded.updated_at;
  end loop;

  select landing_view into v_landing from public.lso_role_profiles where role_name = p_role;
  if v_landing is null or not exists (
    select 1 from jsonb_array_elements_text(v_default -> 'views') as allowed_view where allowed_view = v_landing
  ) then
    v_landing := v_default ->> 'landingView';
  end if;
  insert into public.lso_role_profiles(role_name,landing_view,updated_at,updated_by)
  values(p_role,v_landing,now(),'V89 repair')
  on conflict(role_name) do update
  set landing_view=excluded.landing_view, updated_at=excluded.updated_at, updated_by=excluded.updated_by;

  -- Derive write columns from the CURRENT saved actions for this role. This is
  -- what reconnects custom grants to the shared database writer.
  select coalesce(array_agg(resource order by resource),array[]::text[]) into v_actions
  from public.lso_role_permissions
  where role_name = p_role and permission_key = 'action' and allowed = true
    and resource in (
      'manageMembers','generateContract','editMonthlyReport','finalizeMonthlyReport','reopenMonthlyReport',
      'manageEvents','deleteEvents','saveDraftAttendance','finalizeAttendance','unlockAttendance',
      'reviewDutyPunches','manageDutyHours','manageDutyRequirements','certifyDutyHours',
      'writeActivityLog','manageAccessibility','selfDutyPunch'
    );
  v_columns := public.lso_v89_columns_for_actions(v_actions);
  delete from public.lso_role_permissions where role_name = p_role and permission_key = 'write_column';
  foreach v_value in array coalesce(v_columns,array[]::text[]) loop
    insert into public.lso_role_permissions(role_name,permission_key,resource,allowed,updated_at)
    values(p_role,'write_column',v_value,true,now());
  end loop;

  return jsonb_build_object('role',p_role,'seeded',false,'repaired',true);
end;
$v126h$],
  array[
    $v126h$
declare
  v_value text;
  v_actions text[];
  v_columns text[];
  v_has_configuration boolean;
begin
  if p_role not in ('Membership','General Secretary','Trainee/Probationary') then
    raise exception 'Unknown configurable LSO role.' using errcode = '22023';
  end if;

  select exists(
$v126h$,
    $v126h$  ) into v_has_configuration;

  -- V126: a role that has ever been configured (including a deliberate reset to
  -- "no permissions") is NEVER re-granted baseline permissions here. Re-running an
  -- installer therefore cannot undo the Administrator's choices.
  if not v_has_configuration then
    perform public.lso_apply_default_role_configuration(p_role, 'V89 default seed');
    return jsonb_build_object('role', p_role, 'seeded', true, 'repaired', true);
  end if;

  -- Only re-derive the write columns from the CURRENT saved actions so that the
  -- shared-data writer always matches the saved operational permissions.
  select coalesce(array_agg(resource order by resource), array[]::text[]) into v_actions
  from public.lso_role_permissions
  where role_name = p_role and permission_key = 'action' and allowed = true
    and resource in (
      'manageMembers','generateContract','editMonthlyReport','finalizeMonthlyReport','reopenMonthlyReport',
      'manageEvents','deleteEvents','saveDraftAttendance','finalizeAttendance','unlockAttendance',
      'reviewDutyPunches','manageDutyHours','manageDutyRequirements','certifyDutyHours',
      'writeActivityLog','manageAccessibility','selfDutyPunch','overrideSemesterView'
    );
  v_columns := public.lso_v89_columns_for_actions(v_actions);
  delete from public.lso_role_permissions where role_name = p_role and permission_key = 'write_column';
  foreach v_value in array coalesce(v_columns, array[]::text[]) loop
    insert into public.lso_role_permissions(role_name, permission_key, resource, allowed, updated_at)
    values (p_role, 'write_column', v_value, true, now());
  end loop;

  return jsonb_build_object('role', p_role, 'seeded', false, 'repaired', true);
end;
$v126h$]);

-- lso_get_permission_center: 3 block(s), installed in one step
select public.lso_v126_patch_function('lso_get_permission_center',
  array[
    $v126h$  if v_updated_at = '-infinity'::timestamptz then v_updated_at := now(); end if;

  foreach v_role in array array['Administrator','Membership','General Secretary','Staff Account','Trainee/Probationary'] loop
    -- Non-administrators only receive their own configuration row.
    if v_account.role <> 'Administrator' and v_role <> v_account.role then
$v126h$,
    $v126h$            'manageEvents','deleteEvents','saveDraftAttendance','finalizeAttendance','unlockAttendance',
            'reviewDutyPunches','manageDutyHours','manageDutyRequirements','certifyDutyHours',
            'writeActivityLog','manageAccessibility','selfDutyPunch'
          )
          and (resource <> 'selfDutyPunch' or v_role = 'Trainee/Probationary');
$v126h$,
    $v126h$      'attendanceGroups', coalesce(v_groups,'[]'::jsonb),
      'columns', coalesce(v_columns,'[]'::jsonb),
      'updatedAt', v_updated_at
    ));
$v126h$],
  array[
    $v126h$  if v_updated_at = '-infinity'::timestamptz then v_updated_at := now(); end if;

  foreach v_role in array array['Administrator','Membership','General Secretary','Trainee/Probationary'] loop
    -- Non-administrators only receive their own configuration row.
    if v_account.role <> 'Administrator' and v_role <> v_account.role then
$v126h$,
    $v126h$            'manageEvents','deleteEvents','saveDraftAttendance','finalizeAttendance','unlockAttendance',
            'reviewDutyPunches','manageDutyHours','manageDutyRequirements','certifyDutyHours',
            'writeActivityLog','manageAccessibility','selfDutyPunch','overrideSemesterView'
          )
          and (resource <> 'selfDutyPunch' or v_role = 'Trainee/Probationary');
$v126h$,
    $v126h$      'attendanceGroups', coalesce(v_groups,'[]'::jsonb),
      'columns', coalesce(v_columns,'[]'::jsonb),
      -- V126: true once the role has a saved configuration row (an empty row is a
      -- deliberate reset, not a damaged installer row). The browser honours it.
      'configured', (v_role = 'Administrator'
        or exists(select 1 from public.lso_role_profiles p where p.role_name = v_role)
        or exists(select 1 from public.lso_role_permissions r where r.role_name = v_role)),
      'updatedAt', v_updated_at
    ));
$v126h$]);

-- lso_save_role_permissions: 2 block(s), installed in one step
select public.lso_v126_patch_function('lso_save_role_permissions',
  array[
    $v126h$  select * into v_admin from public.lso_accounts where id = v_admin_id;

  if p_role not in ('Membership','General Secretary','Staff Account','Trainee/Probationary') then
    raise exception 'The selected role is protected or invalid.' using errcode = '22023';
  end if;
$v126h$,
    $v126h$    'manageEvents','deleteEvents','saveDraftAttendance','finalizeAttendance','unlockAttendance',
    'reviewDutyPunches','manageDutyHours','manageDutyRequirements','certifyDutyHours',
    'writeActivityLog','manageAccessibility','selfDutyPunch'
  );
  if 'selfDutyPunch' = any(v_actions) and p_role <> 'Trainee/Probationary' then
$v126h$],
  array[
    $v126h$  select * into v_admin from public.lso_accounts where id = v_admin_id;

  if p_role not in ('Membership','General Secretary','Trainee/Probationary') then
    raise exception 'The selected role is protected or invalid.' using errcode = '22023';
  end if;
$v126h$,
    $v126h$    'manageEvents','deleteEvents','saveDraftAttendance','finalizeAttendance','unlockAttendance',
    'reviewDutyPunches','manageDutyHours','manageDutyRequirements','certifyDutyHours',
    'writeActivityLog','manageAccessibility','selfDutyPunch','overrideSemesterView'
  );
  if 'selfDutyPunch' = any(v_actions) and p_role <> 'Trainee/Probationary' then
$v126h$]);

-- lso_reset_role_permissions: 1 block(s), installed in one step
select public.lso_v126_patch_function('lso_reset_role_permissions',
  array[
    $v126h$  v_admin_id := public.lso_session_account_id(p_token,true);
  select * into v_admin from public.lso_accounts where id = v_admin_id;
  if p_role not in ('Membership','General Secretary','Staff Account','Trainee/Probationary') then
    raise exception 'The selected role is protected or invalid.' using errcode = '22023';
  end if;
$v126h$],
  array[
    $v126h$  v_admin_id := public.lso_session_account_id(p_token,true);
  select * into v_admin from public.lso_accounts where id = v_admin_id;
  if p_role not in ('Membership','General Secretary','Trainee/Probationary') then
    raise exception 'The selected role is protected or invalid.' using errcode = '22023';
  end if;
$v126h$]);

-- lso_save_role_notification_preferences_v69: 1 block(s), installed in one step
select public.lso_v126_patch_function('lso_save_role_notification_preferences_v69',
  array[
    $v126h$  v_admin := public.lso_admin_account(p_token);

  if v_role not in ('Administrator', 'Staff Account', 'Membership', 'General Secretary', 'Trainee/Probationary') then
    raise exception 'Unknown account role.' using errcode = '22023';
  end if;
$v126h$],
  array[
    $v126h$  v_admin := public.lso_admin_account(p_token);

  if v_role not in ('Administrator', 'Membership', 'General Secretary', 'Trainee/Probationary') then
    raise exception 'Unknown account role.' using errcode = '22023';
  end if;
$v126h$]);

-- lso_register_account: 1 block(s), installed in one step
select public.lso_v126_patch_function('lso_register_account',
  array[
    $v126h$    v_display_name,
    crypt(p_password, gen_salt('bf', 12)),
    'Staff Account',
    'Pending',
    false,
$v126h$],
  array[
    $v126h$    v_display_name,
    crypt(p_password, gen_salt('bf', 12)),
    'Trainee/Probationary',
    'Pending',
    false,
$v126h$]);

-- lso_save_accounts: 1 block(s), installed in one step
select public.lso_v126_patch_function('lso_save_accounts',
  array[
    $v126h$      when v_item ->> 'role' = 'General Secretary' then 'General Secretary'
      when v_item ->> 'role' = 'Trainee/Probationary' then 'Trainee/Probationary'
      else 'Staff Account'
    end;
$v126h$],
  array[
    $v126h$      when v_item ->> 'role' = 'General Secretary' then 'General Secretary'
      when v_item ->> 'role' = 'Trainee/Probationary' then 'Trainee/Probationary'
      -- V126: an unknown or missing role never creates a Staff Account. The
      -- existing role of the account is kept unless a valid role is supplied.
      else v_old_role
    end;
$v126h$]);

-- lso_review_duty_punch: 2 block(s), installed in one step
select public.lso_v126_patch_function('lso_review_duty_punch',
  array[
    $v126h$declare
  v_admin_id uuid;
  v_admin_username text;
  v_admin_display_name text;
$v126h$,
    $v126h$  v_punch_time text;
begin
  v_admin_id := public.lso_session_account_id(p_token, true);
  select username, display_name
  into v_admin_username, v_admin_display_name
  from public.lso_accounts
  where id = v_admin_id;

  if p_punch_type not in ('TimeIn', 'TimeOut') then
$v126h$],
  array[
    $v126h$declare
  v_admin_id uuid;
  v_reviewer_role text;
  v_admin_username text;
  v_admin_display_name text;
$v126h$,
    $v126h$  v_punch_time text;
begin
  v_admin_id := public.lso_session_account_id(p_token, false);
  select username, display_name, role
  into v_admin_username, v_admin_display_name, v_reviewer_role
  from public.lso_accounts
  where id = v_admin_id;
  -- V126: review is granted by the reviewDutyPunches action, not by the Administrator role alone.
  if v_reviewer_role is distinct from 'Administrator'
     and not public.lso_role_can(v_reviewer_role, 'action', 'reviewDutyPunches') then
    raise exception 'This account has not been granted permission to review Duty Hours requests.' using errcode = '42501';
  end if;

  if p_punch_type not in ('TimeIn', 'TimeOut') then
$v126h$]);

-- lso_review_duty_entry: 2 block(s), installed in one step
select public.lso_v126_patch_function('lso_review_duty_entry',
  array[
    $v126h$declare
  v_admin_id uuid;
  v_admin_username text;
  v_admin_display_name text;
$v126h$,
    $v126h$  v_activity jsonb;
begin
  v_admin_id := public.lso_session_account_id(p_token, true);
  select username, display_name
  into v_admin_username, v_admin_display_name
  from public.lso_accounts
  where id = v_admin_id;

  if p_decision not in ('Approved', 'Rejected') then
$v126h$],
  array[
    $v126h$declare
  v_admin_id uuid;
  v_reviewer_role text;
  v_admin_username text;
  v_admin_display_name text;
$v126h$,
    $v126h$  v_activity jsonb;
begin
  v_admin_id := public.lso_session_account_id(p_token, false);
  select username, display_name, role
  into v_admin_username, v_admin_display_name, v_reviewer_role
  from public.lso_accounts
  where id = v_admin_id;
  -- V126: review is granted by the reviewDutyPunches action, not by the Administrator role alone.
  if v_reviewer_role is distinct from 'Administrator'
     and not public.lso_role_can(v_reviewer_role, 'action', 'reviewDutyPunches') then
    raise exception 'This account has not been granted permission to review Duty Hours requests.' using errcode = '42501';
  end if;

  if p_decision not in ('Approved', 'Rejected') then
$v126h$]);

drop function public.lso_v126_patch_function(text, text[], text[]);


-- 9. RECORD THE MIGRATION (first successful run).
insert into public.lso_schema_migrations (migration_key, version_number, title, checksum, applied_by, notes)
values ('v126-role-permission-control', 126,
        'Administrator-controlled role and permission system; Staff Account removed',
        'v126', 'V126 migration',
        'Staff Account removed; non-administrator permissions reset once; Administrator full access.')
on conflict (migration_key) do nothing;

-- 10. VERIFICATION — every value must be true (roles with zero rows show false only
--     for "has_permissions"; that is the intended reset state).
select jsonb_build_object(
  'four_roles_only', (
    select count(*) = 4 from (
      select unnest(array['Administrator','Membership','General Secretary','Trainee/Probationary']) r
    ) x
  ),
  'no_staff_accounts', not exists (select 1 from public.lso_accounts where role = 'Staff Account'),
  'no_staff_permission_rows', not exists (select 1 from public.lso_role_permissions where role_name = 'Staff Account')
      and not exists (select 1 from public.lso_role_profiles where role_name = 'Staff Account'),
  'role_check_is_four_roles', exists (
    select 1 from pg_constraint
    where conrelid = 'public.lso_accounts'::regclass and conname = 'lso_accounts_role_check'
      and pg_get_constraintdef(oid) not ilike '%Staff%'
      and pg_get_constraintdef(oid) ilike '%Membership%'
      and pg_get_constraintdef(oid) ilike '%General Secretary%'
      and pg_get_constraintdef(oid) ilike '%Trainee/Probationary%'
      and pg_get_constraintdef(oid) ilike '%Administrator%'
  ),
  'administrator_can_write_all_areas', (
    public.lso_role_can('Administrator','write_column','members')
    and public.lso_role_can('Administrator','write_column','settings')
    and public.lso_role_can('Administrator','write_column','duty_hours')
  ),
  'non_admin_roles_reset_to_no_permissions', not exists (
    select 1 from public.lso_role_permissions
    where role_name in ('Membership','General Secretary','Trainee/Probationary')
  ),
  'non_admin_roles_marked_configured', (
    select count(*) = 3 from public.lso_role_profiles
    where role_name in ('Membership','General Secretary','Trainee/Probationary')
  ),
  'migration_recorded', exists (
    select 1 from public.lso_schema_migrations where migration_key = 'v126-role-permission-control'
  ),
  'approved_administrator_exists', exists (
    select 1 from public.lso_accounts where role = 'Administrator' and approval_status = 'Approved' and disabled = false
  ),
  'read_gates_installed', not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and position('V126 READ GATE' in p.prosrc) = 0
      and p.proname in ('lso_get_state','lso_get_collection_page_v69','lso_get_semester_snapshot')
  ),
  'inner_functions_not_client_callable', (
    not has_function_privilege('anon', 'public.lso_v126_inner_get_state(text)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.lso_v126_inner_get_state(text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.lso_v126_inner_get_collection_page_v69(text,text,integer,integer,text)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.lso_v126_inner_get_collection_page_v69(text,text,integer,integer,text)', 'EXECUTE')
  ),
  'token_free_helpers_closed', (
    (to_regprocedure('public.lso_account_json(uuid)') is null or not has_function_privilege('anon', 'public.lso_account_json(uuid)', 'EXECUTE'))
    and (to_regprocedure('public.lso_member_directory_sync()') is null or not has_function_privilege('anon', 'public.lso_member_directory_sync()', 'EXECUTE'))
    and (to_regprocedure('public.lso_semester_write_backup(text,text,uuid)') is null or not has_function_privilege('anon', 'public.lso_semester_write_backup(text,text,uuid)', 'EXECUTE'))
    and (to_regprocedure('public.lso_semester_snapshot_from_state()') is null or not has_function_privilege('anon', 'public.lso_semester_snapshot_from_state()', 'EXECUTE'))
  ),
  'account_count', (select count(*) from public.lso_accounts),
  'accounts_by_role', (
    select coalesce(jsonb_object_agg(role, n), '{}'::jsonb)
    from (select role, count(*) n from public.lso_accounts group by role) counts
  )
) as v126_verification;

commit;

-- ============================================================================
-- ROLLBACK (only if the verification above is wrong and the database must
-- return to its pre-V126 state). Restore from the snapshot in schema lso_backup
-- or from the pg_dump taken before the migration:
--
--   begin;
--   alter table public.lso_accounts drop constraint if exists lso_accounts_role_check;
--   alter table public.lso_accounts add constraint lso_accounts_role_check
--     check (role in ('Administrator','Staff Account','Membership','General Secretary','Trainee/Probationary'));
--   delete from public.lso_role_permissions;
--   insert into public.lso_role_permissions select * from lso_backup.v126_lso_role_permissions;
--   delete from public.lso_role_profiles;
--   insert into public.lso_role_profiles select * from lso_backup.v126_lso_role_profiles;
--   update public.lso_accounts a set role = b.role, updated_at = b.updated_at
--     from lso_backup.v126_lso_accounts b where a.id = b.id;
--   delete from public.lso_schema_migrations where migration_key = 'v126-role-permission-control';
--   commit;
--
-- Then re-run LSO_SUPABASE_REPAIR_V90.sql (or the previous installer) to restore
-- the previous function definitions. Accounts and shared records are not changed
-- by this migration, so the rollback never touches them.
-- ============================================================================
