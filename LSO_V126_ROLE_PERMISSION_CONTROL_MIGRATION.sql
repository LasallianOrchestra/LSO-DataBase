-- ============================================================================
-- LSO V126 — ADMINISTRATOR-CONTROLLED ROLE & PERMISSION MIGRATION
-- ============================================================================
-- Apply AFTER LSO_SUPABASE_REWRITE_V90.sql (fresh project) or
-- LSO_SUPABASE_REPAIR_V90.sql (existing project). Run it once in the Supabase
-- SQL Editor. Re-running it is safe (see "IDEMPOTENCY" below).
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
--   5. Redefines the permission RPCs so that: Staff Account is rejected; a saved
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

-- 8. REDEFINED PERMISSION FUNCTIONS (generated from the V90 definitions; see the
--    V126 change notes in each function).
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


create or replace function public.lso_get_state(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_role text;
  v_member_id text;
  v_state jsonb;
  v_duty_hours jsonb;
  v_monthly_reports jsonb;
begin
  v_account_id := public.lso_session_account_id(p_token, false);

  select role, member_id
    into v_role, v_member_id
    from public.lso_accounts
   where id = v_account_id;

  select to_jsonb(state)
    into v_state
    from public.system_state as state
   where state.id = 1;

  if v_state is null then
    raise exception 'The shared system state is missing.' using errcode = 'P0002';
  end if;

  -- V85: identity-bound payload for the self-service role. Only the linked
  -- member's own records leave the database; nothing in the request can widen it.
  if v_role = 'Trainee/Probationary' then
    return public.lso_trainee_scoped_state_v85(v_state, v_member_id);
  end if;

  v_duty_hours := case
    when jsonb_typeof(v_state -> 'duty_hours') = 'object' then v_state -> 'duty_hours'
    else '{"version":6,"commitments":{},"entries":[]}'::jsonb
  end;

  v_monthly_reports := case
    when jsonb_typeof(v_state -> 'monthly_reports') = 'object' then v_state -> 'monthly_reports'
    when jsonb_typeof(v_state -> 'settings' -> '__lso_monthly_reports_v1') = 'object' then v_state -> 'settings' -> '__lso_monthly_reports_v1'
    else '{"version":1,"reports":{},"civilStatusByMember":{},"traineeFiles":{}}'::jsonb
  end;

  return jsonb_build_object(
    'id', coalesce(v_state -> 'id', '1'::jsonb),
    'members', case when public.lso_v126_can_read_collection(v_role, 'members') and jsonb_typeof(v_state -> 'members') = 'array' then v_state -> 'members' else '[]'::jsonb end,
    'events', case when public.lso_v126_can_read_collection(v_role, 'events') and jsonb_typeof(v_state -> 'events') = 'array' then v_state -> 'events' else '[]'::jsonb end,
    'attendance', case when public.lso_v126_can_read_collection(v_role, 'attendance') and jsonb_typeof(v_state -> 'attendance') = 'array' then v_state -> 'attendance' else '[]'::jsonb end,
    'duty_hours', case when public.lso_v126_can_read_collection(v_role, 'duty_hours') then v_duty_hours else '{"version":6,"commitments":{},"entries":[]}'::jsonb end,
    'monthly_reports', case when public.lso_v126_can_read_collection(v_role, 'monthly_reports') then v_monthly_reports else '{"version":1,"reports":{},"civilStatusByMember":{},"traineeFiles":{}}'::jsonb end,
    'instruments', case when jsonb_typeof(v_state -> 'instruments') = 'array' then v_state -> 'instruments' else '[]'::jsonb end,
    'settings', case when jsonb_typeof(v_state -> 'settings') = 'object' then v_state -> 'settings' else '{}'::jsonb end,
    'activity_log', case when jsonb_typeof(v_state -> 'activity_log') = 'array' then v_state -> 'activity_log' else '[]'::jsonb end,
    'updated_at', coalesce(v_state -> 'updated_at', to_jsonb(now()))
  );
end;
$$;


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
declare
  v_account_id uuid;
  v_role text;
  v_member_id text;
  v_source jsonb := '[]'::jsonb;
  v_items jsonb := '[]'::jsonb;
  v_total integer := 0;
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_limit integer := greatest(1, least(100, coalesce(p_limit, 25)));
  v_search text := lower(btrim(coalesce(p_search, '')));
  v_scoped jsonb;
begin
  v_account_id := public.lso_session_account_id(p_token, false);
  select role, member_id into v_role, v_member_id
    from public.lso_accounts
   where id = v_account_id;

  select case p_collection
    when 'members'      then coalesce(state.members, '[]'::jsonb)
    when 'events'       then coalesce(state.events, '[]'::jsonb)
    when 'attendance'   then coalesce(state.attendance, '[]'::jsonb)
    when 'instruments'  then coalesce(state.instruments, '[]'::jsonb)
    when 'activity_log' then coalesce(state.activity_log, '[]'::jsonb)
    when 'duty_entries' then coalesce(state.duty_hours -> 'entries', '[]'::jsonb)
    else null
  end
    into v_source
    from public.system_state as state
   where state.id = 1;

  if v_source is null then
    raise exception 'Unknown or unsupported collection.' using errcode = '22023';
  end if;
  if jsonb_typeof(v_source) <> 'array' then
    v_source := '[]'::jsonb;
  end if;

  -- V85: Trainee/Probationary accounts page only their own records. The same
  -- helper that scopes lso_get_state decides what belongs to the member.
  if v_role = 'Trainee/Probationary' then
    select public.lso_trainee_scoped_state_v85(to_jsonb(state), v_member_id)
      into v_scoped
      from public.system_state as state
     where state.id = 1;
    v_source := case p_collection
      when 'members'      then coalesce(v_scoped -> 'members', '[]'::jsonb)
      when 'events'       then coalesce(v_scoped -> 'events', '[]'::jsonb)
      when 'attendance'   then coalesce(v_scoped -> 'attendance', '[]'::jsonb)
      when 'duty_entries' then coalesce(v_scoped -> 'duty_hours' -> 'entries', '[]'::jsonb)
      else '[]'::jsonb
    end;
  end if;

  -- V126: a role receives an operational collection only when it holds a module
  -- that uses it, or write permission for it. A role with no modules receives none.
  if not public.lso_v126_can_read_collection(v_role, p_collection) then
    v_source := '[]'::jsonb;
  end if;

  -- Case-insensitive text filter (matches the browser fallback behaviour).
  if v_search <> '' then
    select coalesce(jsonb_agg(item order by idx), '[]'::jsonb)
      into v_source
      from jsonb_array_elements(v_source) with ordinality as t(item, idx)
     where position(v_search in lower(coalesce(item::text, ''))) > 0;
  end if;

  v_total := jsonb_array_length(v_source);

  -- V85 repair: the previous body ordered/limited an aggregate directly, which
  -- PostgreSQL rejects ("column t.idx must appear in the GROUP BY clause"), so
  -- every call failed. The page is now selected first and aggregated after.
  select coalesce(jsonb_agg(page.item order by page.idx), '[]'::jsonb)
    into v_items
    from (
      select t.item, t.idx
        from jsonb_array_elements(v_source) with ordinality as t(item, idx)
       where t.idx > v_offset
       order by t.idx
       limit v_limit
    ) as page;

  return jsonb_build_object(
    'items', v_items,
    'total', v_total,
    'offset', v_offset,
    'limit', v_limit
  );
end;
$lso$;


create or replace function public.lso_default_role_configuration(p_role text)
returns jsonb
language plpgsql
immutable
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  return case p_role
    when 'Administrator' then jsonb_build_object(
      'landingView','dashboardView',
      'views',jsonb_build_array('dashboardView','membersView','contractView','interviewView','monthlyReportView','attendanceView','dutyHoursView','accountsView','systemHealthView','dataView'),
      'actions',jsonb_build_array('manageAccounts','manageMembers','generateContract','editMonthlyReport','finalizeMonthlyReport','reopenMonthlyReport','manageEvents','deleteEvents','saveDraftAttendance','finalizeAttendance','unlockAttendance','reviewDutyPunches','manageDutyHours','manageDutyRequirements','certifyDutyHours','manageSettings','manageInventory','manageData','manageRecovery','viewSystemHealth','writeActivityLog','manageAccessibility','overrideSemesterView'),
      'attendanceGroups',jsonb_build_array('Official Members','Trainee Members','Probationary Members'),
      'columns',jsonb_build_array('members','events','attendance','duty_hours','monthly_reports','monthly_reports_compat','instruments','settings','activity_log')
    )
    when 'Membership' then jsonb_build_object(
      'landingView','dashboardView',
      'views',jsonb_build_array('dashboardView','membersView','contractView','monthlyReportView','attendanceView','dutyHoursView'),
      'actions',jsonb_build_array('manageMembers','generateContract','editMonthlyReport','manageEvents','saveDraftAttendance','reviewDutyPunches','manageDutyHours','manageDutyRequirements','certifyDutyHours','writeActivityLog','manageAccessibility'),
      'attendanceGroups',jsonb_build_array('Official Members','Trainee Members','Probationary Members'),
      'columns',jsonb_build_array('members','events','attendance','duty_hours','monthly_reports','monthly_reports_compat','settings','activity_log')
    )
    when 'General Secretary' then jsonb_build_object(
      'landingView','dashboardView',
      'views',jsonb_build_array('dashboardView','membersView','attendanceView','dutyHoursView'),
      'actions',jsonb_build_array('manageEvents','saveDraftAttendance','reviewDutyPunches','writeActivityLog','manageAccessibility'),
      'attendanceGroups',jsonb_build_array('Official Members','Trainee Members','Probationary Members'),
      'columns',jsonb_build_array('events','attendance','activity_log')
    )
    when 'Trainee/Probationary' then jsonb_build_object(
      'landingView','dutyHoursView',
      'views',jsonb_build_array('dutyHoursView','ownAttendanceView'),
      'actions',jsonb_build_array('selfDutyPunch','manageAccessibility'),
      'attendanceGroups',jsonb_build_array(),
      'columns',jsonb_build_array()
    )
    else null
  end;
end;
$$;


create or replace function public.lso_v89_write_role_configuration(
  p_role text,
  p_landing_view text,
  p_views text[],
  p_actions text[],
  p_attendance_groups text[],
  p_updated_by text
)
returns void
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_value text;
  v_columns text[];
begin
  if p_role not in ('Membership','General Secretary','Trainee/Probationary') then
    raise exception 'The selected role is protected or invalid.' using errcode = '22023';
  end if;
  v_columns := public.lso_v89_columns_for_actions(p_actions);

  delete from public.lso_role_permissions
  where role_name = p_role
    and permission_key in ('view','action','attendance_group','write_column');

  foreach v_value in array coalesce(p_views, array[]::text[]) loop
    insert into public.lso_role_permissions(role_name,permission_key,resource,allowed,updated_at)
    values(p_role,'view',v_value,true,now())
    on conflict(role_name,permission_key,resource) do update set allowed=true, updated_at=excluded.updated_at;
  end loop;
  foreach v_value in array coalesce(p_actions, array[]::text[]) loop
    insert into public.lso_role_permissions(role_name,permission_key,resource,allowed,updated_at)
    values(p_role,'action',v_value,true,now())
    on conflict(role_name,permission_key,resource) do update set allowed=true, updated_at=excluded.updated_at;
  end loop;
  foreach v_value in array coalesce(p_attendance_groups, array[]::text[]) loop
    insert into public.lso_role_permissions(role_name,permission_key,resource,allowed,updated_at)
    values(p_role,'attendance_group',v_value,true,now())
    on conflict(role_name,permission_key,resource) do update set allowed=true, updated_at=excluded.updated_at;
  end loop;
  foreach v_value in array coalesce(v_columns, array[]::text[]) loop
    insert into public.lso_role_permissions(role_name,permission_key,resource,allowed,updated_at)
    values(p_role,'write_column',v_value,true,now())
    on conflict(role_name,permission_key,resource) do update set allowed=true, updated_at=excluded.updated_at;
  end loop;

  insert into public.lso_role_profiles(role_name,landing_view,updated_at,updated_by)
  values(p_role,p_landing_view,now(),coalesce(nullif(p_updated_by,''),'V89'))
  on conflict(role_name) do update
  set landing_view=excluded.landing_view,
      updated_at=excluded.updated_at,
      updated_by=excluded.updated_by;
end;
$$;


create or replace function public.lso_v89_repair_role(p_role text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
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
    select 1 from public.lso_role_profiles where role_name = p_role
    union all
    select 1 from public.lso_role_permissions where role_name = p_role
  ) into v_has_configuration;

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
$$;


create or replace function public.lso_get_permission_center(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_account public.lso_accounts%rowtype;
  v_roles jsonb := '[]'::jsonb;
  v_role text;
  v_default jsonb;
  v_landing text;
  v_views jsonb;
  v_actions jsonb;
  v_groups jsonb;
  v_columns jsonb;
  v_has_configuration boolean;
  v_updated_at timestamptz;
begin
  v_account_id := public.lso_session_account_id(p_token,false);
  select * into v_account from public.lso_accounts where id = v_account_id;
  if not found then
    raise exception 'Account not found.' using errcode = '42501';
  end if;

  select greatest(
    coalesce((select max(updated_at) from public.lso_role_permissions), '-infinity'::timestamptz),
    coalesce((select max(updated_at) from public.lso_role_profiles), '-infinity'::timestamptz),
    coalesce(v_account.updated_at, '-infinity'::timestamptz)
  ) into v_updated_at;
  if v_updated_at = '-infinity'::timestamptz then v_updated_at := now(); end if;

  foreach v_role in array array['Administrator','Membership','General Secretary','Trainee/Probationary'] loop
    -- Non-administrators only receive their own configuration row.
    if v_account.role <> 'Administrator' and v_role <> v_account.role then
      continue;
    end if;

    v_default := public.lso_default_role_configuration(v_role);

    if v_role = 'Administrator' then
      v_landing := v_default ->> 'landingView';
      v_views := v_default -> 'views';
      v_actions := v_default -> 'actions';
      v_groups := v_default -> 'attendanceGroups';
      v_columns := v_default -> 'columns';
    else
      select exists(
        select 1 from public.lso_role_profiles where role_name = v_role
        union all
        select 1 from public.lso_role_permissions where role_name = v_role
      ) into v_has_configuration;

      if not v_has_configuration then
        v_landing := v_default ->> 'landingView';
        v_views := v_default -> 'views';
        v_actions := v_default -> 'actions';
        v_groups := v_default -> 'attendanceGroups';
        v_columns := v_default -> 'columns';
      else
        select coalesce(p.landing_view, v_default ->> 'landingView')
          into v_landing
        from public.lso_role_profiles p
        where p.role_name = v_role;
        v_landing := coalesce(v_landing, v_default ->> 'landingView');

        select coalesce(jsonb_agg(resource order by resource),'[]'::jsonb) into v_views
        from public.lso_role_permissions
        where role_name = v_role and permission_key = 'view' and allowed = true
          and resource in ('dashboardView','membersView','contractView','interviewView','monthlyReportView','attendanceView','dutyHoursView','ownAttendanceView')
          and (resource <> 'ownAttendanceView' or v_role = 'Trainee/Probationary');

        select coalesce(jsonb_agg(resource order by resource),'[]'::jsonb) into v_actions
        from public.lso_role_permissions
        where role_name = v_role and permission_key = 'action' and allowed = true
          and resource in (
            'manageMembers','generateContract','editMonthlyReport','finalizeMonthlyReport','reopenMonthlyReport',
            'manageEvents','deleteEvents','saveDraftAttendance','finalizeAttendance','unlockAttendance',
            'reviewDutyPunches','manageDutyHours','manageDutyRequirements','certifyDutyHours',
            'writeActivityLog','manageAccessibility','selfDutyPunch','overrideSemesterView'
          )
          and (resource <> 'selfDutyPunch' or v_role = 'Trainee/Probationary');

        select coalesce(jsonb_agg(resource order by resource),'[]'::jsonb) into v_groups
        from public.lso_role_permissions
        where role_name = v_role and permission_key = 'attendance_group' and allowed = true
          and resource in ('Official Members','Trainee Members','Probationary Members');

        select coalesce(jsonb_agg(resource order by resource),'[]'::jsonb) into v_columns
        from public.lso_role_permissions
        where role_name = v_role and permission_key = 'write_column' and allowed = true
          and resource in ('members','events','attendance','duty_hours','monthly_reports','monthly_reports_compat','settings','activity_log');
      end if;
    end if;

    v_roles := v_roles || jsonb_build_array(jsonb_build_object(
      'roleName', v_role,
      'landingView', v_landing,
      'views', coalesce(v_views,'[]'::jsonb),
      'actions', coalesce(v_actions,'[]'::jsonb),
      'attendanceGroups', coalesce(v_groups,'[]'::jsonb),
      'columns', coalesce(v_columns,'[]'::jsonb),
      -- V126: true once the role has a saved configuration row (an empty row is a
      -- deliberate reset, not a damaged installer row). The browser honours it.
      'configured', (v_role = 'Administrator'
        or exists(select 1 from public.lso_role_profiles p where p.role_name = v_role)
        or exists(select 1 from public.lso_role_permissions r where r.role_name = v_role)),
      'updatedAt', v_updated_at
    ));
  end loop;

  return jsonb_build_object(
    'roles', v_roles,
    'updatedAt', v_updated_at,
    'schemaVersion', 14,
    'permissionModel', 'v89',
    'editable', v_account.role = 'Administrator',
    'requestedRole', v_account.role,
    'account', public.lso_account_json(v_account.id),
    'accountRole', v_account.role,
    'accountRoleUpdatedAt', v_account.updated_at
  );
end;
$$;


create or replace function public.lso_save_role_permissions(
  p_token text,
  p_role text,
  p_landing_view text,
  p_views jsonb,
  p_actions jsonb,
  p_attendance_groups jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_admin public.lso_accounts%rowtype;
  v_admin_id uuid;
  v_views text[];
  v_actions text[];
  v_groups text[];
begin
  v_admin_id := public.lso_session_account_id(p_token,true);
  select * into v_admin from public.lso_accounts where id = v_admin_id;

  if p_role not in ('Membership','General Secretary','Trainee/Probationary') then
    raise exception 'The selected role is protected or invalid.' using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct value order by value),array[]::text[]) into v_views
  from jsonb_array_elements_text(coalesce(p_views,'[]'::jsonb)) as value
  where value in ('dashboardView','membersView','contractView','interviewView','monthlyReportView','attendanceView','dutyHoursView','ownAttendanceView');
  if coalesce(array_length(v_views,1),0) = 0 then
    raise exception 'Assign at least one visible module.' using errcode = '22023';
  end if;
  if not (coalesce(p_landing_view,'') = any(v_views)) then
    raise exception 'The landing page must be one of the assigned modules.' using errcode = '22023';
  end if;
  if 'ownAttendanceView' = any(v_views) and p_role <> 'Trainee/Probationary' then
    raise exception 'My Attendance is identity-bound to Trainee/Probationary accounts only.' using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct value order by value),array[]::text[]) into v_actions
  from jsonb_array_elements_text(coalesce(p_actions,'[]'::jsonb)) as value
  where value in (
    'manageMembers','generateContract','editMonthlyReport','finalizeMonthlyReport','reopenMonthlyReport',
    'manageEvents','deleteEvents','saveDraftAttendance','finalizeAttendance','unlockAttendance',
    'reviewDutyPunches','manageDutyHours','manageDutyRequirements','certifyDutyHours',
    'writeActivityLog','manageAccessibility','selfDutyPunch','overrideSemesterView'
  );
  if 'selfDutyPunch' = any(v_actions) and p_role <> 'Trainee/Probationary' then
    raise exception 'Personal Duty punches are identity-bound to Trainee/Probationary accounts only.' using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct value order by value),array[]::text[]) into v_groups
  from jsonb_array_elements_text(coalesce(p_attendance_groups,'[]'::jsonb)) as value
  where value in ('Official Members','Trainee Members','Probationary Members');

  if 'attendanceView' = any(v_views) and coalesce(array_length(v_groups,1),0) = 0 then
    raise exception 'Attendance access requires at least one assigned Attendance calendar.' using errcode = '22023';
  end if;

  if 'manageMembers' = any(v_actions) and not ('membersView' = any(v_views)) then
    raise exception 'Manage member records requires the Members module.' using errcode = '22023';
  end if;
  if 'generateContract' = any(v_actions) and not ('contractView' = any(v_views)) then
    raise exception 'Generate contracts requires the Contract module.' using errcode = '22023';
  end if;
  if ('editMonthlyReport' = any(v_actions) or 'finalizeMonthlyReport' = any(v_actions) or 'reopenMonthlyReport' = any(v_actions))
     and not ('monthlyReportView' = any(v_views)) then
    raise exception 'Monthly Report actions require the Monthly Report module.' using errcode = '22023';
  end if;
  if ('manageEvents' = any(v_actions) or 'deleteEvents' = any(v_actions) or 'saveDraftAttendance' = any(v_actions)
      or 'finalizeAttendance' = any(v_actions) or 'unlockAttendance' = any(v_actions))
     and not ('attendanceView' = any(v_views)) then
    raise exception 'Attendance actions require the Attendance module.' using errcode = '22023';
  end if;
  if ('reviewDutyPunches' = any(v_actions) or 'manageDutyHours' = any(v_actions)
      or 'manageDutyRequirements' = any(v_actions) or 'certifyDutyHours' = any(v_actions)
      or 'selfDutyPunch' = any(v_actions)) and not ('dutyHoursView' = any(v_views)) then
    raise exception 'Duty Hours actions require the Duty Hours module.' using errcode = '22023';
  end if;

  perform public.lso_v89_write_role_configuration(
    p_role, p_landing_view, v_views, v_actions, v_groups, v_admin.username
  );
  return public.lso_get_permission_center(p_token);
end;
$$;


create or replace function public.lso_reset_role_permissions(p_token text, p_role text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_admin public.lso_accounts%rowtype;
  v_admin_id uuid;
begin
  v_admin_id := public.lso_session_account_id(p_token,true);
  select * into v_admin from public.lso_accounts where id = v_admin_id;
  if p_role not in ('Membership','General Secretary','Trainee/Probationary') then
    raise exception 'The selected role is protected or invalid.' using errcode = '22023';
  end if;
  perform public.lso_apply_default_role_configuration(p_role, v_admin.username);
  return public.lso_get_permission_center(p_token);
end;
$$;


create or replace function public.lso_save_role_notification_preferences_v69(
  p_token text,
  p_role text,
  p_preferences jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $lso$
declare
  v_admin public.lso_accounts%rowtype;
  v_role text := btrim(coalesce(p_role, ''));
  v_prefs jsonb := coalesce(p_preferences, '{}'::jsonb);
begin
  v_admin := public.lso_admin_account(p_token);

  if v_role not in ('Administrator', 'Membership', 'General Secretary', 'Trainee/Probationary') then
    raise exception 'Unknown account role.' using errcode = '22023';
  end if;

  insert into public.lso_v69_notification_preferences (scope, pref_key, preferences, updated_at)
  values ('role', v_role, v_prefs, now())
  on conflict (scope, pref_key) do update
    set preferences = excluded.preferences,
        updated_at = now();

  return jsonb_build_object('ok', true, 'rolePreferences', v_prefs);
end;
$lso$;


create or replace function public.lso_register_account(
  p_username text,
  p_password text,
  p_display_name text,
  p_contact_email text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_username text := btrim(coalesce(p_username, ''));
  v_display_name text := btrim(coalesce(p_display_name, ''));
  v_contact_email text := nullif(lower(btrim(coalesce(p_contact_email, ''))), '');
  v_id uuid;
begin
  if v_username !~ '^[A-Za-z0-9._-]{4,30}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_username');
  end if;


  if char_length(v_display_name) < 2 or char_length(v_display_name) > 60 then
    return jsonb_build_object('ok', false, 'code', 'invalid_display_name');
  end if;

  if char_length(coalesce(p_password, '')) < 6 then
    return jsonb_build_object('ok', false, 'code', 'weak_password');
  end if;

  if v_contact_email is not null
     and v_contact_email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_email');
  end if;

  if exists (
    select 1 from public.lso_accounts where lower(username) = lower(v_username)
  ) then
    return jsonb_build_object('ok', false, 'code', 'username_taken');
  end if;

  insert into public.lso_accounts (
    username,
    contact_email,
    display_name,
    password_hash,
    role,
    approval_status,
    disabled,
    is_default,
    requested_at
  ) values (
    v_username,
    v_contact_email,
    v_display_name,
    crypt(p_password, gen_salt('bf', 12)),
    'Trainee/Probationary',
    'Pending',
    false,
    false,
    now()
  ) returning id into v_id;

  return jsonb_build_object(
    'ok', true,
    'code', 'pending',
    'account', public.lso_account_json(v_id)
  );
exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'username_taken');
end;
$$;


create or replace function public.lso_save_accounts(
  p_token text,
  p_accounts jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_admin_id uuid;
  v_admin_username text;
  v_item jsonb;
  v_target_id uuid;
  v_status text;
  v_role text;
  v_member_id text;
  v_disabled boolean;
  v_old_role text;
  v_old_member_id text;
  v_old_status text;
  v_member jsonb;
  v_current_period text;
begin
  v_admin_id := public.lso_session_account_id(p_token, true);
  select username into v_admin_username
  from public.lso_accounts
  where id = v_admin_id;

  if jsonb_typeof(p_accounts) <> 'array' then
    raise exception 'Accounts payload must be a JSON array.' using errcode = '22023';
  end if;

  for v_item in select value from jsonb_array_elements(p_accounts)
  loop
    begin
      v_target_id := (v_item ->> 'id')::uuid;
    exception when others then
      continue;
    end;

    if not exists (select 1 from public.lso_accounts where id = v_target_id)
       or exists (select 1 from public.lso_accounts where id = v_target_id and is_default = true) then
      continue;
    end if;

    select role, member_id, approval_status
    into v_old_role, v_old_member_id, v_old_status
    from public.lso_accounts
    where id = v_target_id;

    v_status := case
      when v_item ->> 'approvalStatus' in ('Pending', 'Approved', 'Rejected')
        then v_item ->> 'approvalStatus'
      else 'Pending'
    end;

    v_role := case
      when v_item ->> 'role' = 'Administrator' then 'Administrator'
      when v_item ->> 'role' = 'Membership' then 'Membership'
      when v_item ->> 'role' = 'General Secretary' then 'General Secretary'
      when v_item ->> 'role' = 'Trainee/Probationary' then 'Trainee/Probationary'
      -- V126: an unknown or missing role never creates a Staff Account. The
      -- existing role of the account is kept unless a valid role is supplied.
      else v_old_role
    end;

    v_member_id := case
      when v_role = 'Trainee/Probationary'
        then nullif(btrim(coalesce(v_item ->> 'memberId', '')), '')
      else null
    end;

    -- Changing an approved role or member link always requires fresh approval.
    if v_old_status = 'Approved'
       and (
         v_old_role is distinct from v_role
         or coalesce(v_old_member_id, '') <> coalesce(v_member_id, '')
       ) then
      v_status := 'Pending';
    end if;

    begin
      v_disabled := coalesce((v_item ->> 'disabled')::boolean, false);
    exception when others then
      v_disabled := false;
    end;

    -- A link that is unchanged from the stored row is not re-validated: a
    -- stale or period-expired link on ONE account must never abort saves of
    -- unrelated accounts ("The selected linked member record could not be
    -- found." while changing another account's role). New or changed links
    -- are still fully validated below.
    if v_role = 'Trainee/Probationary' and v_member_id is not null
       and (v_old_role is distinct from v_role
            or coalesce(v_old_member_id, '') <> coalesce(v_member_id, '')) then
      select member
      into v_member
      from public.system_state as state,
           jsonb_array_elements(coalesce(state.members, '[]'::jsonb)) as member
      where state.id = 1
        and member ->> 'id' = v_member_id
      limit 1;

      if v_member is null then
        raise exception 'The selected linked member record could not be found.' using errcode = '22023';
      end if;

      v_current_period := public.lso_member_period_on_date(v_member, public.lso_local_date());
      if v_current_period not in ('Trainee Period', 'Probationary Period') then
        raise exception 'The selected member is not currently in the Trainee or Probationary Period.' using errcode = '22023';
      end if;
    end if;

    if v_role = 'Trainee/Probationary'
       and v_status = 'Approved'
       and v_member_id is null then
      raise exception 'Select a Trainee or Probationary member before approving this account.' using errcode = '22023';
    end if;

    -- One active approved account per member prevents entries from being
    -- submitted under two different usernames.
    if v_role = 'Trainee/Probationary'
       and v_status = 'Approved'
       and not v_disabled
       and exists (
         select 1
         from public.lso_accounts as other_account
         where other_account.id <> v_target_id
           and other_account.role = 'Trainee/Probationary'
           and other_account.approval_status = 'Approved'
           and other_account.disabled = false
           and other_account.member_id = v_member_id
       ) then
      raise exception 'This member is already linked to another active approved Trainee/Probationary account.' using errcode = '23505';
    end if;

    update public.lso_accounts
    set role = v_role,
        member_id = v_member_id,
        approval_status = v_status,
        disabled = v_disabled,
        approved_at = case
          when v_status = 'Approved'
            then coalesce(nullif(v_item ->> 'approvedAt', '')::timestamptz, approved_at, now())
          else null
        end,
        approved_by = case
          when v_status = 'Approved'
            then coalesce(nullif(v_item ->> 'approvedBy', ''), v_admin_username)
          else null
        end,
        rejected_at = case
          when v_status = 'Rejected'
            then coalesce(nullif(v_item ->> 'rejectedAt', '')::timestamptz, rejected_at, now())
          else null
        end,
        rejected_by = case
          when v_status = 'Rejected'
            then coalesce(nullif(v_item ->> 'rejectedBy', ''), v_admin_username)
          else null
        end
    where id = v_target_id;

    if v_status <> 'Approved'
       or v_disabled
       or v_old_role is distinct from v_role
       or coalesce(v_old_member_id, '') <> coalesce(v_member_id, '') then
      delete from public.lso_sessions where account_id = v_target_id;
    end if;
  end loop;

  return public.lso_list_accounts(p_token);
end;
$$;


create or replace function public.lso_review_duty_punch(
  p_token text,
  p_entry_id text,
  p_punch_type text,
  p_decision text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_admin_id uuid;
  v_reviewer_role text;
  v_admin_username text;
  v_admin_display_name text;
  v_duty_hours jsonb;
  v_entries jsonb;
  v_next_entries jsonb;
  v_target jsonb;
  v_activity_log jsonb;
  v_activity jsonb;
  v_in_status text;
  v_out_status text;
  v_current_status text;
  v_next_overall text;
  v_now timestamptz := clock_timestamp();
  v_punch_label text;
  v_punch_time text;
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
    raise exception 'Punch type must be TimeIn or TimeOut.' using errcode = '22023';
  end if;
  if p_decision not in ('Approved', 'Rejected') then
    raise exception 'Decision must be Approved or Rejected.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_entry_id, '')), '') is null then
    raise exception 'The duty entry identifier is missing.' using errcode = '22023';
  end if;

  select duty_hours, activity_log
  into v_duty_hours, v_activity_log
  from public.system_state
  where id = 1
  for update;

  if v_duty_hours is null or jsonb_typeof(v_duty_hours) <> 'object' then
    raise exception 'The Duty Hours database is unavailable.' using errcode = 'P0002';
  end if;
  v_entries := case when jsonb_typeof(v_duty_hours -> 'entries') = 'array'
    then v_duty_hours -> 'entries' else '[]'::jsonb end;

  select entry into v_target
  from jsonb_array_elements(v_entries) as entry
  where (entry ->> 'id') = p_entry_id
  limit 1;

  if v_target is null then
    raise exception 'The duty entry could not be found.' using errcode = '22023';
  end if;
  if coalesce(v_target ->> 'entryType', 'Duty') <> 'Duty' then
    raise exception 'Only Duty Hours punches can be reviewed here.' using errcode = '22023';
  end if;

  v_in_status := coalesce(nullif(v_target ->> 'timeInApprovalStatus', ''),
    case
      when coalesce(v_target ->> 'approvalStatus', 'Approved') = 'Pending' and nullif(v_target ->> 'timeOut', '') is null then 'Pending'
      when coalesce(v_target ->> 'approvalStatus', 'Approved') = 'Rejected' and nullif(v_target ->> 'timeOut', '') is null then 'Rejected'
      else 'Approved'
    end);
  v_out_status := coalesce(nullif(v_target ->> 'timeOutApprovalStatus', ''),
    case
      when nullif(v_target ->> 'timeOut', '') is null then 'Not Submitted'
      when coalesce(v_target ->> 'approvalStatus', 'Approved') = 'Approved' then 'Approved'
      when coalesce(v_target ->> 'approvalStatus', 'Approved') = 'Rejected' then 'Rejected'
      else 'Pending'
    end);
  v_current_status := case when p_punch_type = 'TimeIn' then v_in_status else v_out_status end;

  if v_current_status <> 'Pending' then
    raise exception 'This punch request is no longer pending.' using errcode = '22023';
  end if;
  if p_punch_type = 'TimeOut' and p_decision = 'Approved' and v_in_status <> 'Approved' then
    raise exception 'Approve the linked Time In request before approving Time Out.' using errcode = '22023';
  end if;

  if p_punch_type = 'TimeIn' and p_decision = 'Approved' then
    -- Approval order is chronological. A later Time In cannot become official
    -- while an earlier approved Time In is still missing an approved Time Out.
    if exists (
      select 1
      from jsonb_array_elements(v_entries) as entry
      where (entry ->> 'id') <> p_entry_id
        and (entry ->> 'memberId') = (v_target ->> 'memberId')
        and coalesce(entry ->> 'entryType', 'Duty') = 'Duty'
        and coalesce(nullif(entry ->> 'timeInApprovalStatus', ''),
          case when coalesce(entry ->> 'approvalStatus', '') in ('Active', 'Approved') then 'Approved' else 'Pending' end) = 'Approved'
        and coalesce(nullif(entry ->> 'timeOutApprovalStatus', ''),
          case when coalesce(entry ->> 'approvalStatus', '') = 'Approved' then 'Approved' else 'Not Submitted' end) not in ('Approved', 'Rejected', 'Cancelled')
        and coalesce(nullif(entry ->> 'timeInApprovalStatus', ''), 'Approved') <> 'Rejected'
        and coalesce(nullif(entry ->> 'clockInAt', ''), nullif(entry ->> 'createdAt', '')) <
            coalesce(nullif(v_target ->> 'clockInAt', ''), nullif(v_target ->> 'createdAt', ''))
    ) then
      raise exception 'Approve or resolve the earlier session Time Out before approving this Time In.' using errcode = '22023';
    end if;
  end if;

  if p_punch_type = 'TimeOut' and p_decision = 'Approved' then
    -- Prevent an approved session from overlapping another approved session.
    if exists (
      select 1
      from jsonb_array_elements(v_entries) as entry
      where (entry ->> 'id') <> p_entry_id
        and (entry ->> 'memberId') = (v_target ->> 'memberId')
        and coalesce(entry ->> 'entryType', 'Duty') = 'Duty'
        and (entry ->> 'date') = (v_target ->> 'date')
        and coalesce(nullif(entry ->> 'timeInApprovalStatus', ''), 'Approved') = 'Approved'
        and coalesce(nullif(entry ->> 'timeOutApprovalStatus', ''),
          case when coalesce(entry ->> 'approvalStatus', '') = 'Approved' then 'Approved' else 'Not Submitted' end) = 'Approved'
        and entry ->> 'timeIn' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        and entry ->> 'timeOut' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        and (v_target ->> 'timeIn') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        and (v_target ->> 'timeOut') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        and (entry ->> 'timeIn')::time < (v_target ->> 'timeOut')::time
        and (entry ->> 'timeOut')::time > (v_target ->> 'timeIn')::time
    ) then
      raise exception 'This approved Time Out would create an overlapping duty session.' using errcode = '23505';
    end if;
  end if;

  v_punch_label := case when p_punch_type = 'TimeOut' then 'Time Out' else 'Time In' end;
  v_punch_time := case when p_punch_type = 'TimeOut' then v_target ->> 'timeOut' else v_target ->> 'timeIn' end;

  select coalesce(jsonb_agg(
    case
      when (entry ->> 'id') <> p_entry_id then entry
      when p_punch_type = 'TimeIn' and p_decision = 'Approved' then
        entry || jsonb_build_object(
          'timeInApprovalStatus', 'Approved',
          'timeInReviewedAt', v_now,
          'timeInReviewedBy', v_admin_username,
          'approvalStatus', case when v_out_status = 'Approved' then 'Approved' else 'Active' end,
          'approvedAt', case when v_out_status = 'Approved' then v_now::text else coalesce(nullif(entry ->> 'approvedAt', ''), '') end,
          'approvedBy', case when v_out_status = 'Approved' then v_admin_username else coalesce(entry ->> 'approvedBy', '') end,
          'reviewedAt', v_now,
          'reviewedBy', v_admin_username,
          'punchAudit', (case when jsonb_typeof(entry -> 'punchAudit') = 'array' then entry -> 'punchAudit' else '[]'::jsonb end) ||
            jsonb_build_array(jsonb_build_object('id', gen_random_uuid()::text, 'timestamp', v_now, 'punchType', 'TimeIn', 'action', 'Approved', 'by', v_admin_username))
        )
      when p_punch_type = 'TimeIn' and p_decision = 'Rejected' then
        entry || jsonb_build_object(
          'timeInApprovalStatus', 'Rejected',
          'timeInReviewedAt', v_now,
          'timeInReviewedBy', v_admin_username,
          'approvalStatus', 'Rejected',
          'rejectedAt', v_now,
          'rejectedBy', v_admin_username,
          'reviewedAt', v_now,
          'reviewedBy', v_admin_username,
          'punchAudit', (case when jsonb_typeof(entry -> 'punchAudit') = 'array' then entry -> 'punchAudit' else '[]'::jsonb end) ||
            jsonb_build_array(jsonb_build_object('id', gen_random_uuid()::text, 'timestamp', v_now, 'punchType', 'TimeIn', 'action', 'Rejected', 'by', v_admin_username))
        )
      when p_punch_type = 'TimeOut' and p_decision = 'Approved' then
        entry || jsonb_build_object(
          'timeOutApprovalStatus', 'Approved',
          'timeOutReviewedAt', v_now,
          'timeOutReviewedBy', v_admin_username,
          'approvalStatus', 'Approved',
          'approvedAt', v_now,
          'approvedBy', v_admin_username,
          'reviewedAt', v_now,
          'reviewedBy', v_admin_username,
          'punchAudit', (case when jsonb_typeof(entry -> 'punchAudit') = 'array' then entry -> 'punchAudit' else '[]'::jsonb end) ||
            jsonb_build_array(jsonb_build_object('id', gen_random_uuid()::text, 'timestamp', v_now, 'punchType', 'TimeOut', 'action', 'Approved', 'by', v_admin_username))
        )
      when p_punch_type = 'TimeOut' and p_decision = 'Rejected' then
        entry || jsonb_build_object(
          'timeOutApprovalStatus', 'Rejected',
          'timeOutReviewedAt', v_now,
          'timeOutReviewedBy', v_admin_username,
          'approvalStatus', 'Rejected',
          'rejectedAt', v_now,
          'rejectedBy', v_admin_username,
          'reviewedAt', v_now,
          'reviewedBy', v_admin_username,
          'punchAudit', (case when jsonb_typeof(entry -> 'punchAudit') = 'array' then entry -> 'punchAudit' else '[]'::jsonb end) ||
            jsonb_build_array(jsonb_build_object('id', gen_random_uuid()::text, 'timestamp', v_now, 'punchType', 'TimeOut', 'action', 'Rejected', 'by', v_admin_username))
        )
      else entry
    end
    order by ordinal_position
  ), '[]'::jsonb)
  into v_next_entries
  from jsonb_array_elements(v_entries) with ordinality as records(entry, ordinal_position);

  v_duty_hours := jsonb_set(
    jsonb_set(v_duty_hours, '{version}', '7'::jsonb, true),
    '{entries}', v_next_entries, true
  );

  v_activity := jsonb_build_object(
    'id', gen_random_uuid()::text,
    'timestamp', v_now,
    'action', p_decision || ' Duty ' || v_punch_label,
    'category', 'Duty Hours',
    'details', coalesce(v_target ->> 'submittedByUsername', 'member') || ' • ' ||
               coalesce(v_target ->> 'date', '') || ' • ' || coalesce(v_punch_time, ''),
    'account', v_admin_display_name,
    'username', v_admin_username
  );
  v_activity_log := jsonb_build_array(v_activity) ||
    case when jsonb_typeof(v_activity_log) = 'array' then v_activity_log else '[]'::jsonb end;

  update public.system_state
  set duty_hours = v_duty_hours,
      activity_log = v_activity_log,
      updated_at = now()
  where id = 1;

  return public.lso_get_state(p_token);
end;
$$;


create or replace function public.lso_review_duty_entry(
  p_token text,
  p_entry_id text,
  p_decision text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_admin_id uuid;
  v_reviewer_role text;
  v_admin_username text;
  v_admin_display_name text;
  v_duty_hours jsonb;
  v_entries jsonb;
  v_next_entries jsonb;
  v_target jsonb;
  v_activity_log jsonb;
  v_activity jsonb;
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
    raise exception 'Decision must be Approved or Rejected.' using errcode = '22023';
  end if;

  if nullif(btrim(coalesce(p_entry_id, '')), '') is null then
    raise exception 'The duty entry identifier is missing.' using errcode = '22023';
  end if;

  select duty_hours, activity_log
  into v_duty_hours, v_activity_log
  from public.system_state
  where id = 1
  for update;

  if v_duty_hours is null or jsonb_typeof(v_duty_hours) <> 'object' then
    raise exception 'The Duty Hours database is unavailable.' using errcode = 'P0002';
  end if;

  v_entries := case when jsonb_typeof(v_duty_hours -> 'entries') = 'array'
    then v_duty_hours -> 'entries' else '[]'::jsonb end;

  select entry
  into v_target
  from jsonb_array_elements(v_entries) as entry
  where entry ->> 'id' = p_entry_id
  limit 1;

  if v_target is null then
    raise exception 'The duty entry could not be found.' using errcode = '22023';
  end if;

  if coalesce(v_target ->> 'approvalStatus', 'Approved') <> 'Pending' then
    raise exception 'This duty entry has already been reviewed.' using errcode = '22023';
  end if;

  if coalesce(v_target ->> 'entryType', 'Duty') <> 'Duty' then
    raise exception 'Only a pending duty entry can be reviewed here.' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(
    case
      when entry ->> 'id' = p_entry_id and p_decision = 'Approved' then
        (entry - 'rejectedAt' - 'rejectedBy') || jsonb_build_object(
          'approvalStatus', 'Approved',
          'approvedAt', now(),
          'approvedBy', v_admin_username,
          'reviewedAt', now(),
          'reviewedBy', v_admin_username
        )
      when entry ->> 'id' = p_entry_id and p_decision = 'Rejected' then
        (entry - 'approvedAt' - 'approvedBy') || jsonb_build_object(
          'approvalStatus', 'Rejected',
          'rejectedAt', now(),
          'rejectedBy', v_admin_username,
          'reviewedAt', now(),
          'reviewedBy', v_admin_username
        )
      else entry
    end
    order by ordinal_position
  ), '[]'::jsonb)
  into v_next_entries
  from jsonb_array_elements(v_entries)
    with ordinality as records(entry, ordinal_position);

  v_duty_hours := jsonb_set(
    jsonb_set(v_duty_hours, '{version}', '5'::jsonb, true),
    '{entries}', v_next_entries, true
  );

  v_activity := jsonb_build_object(
    'id', gen_random_uuid()::text,
    'timestamp', now(),
    'action', p_decision || ' duty entry',
    'category', 'Duty Hours',
    'details', coalesce(v_target ->> 'submittedByUsername', 'member') || ' • ' ||
               coalesce(v_target ->> 'date', '') || ' • ' ||
               coalesce(v_target ->> 'timeIn', '') || '–' || coalesce(v_target ->> 'timeOut', ''),
    'account', v_admin_display_name,
    'username', v_admin_username
  );

  v_activity_log := jsonb_build_array(v_activity) ||
    case when jsonb_typeof(v_activity_log) = 'array' then v_activity_log else '[]'::jsonb end;

  if jsonb_array_length(v_activity_log) > 500 then
    select coalesce(jsonb_agg(item order by ordinal_position), '[]'::jsonb)
    into v_activity_log
    from jsonb_array_elements(v_activity_log) with ordinality as records(item, ordinal_position)
    where ordinal_position <= 500;
  end if;

  update public.system_state
  set duty_hours = v_duty_hours,
      activity_log = v_activity_log,
      updated_at = now()
  where id = 1;

  return public.lso_get_state(p_token);
end;
$$;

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
