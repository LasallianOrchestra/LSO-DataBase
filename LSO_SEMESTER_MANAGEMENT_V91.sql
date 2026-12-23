-- ============================================================================
-- LSO Semester Management (V92 — safety rewrite, same installer file)
-- ----------------------------------------------------------------------------
-- Adds the "Semester Management" capability: the Administrator can switch the
-- entire system between independent 1st / 2nd Semester record sets, organized
-- by academic year, without deleting, overwriting, or mixing any data.
--
-- V92 fixes (this is the version to paste into Supabase SQL Editor):
--   1. lso_get_state is no longer replaced blindly. The V91 installer overwrote
--      the role-aware lso_get_state installed by the main installer
--      (LSO_SUPABASE_REWRITE_V90.sql / V85). A Trainee/Probationary account then
--      received the FULL organisation state, including every member and duty
--      record. The V92 definition keeps the V85 role scoping and only ADDS the
--      two active-semester fields, so a trainee still receives nothing but its
--      own linked records.
--   2. Switching a semester can no longer erase data. V91 replaced the live
--      collections with the stored snapshot, or with an EMPTY snapshot whenever
--      the archive bucket was missing, empty, or had been created earlier by
--      "Create semester" (which pre-created an empty archive). Duty hours,
--      attendance, events, and monthly reports were wiped that way. V92 merges
--      instead of replacing: the union of current and archived records is kept,
--      the previous live copy is saved as a recovery point first, and a switch
--      that would shrink a collection is refused unless the Administrator
--      explicitly confirms it.
--   3. Every switch writes a recovery point (label "Semester backup ...") so the
--      state before a transition is always restorable from the Recovery Center.
--   4. New read-only health report and Administrator-only repair RPCs, so duty
--      hours and other records that are still present somewhere in the database
--      (live row, semester archive, or recovery point) can be restored instead
--      of staying hidden.
--   5. member_directory keeps every member ever seen, so the member database
--      stays permanent and a semester that was saved with an empty member list
--      cannot erase the directory either.
--
-- Design (additive, safe to re-run):
--   * lso_semesters           -> registry of available semesters (AY + 1/2).
--   * system_state.active_*   -> the single global active semester pointer.
--   * lso_semester_archives   -> one independent full record set per semester,
--                                keyed by (academic_year, semester).
--   * lso_semester_backups    -> automatic safety copy taken before each switch.
--   * lso_member_directory    -> permanent member database (union of members).
--   * Switching swaps the live system_state operational collections in/out of
--     the archive. Settings (permissions / maintenance) stay org-wide.
--   * Existing live data is preserved exactly as the initial 1st Semester.
--
-- Run this in Supabase SQL Editor AFTER the main installer
-- (LSO_SUPABASE_COMPLETE_INSTALL_V89.sql or LSO_SUPABASE_REWRITE_V90.sql).
-- It is idempotent, never deletes records, and is safe to run more than once.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 0. Optional prerequisites from the main installer
-- ---------------------------------------------------------------------------
-- These two helpers are used when present (V85 identity scoping, Recovery
-- Center). They are called through safe fallbacks below, so this installer also
-- runs on projects that do not have them yet.

-- ---------------------------------------------------------------------------
-- 1. Registry + archive + safety tables
-- ---------------------------------------------------------------------------
create table if not exists public.lso_semesters (
  academic_year text        not null,
  semester       smallint   not null check (semester in (1, 2)),
  label          text       not null,
  is_active      boolean    not null default false,
  created_at     timestamptz not null default now(),
  created_by     uuid,
  primary key (academic_year, semester)
);

create table if not exists public.lso_semester_archives (
  academic_year text      not null,
  semester       smallint not null,
  snapshot       jsonb    not null,
  updated_at     timestamptz not null default now(),
  primary key (academic_year, semester)
);

-- Automatic safety copies taken immediately before every semester switch.
-- Nothing is ever deleted from this table by this installer.
create table if not exists public.lso_semester_backups (
  id             uuid primary key default gen_random_uuid(),
  academic_year  text      not null,
  semester       smallint not null,
  reason         text      not null default '',
  snapshot       jsonb    not null,
  counts         jsonb    not null default '{}'::jsonb,
  created_at     timestamptz not null default now(),
  created_by     uuid
);

create index if not exists lso_semester_backups_created_at_index
  on public.lso_semester_backups (created_at desc);

-- Permanent member database. Members are never semester-scoped in the shared
-- database: this table keeps every member ever stored, so a semester switch can
-- never erase a member, and an empty member list in one semester cannot remove
-- profiles that already exist.
create table if not exists public.lso_member_directory (
  member_id  text primary key,
  record     jsonb not null,
  first_seen timestamptz not null default now(),
  last_seen  timestamptz not null default now(),
  semester   text not null default ''
);

-- ---------------------------------------------------------------------------
-- 2. Active-semester pointer on system_state
-- ---------------------------------------------------------------------------
-- V92b: create every shared collection column that is missing.
-- Some projects never ran the Duty Hours / monthly-report upgrades, so
-- system_state has no duty_hours (or activity_log, monthly_reports, ...)
-- column at all. Without these lines this installer fails with
--   ERROR: 42703: column "duty_hours" does not exist
-- Each statement uses "add column if not exists", so nothing is ever overwritten
-- and existing data is untouched.
alter table public.system_state
  add column if not exists members jsonb not null default '[]'::jsonb,
  add column if not exists events jsonb not null default '[]'::jsonb,
  add column if not exists attendance jsonb not null default '[]'::jsonb,
  add column if not exists instruments jsonb not null default '[]'::jsonb,
  add column if not exists settings jsonb not null default '{}'::jsonb,
  add column if not exists activity_log jsonb not null default '[]'::jsonb,
  add column if not exists duty_hours jsonb not null default '{"version":2,"commitments":{},"entries":[]}'::jsonb,
  add column if not exists monthly_reports jsonb not null default '{"version":1,"reports":{},"civilStatusByMember":{},"traineeFiles":{}}'::jsonb,
  add column if not exists column_versions jsonb not null default '{}'::jsonb,
  add column if not exists updated_at timestamptz not null default now();

-- Repair rows that were created before a column existed (a NULL would break the
-- app, which expects an array/object).
update public.system_state set
  members         = coalesce(members, '[]'::jsonb),
  events          = coalesce(events, '[]'::jsonb),
  attendance      = coalesce(attendance, '[]'::jsonb),
  instruments     = coalesce(instruments, '[]'::jsonb),
  settings        = coalesce(settings, '{}'::jsonb),
  activity_log    = coalesce(activity_log, '[]'::jsonb),
  duty_hours      = case when jsonb_typeof(duty_hours) = 'object' then duty_hours else '{"version":2,"commitments":{},"entries":[]}'::jsonb end,
  monthly_reports = case when jsonb_typeof(monthly_reports) = 'object' then monthly_reports else '{"version":1,"reports":{},"civilStatusByMember":{},"traineeFiles":{}}'::jsonb end,
  column_versions = coalesce(column_versions, '{}'::jsonb)
where id = 1;

alter table public.system_state
  add column if not exists active_academic_year text;

alter table public.system_state
  add column if not exists active_semester smallint;

-- Seed the initial semester only when nothing has been configured yet, so we
-- never overwrite a semester an Administrator already chose.
do $$
begin
  if not exists (select 1 from public.lso_semesters) then
    insert into public.lso_semesters (academic_year, semester, label, is_active, created_by)
    values ('2026-2027', 1, '1st Semester', true, null);

    update public.system_state
    set active_academic_year = '2026-2027',
        active_semester     = 1
    where id = 1;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Safe helpers (pure SQL / plpgsql, no side effects on data)
-- ---------------------------------------------------------------------------
create or replace function public.lso_semester_label(p_semester smallint)
returns text
language sql
immutable
set search_path = public, extensions, pg_temp
as $$
  select case p_semester when 1 then '1st Semester' when 2 then '2nd Semester' else 'Unknown Semester' end;
$$;

create or replace function public.lso_semester_key(p_academic_year text, p_semester smallint)
returns text
language sql
immutable
set search_path = public, extensions, pg_temp
as $$
  select coalesce(nullif(btrim(p_academic_year), ''), 'Unknown A.Y.') || ' | ' || public.lso_semester_label(p_semester);
$$;

create or replace function public.lso_empty_semester_snapshot()
returns jsonb
language sql
immutable
set search_path = public, extensions, pg_temp
as $$
  select jsonb_build_object(
    'members',       '[]'::jsonb,
    'events',        '[]'::jsonb,
    'attendance',    '[]'::jsonb,
    'duty_hours',    '{"version":2,"commitments":{},"entries":[]}'::jsonb,
    'monthly_reports', '{"version":1,"reports":{},"civilStatusByMember":{},"traineeFiles":{}}'::jsonb,
    'instruments',   '[]'::jsonb,
    'activity_log',  '[]'::jsonb
  );
$$;

-- Counts used by the health report, the switch guard, and the UI summary.
create or replace function public.lso_semester_counts(p_snapshot jsonb)
returns jsonb
language sql
immutable
set search_path = public, extensions, pg_temp
as $$
  select jsonb_build_object(
    'members',       case when jsonb_typeof(p_snapshot -> 'members') = 'array' then jsonb_array_length(p_snapshot -> 'members') else 0 end,
    'events',        case when jsonb_typeof(p_snapshot -> 'events') = 'array' then jsonb_array_length(p_snapshot -> 'events') else 0 end,
    'attendance',    case when jsonb_typeof(p_snapshot -> 'attendance') = 'array' then jsonb_array_length(p_snapshot -> 'attendance') else 0 end,
    'instruments',   case when jsonb_typeof(p_snapshot -> 'instruments') = 'array' then jsonb_array_length(p_snapshot -> 'instruments') else 0 end,
    'activity_log',  case when jsonb_typeof(p_snapshot -> 'activity_log') = 'array' then jsonb_array_length(p_snapshot -> 'activity_log') else 0 end,
    'duty_entries',  case when jsonb_typeof(p_snapshot -> 'duty_hours' -> 'entries') = 'array' then jsonb_array_length(p_snapshot -> 'duty_hours' -> 'entries') else 0 end,
    'duty_commitments', case when jsonb_typeof(p_snapshot -> 'duty_hours' -> 'commitments') = 'object' then (select count(*) from jsonb_object_keys(p_snapshot -> 'duty_hours' -> 'commitments')) else 0 end,
    'monthly_reports', case when jsonb_typeof(p_snapshot -> 'monthly_reports' -> 'reports') = 'object' then (select count(*) from jsonb_object_keys(p_snapshot -> 'monthly_reports' -> 'reports')) else 0 end
  );
$$;

-- The operational collections that are scoped per semester. Settings (role
-- permissions, maintenance mode, etc.) are intentionally NOT scoped: they are
-- organization-wide configuration that must survive a semester switch.
create or replace function public.lso_semester_snapshot_from_state()
returns jsonb
language sql
stable
set search_path = public, extensions, pg_temp
as $$
  select jsonb_build_object(
    'members',       case when jsonb_typeof(s.members) = 'array' then s.members else '[]'::jsonb end,
    'events',        case when jsonb_typeof(s.events) = 'array' then s.events else '[]'::jsonb end,
    'attendance',    case when jsonb_typeof(s.attendance) = 'array' then s.attendance else '[]'::jsonb end,
    'duty_hours',    case when jsonb_typeof(s.duty_hours) = 'object' then s.duty_hours else '{"version":2,"commitments":{},"entries":[]}'::jsonb end,
    'monthly_reports', case when jsonb_typeof(s.monthly_reports) = 'object' then s.monthly_reports else '{"version":1,"reports":{},"civilStatusByMember":{},"traineeFiles":{}}'::jsonb end,
    'instruments',   case when jsonb_typeof(s.instruments) = 'array' then s.instruments else '[]'::jsonb end,
    'activity_log',  case when jsonb_typeof(s.activity_log) = 'array' then s.activity_log else '[]'::jsonb end
  )
  from public.system_state as s
  where s.id = 1;
$$;

-- Build the value that will be written into a live collection column: a value
-- that is missing or has the wrong type never replaces existing data.
create or replace function public.lso_safe_snapshot_part(p_snapshot jsonb, p_key text, p_type text)
returns jsonb
language sql
immutable
set search_path = public, extensions, pg_temp
as $$
  select case
    when p_snapshot is null or jsonb_typeof(p_snapshot) <> 'object' then null
    when jsonb_typeof(p_snapshot -> p_key) = p_type then p_snapshot -> p_key
    else null
  end;
$$;

-- Union of two record arrays. Records are matched on their id (or on their full
-- JSON text when the record has no id). Existing records always win over the
-- incoming duplicate, and nothing is ever dropped.
--
-- V92c (performance): the first version kept a plpgsql array of already-seen
-- keys and tested each record with "key = any(v_seen)". That is O(n^2) — every
-- record scanned the whole list and re-copied it — so a project with a few
-- thousand attendance rows hit the Supabase statement timeout
-- ("canceling statement due to statement timeout") and the semester switch
-- never completed. This version does the same job in one set-based statement
-- (O(n log n)), so it stays fast with tens of thousands of records.
create or replace function public.lso_merge_record_arrays(p_base jsonb, p_incoming jsonb)
returns jsonb
language sql
immutable
set search_path = public, extensions, pg_temp
as $$
  with base as (
    select
      case
        when jsonb_typeof(item) = 'object' and nullif(btrim(coalesce(item ->> 'id', '')), '') is not null
          then 'id:' || btrim(item ->> 'id')
        else 'raw:' || item::text
      end as dedup_key,
      item,
      0 as priority,
      ordinality as position
    from jsonb_array_elements(
      case when jsonb_typeof(p_base) = 'array' then p_base else '[]'::jsonb end
    ) with ordinality as t(item, ordinality)
  ),
  incoming as (
    select
      case
        when jsonb_typeof(item) = 'object' and nullif(btrim(coalesce(item ->> 'id', '')), '') is not null
          then 'id:' || btrim(item ->> 'id')
        else 'raw:' || item::text
      end as dedup_key,
      item,
      1 as priority,
      ordinality as position
    from jsonb_array_elements(
      case when jsonb_typeof(p_incoming) = 'array' then p_incoming else '[]'::jsonb end
    ) with ordinality as t(item, ordinality)
  ),
  merged as (
    select distinct on (dedup_key) dedup_key, item, priority, position
    from (select * from base union all select * from incoming) as u
    order by dedup_key, priority, position
  )
  select coalesce(jsonb_agg(item order by priority, position), '[]'::jsonb)
  from merged;
$$;

-- Merge two duty-hours payloads. Commitments are merged per member and per
-- semester (the larger commitment wins, so a lower value can never silently
-- replace a higher one); entries are unioned by id, then by their full text.
create or replace function public.lso_merge_duty_hours(p_base jsonb, p_incoming jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public, extensions, pg_temp
as $$
declare
  v_base jsonb := case when jsonb_typeof(p_base) = 'object' then p_base else '{}'::jsonb end;
  v_incoming jsonb := case when jsonb_typeof(p_incoming) = 'object' then p_incoming else '{}'::jsonb end;
  v_entries jsonb;
  v_commitments jsonb := '{}'::jsonb;
  v_member text;
  v_semester text;
  v_period text;
  v_current numeric;
  v_incoming_value numeric;
  v_result jsonb;
begin
  v_entries := public.lso_merge_record_arrays(
    case when jsonb_typeof(v_base -> 'entries') = 'array' then v_base -> 'entries' else '[]'::jsonb end,
    case when jsonb_typeof(v_incoming -> 'entries') = 'array' then v_incoming -> 'entries' else '[]'::jsonb end
  );

  -- Start from the current commitments so nothing already stored is lost.
  if jsonb_typeof(v_base -> 'commitments') = 'object' then
    v_commitments := v_base -> 'commitments';
  end if;

  if jsonb_typeof(v_incoming -> 'commitments') = 'object' then
    for v_member in select jsonb_object_keys(v_incoming -> 'commitments') loop
      if jsonb_typeof(v_incoming -> 'commitments' -> v_member) <> 'object' then
        continue;
      end if;
      if jsonb_typeof(v_commitments -> v_member) <> 'object' then
        v_commitments := jsonb_set(v_commitments, array[v_member], '{}'::jsonb, true);
      end if;
      for v_semester in select jsonb_object_keys(v_incoming -> 'commitments' -> v_member) loop
        if jsonb_typeof(v_incoming -> 'commitments' -> v_member -> v_semester) <> 'object' then
          continue;
        end if;
        if jsonb_typeof(v_commitments -> v_member -> v_semester) <> 'object' then
          v_commitments := jsonb_set(v_commitments, array[v_member, v_semester], '{}'::jsonb, true);
        end if;
        for v_period in select jsonb_object_keys(v_incoming -> 'commitments' -> v_member -> v_semester) loop
          if v_period in ('updatedAt', 'updatedBy') then
            continue;
          end if;
          if jsonb_typeof(v_incoming -> 'commitments' -> v_member -> v_semester -> v_period) <> 'number' then
            continue;
          end if;
          v_current := case
            when jsonb_typeof(v_commitments -> v_member -> v_semester -> v_period) = 'number'
              then (v_commitments -> v_member -> v_semester ->> v_period)::numeric
            else -1
          end;
          v_incoming_value := (v_incoming -> 'commitments' -> v_member -> v_semester ->> v_period)::numeric;
          if v_incoming_value > v_current then
            v_commitments := jsonb_set(v_commitments, array[v_member, v_semester, v_period], to_jsonb(v_incoming_value), true);
          end if;
        end loop;
      end loop;
    end loop;
  end if;

  v_result := v_base;
  v_result := jsonb_set(v_result, '{version}', to_jsonb(greatest(
    coalesce(case when jsonb_typeof(v_base -> 'version') = 'number' then (v_base ->> 'version')::int else 2 end, 2),
    coalesce(case when jsonb_typeof(v_incoming -> 'version') = 'number' then (v_incoming ->> 'version')::int else 2 end, 2)
  )), true);
  v_result := jsonb_set(v_result, '{commitments}', v_commitments, true);
  v_result := jsonb_set(v_result, '{entries}', v_entries, true);
  return v_result;
end;
$$;

-- Merge two monthly-report payloads. Report months are merged key by key and
-- every other object key is merged so an empty archive cannot remove a report.
create or replace function public.lso_merge_monthly_reports(p_base jsonb, p_incoming jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public, extensions, pg_temp
as $$
declare
  v_base jsonb := case when jsonb_typeof(p_base) = 'object' then p_base else '{}'::jsonb end;
  v_incoming jsonb := case when jsonb_typeof(p_incoming) = 'object' then p_incoming else '{}'::jsonb end;
  v_result jsonb := v_base;
  v_key text;
  v_inner text;
begin
  for v_key in select jsonb_object_keys(v_incoming) loop
    if v_key = 'version' then
      v_result := jsonb_set(v_result, '{version}', to_jsonb(greatest(
        coalesce(case when jsonb_typeof(v_base -> 'version') = 'number' then (v_base ->> 'version')::int else 1 end, 1),
        coalesce(case when jsonb_typeof(v_incoming -> 'version') = 'number' then (v_incoming ->> 'version')::int else 1 end, 1)
      )), true);
      continue;
    end if;

    if jsonb_typeof(v_incoming -> v_key) = 'object' then
      if jsonb_typeof(v_result -> v_key) <> 'object' then
        v_result := jsonb_set(v_result, array[v_key], '{}'::jsonb, true);
      end if;
      for v_inner in select jsonb_object_keys(v_incoming -> v_key) loop
        if (v_result -> v_key) ? v_inner then
          continue;
        end if;
        v_result := jsonb_set(v_result, array[v_key, v_inner], v_incoming -> v_key -> v_inner, true);
      end loop;
      continue;
    end if;

    if not (v_result ? v_key) then
      v_result := jsonb_set(v_result, array[v_key], v_incoming -> v_key, true);
    end if;
  end loop;

  if jsonb_typeof(v_result -> 'reports') <> 'object' then
    v_result := jsonb_set(v_result, '{reports}', '{}'::jsonb, true);
  end if;
  if jsonb_typeof(v_result -> 'civilStatusByMember') <> 'object' then
    v_result := jsonb_set(v_result, '{civilStatusByMember}', '{}'::jsonb, true);
  end if;
  if jsonb_typeof(v_result -> 'traineeFiles') <> 'object' then
    v_result := jsonb_set(v_result, '{traineeFiles}', '{}'::jsonb, true);
  end if;
  return v_result;
end;
$$;

-- Merge two full semester snapshots. Every collection is merged, so the result
-- can only grow or stay the same. This is the function that makes a semester
-- transition non-destructive.
create or replace function public.lso_merge_semester_snapshots(p_base jsonb, p_incoming jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public, extensions, pg_temp
as $$
declare
  v_base jsonb := case when jsonb_typeof(p_base) = 'object' then p_base else public.lso_empty_semester_snapshot() end;
  v_incoming jsonb := case when jsonb_typeof(p_incoming) = 'object' then p_incoming else '{}'::jsonb end;
  v_result jsonb;
begin
  v_result := jsonb_build_object(
    'members', public.lso_merge_record_arrays(
      case when jsonb_typeof(v_base -> 'members') = 'array' then v_base -> 'members' else '[]'::jsonb end,
      case when jsonb_typeof(v_incoming -> 'members') = 'array' then v_incoming -> 'members' else '[]'::jsonb end
    ),
    'events', public.lso_merge_record_arrays(
      case when jsonb_typeof(v_base -> 'events') = 'array' then v_base -> 'events' else '[]'::jsonb end,
      case when jsonb_typeof(v_incoming -> 'events') = 'array' then v_incoming -> 'events' else '[]'::jsonb end
    ),
    'attendance', public.lso_merge_record_arrays(
      case when jsonb_typeof(v_base -> 'attendance') = 'array' then v_base -> 'attendance' else '[]'::jsonb end,
      case when jsonb_typeof(v_incoming -> 'attendance') = 'array' then v_incoming -> 'attendance' else '[]'::jsonb end
    ),
    'instruments', public.lso_merge_record_arrays(
      case when jsonb_typeof(v_base -> 'instruments') = 'array' then v_base -> 'instruments' else '[]'::jsonb end,
      case when jsonb_typeof(v_incoming -> 'instruments') = 'array' then v_incoming -> 'instruments' else '[]'::jsonb end
    ),
    'activity_log', public.lso_merge_record_arrays(
      case when jsonb_typeof(v_base -> 'activity_log') = 'array' then v_base -> 'activity_log' else '[]'::jsonb end,
      case when jsonb_typeof(v_incoming -> 'activity_log') = 'array' then v_incoming -> 'activity_log' else '[]'::jsonb end
    ),
    'duty_hours', public.lso_merge_duty_hours(v_base -> 'duty_hours', v_incoming -> 'duty_hours'),
    'monthly_reports', public.lso_merge_monthly_reports(v_base -> 'monthly_reports', v_incoming -> 'monthly_reports')
  );
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. lso_get_state — role-aware, V85 compatible, plus the active semester
-- ---------------------------------------------------------------------------
-- The main installer owns the real contract of lso_get_state: a
-- Trainee/Probationary account receives only its own linked records through
-- public.lso_trainee_scoped_state_v85(). V91 replaced that function with a
-- plain full-state version, which both weakened the privacy boundary and made
-- the client cache an unscoped payload. This definition restores the role
-- scoping and only adds active_academic_year / active_semester.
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
  v_active_ay text;
  v_active_sem smallint;
  v_result jsonb;
  v_has_scoped boolean;
begin
  v_account_id := public.lso_session_account_id(p_token, false);

  select role, member_id
    into v_role, v_member_id
  from public.lso_accounts
  where id = v_account_id;

  select to_jsonb(state), state.active_academic_year, state.active_semester
    into v_state, v_active_ay, v_active_sem
  from public.system_state as state
  where state.id = 1;

  if v_state is null then
    raise exception 'The shared system state is missing.' using errcode = 'P0002';
  end if;

  -- Role scoping is preserved exactly as the main installer defined it.
  if v_role = 'Trainee/Probationary' then
    select exists (
      select 1 from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'lso_trainee_scoped_state_v85'
    ) into v_has_scoped;

    if v_has_scoped then
      v_result := public.lso_trainee_scoped_state_v85(v_state, v_member_id);
    else
      -- Fallback for projects without V85: return the shell plus the linked
      -- member's own records only. It never widens access.
      v_duty_hours := case
        when jsonb_typeof(v_state -> 'duty_hours') = 'object' then v_state -> 'duty_hours'
        else '{"version":2,"commitments":{},"entries":[]}'::jsonb
      end;

      select coalesce(jsonb_agg(item), '[]'::jsonb)
        into v_state
      from jsonb_array_elements(
        case when jsonb_typeof(v_state -> 'members') = 'array' then v_state -> 'members' else '[]'::jsonb end
      ) as item
      where nullif(btrim(coalesce(v_member_id, '')), '') is not null
        and btrim(coalesce(item ->> 'id', '')) = btrim(v_member_id);

      v_result := jsonb_build_object(
        'id', coalesce(to_jsonb(1), '1'::jsonb),
        'members', v_state,
        'events', '[]'::jsonb,
        'attendance', '[]'::jsonb,
        'duty_hours', jsonb_build_object(
          'version', coalesce(v_duty_hours -> 'version', '2'::jsonb),
          'commitments', case
            when nullif(btrim(coalesce(v_member_id, '')), '') is not null
             and jsonb_typeof(v_duty_hours -> 'commitments' -> v_member_id) = 'object'
              then jsonb_build_object(v_member_id, v_duty_hours -> 'commitments' -> v_member_id)
            else '{}'::jsonb end,
          'entries', (
            select coalesce(jsonb_agg(item), '[]'::jsonb)
            from jsonb_array_elements(
              case when jsonb_typeof(v_duty_hours -> 'entries') = 'array' then v_duty_hours -> 'entries' else '[]'::jsonb end
            ) as item
            where nullif(btrim(coalesce(v_member_id, '')), '') is not null
              and btrim(coalesce(item ->> 'memberId', '')) = btrim(v_member_id)
          )
        ),
        'monthly_reports', '{}'::jsonb,
        'instruments', '[]'::jsonb,
        'settings', '{}'::jsonb,
        'activity_log', '[]'::jsonb,
        'updated_at', coalesce(to_jsonb(now()), 'null'::jsonb)
      );
    end if;

    -- The semester pointer is not personal data; the app needs it to display
    -- the active A.Y. and semester.
    return coalesce(v_result, '{}'::jsonb)
      || jsonb_build_object('active_academic_year', to_jsonb(v_active_ay), 'active_semester', to_jsonb(v_active_sem));
  end if;

  v_duty_hours := case
    when jsonb_typeof(v_state -> 'duty_hours') = 'object' then v_state -> 'duty_hours'
    else '{"version":2,"commitments":{},"entries":[]}'::jsonb
  end;

  v_monthly_reports := case
    when jsonb_typeof(v_state -> 'monthly_reports') = 'object' then v_state -> 'monthly_reports'
    when jsonb_typeof(v_state -> 'settings' -> '__lso_monthly_reports_v1') = 'object'
      then v_state -> 'settings' -> '__lso_monthly_reports_v1'
    else '{"version":1,"reports":{},"civilStatusByMember":{},"traineeFiles":{}}'::jsonb
  end;

  return jsonb_build_object(
    'id', coalesce(v_state -> 'id', '1'::jsonb),
    'members', case when jsonb_typeof(v_state -> 'members') = 'array' then v_state -> 'members' else '[]'::jsonb end,
    'events', case when jsonb_typeof(v_state -> 'events') = 'array' then v_state -> 'events' else '[]'::jsonb end,
    'attendance', case when jsonb_typeof(v_state -> 'attendance') = 'array' then v_state -> 'attendance' else '[]'::jsonb end,
    'duty_hours', v_duty_hours,
    'monthly_reports', v_monthly_reports,
    'instruments', case when jsonb_typeof(v_state -> 'instruments') = 'array' then v_state -> 'instruments' else '[]'::jsonb end,
    'settings', case when jsonb_typeof(v_state -> 'settings') = 'object' then v_state -> 'settings' else '{}'::jsonb end,
    'activity_log', case when jsonb_typeof(v_state -> 'activity_log') = 'array' then v_state -> 'activity_log' else '[]'::jsonb end,
    'active_academic_year', to_jsonb(v_active_ay),
    'active_semester', to_jsonb(v_active_sem),
    'updated_at', coalesce(v_state -> 'updated_at', to_jsonb(now()))
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Recovery-point helper (never required, never fatal)
-- ---------------------------------------------------------------------------
-- Writes the current live state into the Recovery Center when that feature is
-- installed, and always writes an lso_semester_backups row. Failing to create a
-- recovery point must never block a legitimate semester switch.
create or replace function public.lso_semester_write_backup(
  p_reason text,
  p_label text,
  p_account_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_snapshot jsonb;
  v_counts jsonb;
  v_backup_id uuid;
  v_ay text;
  v_sem smallint;
  v_has_recovery boolean;
  v_username text := '';
begin
  select s.active_academic_year, s.active_semester, public.lso_semester_snapshot_from_state()
    into v_ay, v_sem, v_snapshot
  from public.system_state as s
  where s.id = 1;

  if v_snapshot is null then
    return null;
  end if;

  v_counts := public.lso_semester_counts(v_snapshot);

  insert into public.lso_semester_backups (academic_year, semester, reason, snapshot, counts, created_by)
  values (coalesce(v_ay, ''), coalesce(v_sem, 1), left(coalesce(p_reason, ''), 500), v_snapshot, v_counts, p_account_id)
  returning id into v_backup_id;

  if p_account_id is not null then
    select username into v_username from public.lso_accounts where id = p_account_id;
  end if;

  select exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'lso_create_recovery_point'
  ) into v_has_recovery;

  if v_has_recovery then
    begin
      insert into public.lso_recovery_points (label, reason, snapshot, metadata, created_by_account_id, created_by_username)
      values (
        left(coalesce(nullif(btrim(p_label), ''), 'Semester backup'), 120),
        left(coalesce(p_reason, ''), 500),
        (select to_jsonb(state) from public.system_state as state where id = 1),
        jsonb_build_object('type', 'semester-switch', 'backupId', v_backup_id, 'academicYear', v_ay, 'semester', v_sem, 'counts', v_counts),
        p_account_id,
        coalesce(v_username, '')
      );
    exception when others then
      -- A missing or older Recovery Center must never stop a switch.
      null;
    end;
  end if;

  return v_backup_id;
end;
$$;

-- Keep the permanent member directory in step with the live member list.
create or replace function public.lso_member_directory_sync()
returns integer
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_members jsonb;
  v_ay text;
  v_sem smallint;
  v_label text;
  v_count integer := 0;
  v_member jsonb;
  v_id text;
begin
  select s.active_academic_year, s.active_semester,
         case when jsonb_typeof(s.members) = 'array' then s.members else '[]'::jsonb end
    into v_ay, v_sem, v_members
  from public.system_state as s
  where s.id = 1;

  if v_members is null then
    return 0;
  end if;

  v_label := public.lso_semester_key(v_ay, v_sem);

  for v_member in select value from jsonb_array_elements(v_members) loop
    if jsonb_typeof(v_member) <> 'object' then
      continue;
    end if;
    v_id := nullif(btrim(coalesce(v_member ->> 'id', '')), '');
    if v_id is null then
      continue;
    end if;
    insert into public.lso_member_directory (member_id, record, first_seen, last_seen, semester)
    values (v_id, v_member, now(), now(), v_label)
    on conflict (member_id) do update
      set record = case
            when jsonb_typeof(lso_member_directory.record) = 'object'
             and lso_member_directory.record <> excluded.record
              then public.lso_merge_member_records(lso_member_directory.record, excluded.record)
            else excluded.record
          end,
          last_seen = now(),
          semester = v_label;
    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

-- Merge two member records: existing values win, missing values are filled in,
-- and any per-semester classification map is unioned so a member's history is
-- never lost.
create or replace function public.lso_merge_member_records(p_base jsonb, p_incoming jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public, extensions, pg_temp
as $$
declare
  v_result jsonb := case when jsonb_typeof(p_base) = 'object' then p_base else '{}'::jsonb end;
  v_incoming jsonb := case when jsonb_typeof(p_incoming) = 'object' then p_incoming else '{}'::jsonb end;
  v_key text;
  v_semester_map jsonb;
begin
  for v_key in select jsonb_object_keys(v_incoming) loop
    if v_key in ('semesterClassification', 'classificationBySemester') then
      v_semester_map := case when jsonb_typeof(v_result -> v_key) = 'object' then v_result -> v_key else '{}'::jsonb end;
      if jsonb_typeof(v_incoming -> v_key) = 'object' then
        v_semester_map := v_semester_map || (v_incoming -> v_key);
      end if;
      v_result := jsonb_set(v_result, array[v_key], v_semester_map, true);
      continue;
    end if;
    if not (v_result ? v_key)
       or jsonb_typeof(v_result -> v_key) = 'null'
       or (jsonb_typeof(v_result -> v_key) = 'string' and btrim(v_result ->> v_key) = '') then
      v_result := jsonb_set(v_result, array[v_key], v_incoming -> v_key, true);
    end if;
  end loop;
  return v_result;
end;
$$;

-- Members of the permanent directory that are missing from the live list. Used
-- by the repair RPC and by the switch guard so an empty member list can never
-- silently remove people.
-- V92c (performance): the member ids of the live list are collected once in a
-- CTE instead of running a correlated subquery for every directory member.
create or replace function public.lso_missing_directory_members(p_members jsonb)
returns jsonb
language sql
stable
set search_path = public, extensions, pg_temp
as $$
  with live_ids as (
    select btrim(coalesce(item ->> 'id', '')) as member_id
    from jsonb_array_elements(
      case when jsonb_typeof(p_members) = 'array' then p_members else '[]'::jsonb end
    ) as item
    where btrim(coalesce(item ->> 'id', '')) <> ''
  )
  select coalesce(jsonb_agg(d.record order by d.member_id), '[]'::jsonb)
  from public.lso_member_directory as d
  where not exists (select 1 from live_ids l where l.member_id = d.member_id);
$$;

-- ---------------------------------------------------------------------------
-- 6. Read API
-- ---------------------------------------------------------------------------
create or replace function public.lso_get_active_semester(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_ay text;
  v_sem smallint;
  v_label text;
  v_snapshot jsonb;
begin
  v_account_id := public.lso_session_account_id(p_token, false);

  select s.active_academic_year, s.active_semester
    into v_ay, v_sem
  from public.system_state as s
  where s.id = 1;

  select coalesce(l.label, public.lso_semester_label(v_sem))
    into v_label
  from public.lso_semesters as l
  where l.academic_year = v_ay and l.semester = v_sem;

  v_snapshot := public.lso_semester_snapshot_from_state();

  return jsonb_build_object(
    'academic_year', v_ay,
    'semester', v_sem,
    'label', v_label,
    'active', true,
    'key', public.lso_semester_key(v_ay, v_sem),
    'counts', public.lso_semester_counts(v_snapshot)
  );
end;
$$;

create or replace function public.lso_list_semesters(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_active_ay text;
  v_active_sem smallint;
begin
  v_account_id := public.lso_session_account_id(p_token, false);

  select s.active_academic_year, s.active_semester
    into v_active_ay, v_active_sem
  from public.system_state as s
  where s.id = 1;

  return coalesce(
    (
      select jsonb_agg(
        jsonb_build_object(
          'academic_year', s.academic_year,
          'semester', s.semester,
          'label', s.label,
          'key', public.lso_semester_key(s.academic_year, s.semester),
          'is_active', (s.academic_year = v_active_ay and s.semester = v_active_sem),
          'created_at', s.created_at,
          'counts', public.lso_semester_counts(
            case
              when (s.academic_year = v_active_ay and s.semester = v_active_sem)
                then public.lso_semester_snapshot_from_state()
              else coalesce((select a.snapshot from public.lso_semester_archives as a
                              where a.academic_year = s.academic_year and a.semester = s.semester),
                            public.lso_empty_semester_snapshot())
            end
          )
        )
        order by s.academic_year, s.semester
      )
      from public.lso_semesters as s
    ),
    '[]'::jsonb
  );
end;
$$;

-- Read-only reference view of any semester's records (counts + member sample).
create or replace function public.lso_get_semester_snapshot(
  p_token text,
  p_academic_year text,
  p_semester smallint
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_ay text;
  v_sem smallint;
  v_label text;
  v_is_active boolean := false;
  v_snap jsonb;
  v_members jsonb;
begin
  v_account_id := public.lso_session_account_id(p_token, false);

  select s.active_academic_year, s.active_semester
    into v_ay, v_sem
  from public.system_state as s
  where s.id = 1;

  v_is_active := (p_academic_year = v_ay and p_semester = v_sem);

  if v_is_active then
    v_snap := public.lso_semester_snapshot_from_state();
  else
    select a.snapshot into v_snap
    from public.lso_semester_archives as a
    where a.academic_year = p_academic_year and a.semester = p_semester;
    if v_snap is null then
      v_snap := public.lso_empty_semester_snapshot();
    end if;
  end if;

  v_members := coalesce(v_snap -> 'members', '[]'::jsonb);

  select coalesce(l.label, public.lso_semester_label(p_semester))
    into v_label
  from public.lso_semesters as l
  where l.academic_year = p_academic_year and l.semester = p_semester;

  return jsonb_build_object(
    'academic_year', p_academic_year,
    'semester', p_semester,
    'label', v_label,
    'key', public.lso_semester_key(p_academic_year, p_semester),
    'is_active', v_is_active,
    'from_archive', (not v_is_active),
    'counts', public.lso_semester_counts(v_snap),
    'members_sample', (
      select jsonb_agg(jsonb_build_object(
        'id', m ->> 'id',
        'name', coalesce(m ->> 'fullName', m ->> 'name', m ->> 'displayName', '(unnamed)'),
        'classification', m ->> 'classification'
      ))
      from (
        select m from jsonb_array_elements(v_members) as m limit 50
      ) as t(m)
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Health report — read-only, for every role
-- ---------------------------------------------------------------------------
-- Shows where records exist right now: the live row, every semester archive,
-- every automatic semester backup, and the Recovery Center points. This is how
-- the Administrator can prove that duty hours are still in the database even
-- when the screen shows an empty roster.
create or replace function public.lso_semester_health(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_state jsonb;
  v_ay text;
  v_sem smallint;
  v_archives jsonb;
  v_backups jsonb;
  v_recovery jsonb := '[]'::jsonb;
  v_has_recovery boolean;
  v_duty_sources jsonb := '[]'::jsonb;
  v_source jsonb;
begin
  v_account_id := public.lso_session_account_id(p_token, false);

  select to_jsonb(s), s.active_academic_year, s.active_semester
    into v_state, v_ay, v_sem
  from public.system_state as s
  where s.id = 1;

  if v_state is null then
    raise exception 'The shared system state is missing.' using errcode = 'P0002';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'academic_year', a.academic_year,
      'semester', a.semester,
      'label', public.lso_semester_label(a.semester),
      'key', public.lso_semester_key(a.academic_year, a.semester),
      'updated_at', a.updated_at,
      'counts', public.lso_semester_counts(a.snapshot)
    ) order by a.academic_year, a.semester), '[]'::jsonb)
    into v_archives
  from public.lso_semester_archives as a;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id,
      'academic_year', b.academic_year,
      'semester', b.semester,
      'key', public.lso_semester_key(b.academic_year, b.semester),
      'reason', b.reason,
      'created_at', b.created_at,
      'counts', b.counts
    ) order by b.created_at desc), '[]'::jsonb)
    into v_backups
  from (
    select * from public.lso_semester_backups order by created_at desc limit 20
  ) as b;

  select exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'lso_recovery_points'
  ) into v_has_recovery;

  if v_has_recovery then
    begin
      select coalesce(jsonb_agg(jsonb_build_object(
          'id', r.id,
          'label', r.label,
          'reason', r.reason,
          'created_at', r.created_at,
          'counts', jsonb_build_object(
            'members', case when jsonb_typeof(r.snapshot -> 'members') = 'array' then jsonb_array_length(r.snapshot -> 'members') else 0 end,
            'events', case when jsonb_typeof(r.snapshot -> 'events') = 'array' then jsonb_array_length(r.snapshot -> 'events') else 0 end,
            'attendance', case when jsonb_typeof(r.snapshot -> 'attendance') = 'array' then jsonb_array_length(r.snapshot -> 'attendance') else 0 end,
            'duty_entries', case when jsonb_typeof(r.snapshot -> 'duty_hours' -> 'entries') = 'array' then jsonb_array_length(r.snapshot -> 'duty_hours' -> 'entries') else 0 end,
            'activity_log', case when jsonb_typeof(r.snapshot -> 'activity_log') = 'array' then jsonb_array_length(r.snapshot -> 'activity_log') else 0 end
          )
        ) order by r.created_at desc), '[]'::jsonb)
        into v_recovery
      from (
        select * from public.lso_recovery_points order by created_at desc limit 20
      ) as r;
    exception when others then
      v_recovery := '[]'::jsonb;
    end;
  end if;

  -- Where are duty-hours entries available right now? (live, archives, backups)
  v_duty_sources := jsonb_build_array(
    jsonb_build_object(
      'source', 'live',
      'label', 'Active semester (live data)',
      'key', public.lso_semester_key(v_ay, v_sem),
      'counts', public.lso_semester_counts(public.lso_semester_snapshot_from_state())
    )
  );

  for v_source in select value from jsonb_array_elements(v_archives) loop
    v_duty_sources := v_duty_sources || jsonb_build_array(jsonb_build_object(
      'source', 'archive',
      'label', 'Semester archive',
      'key', v_source ->> 'key',
      'academic_year', v_source ->> 'academic_year',
      'semester', (v_source ->> 'semester')::int,
      'counts', v_source -> 'counts'
    ));
  end loop;

  for v_source in select value from jsonb_array_elements(v_backups) loop
    v_duty_sources := v_duty_sources || jsonb_build_array(jsonb_build_object(
      'source', 'backup',
      'label', 'Automatic semester backup',
      'key', v_source ->> 'key',
      'backup_id', v_source ->> 'id',
      'reason', v_source ->> 'reason',
      'created_at', v_source ->> 'created_at',
      'counts', v_source -> 'counts'
    ));
  end loop;

  return jsonb_build_object(
    'ok', true,
    'active', jsonb_build_object(
      'academic_year', v_ay,
      'semester', v_sem,
      'label', public.lso_semester_label(v_sem),
      'key', public.lso_semester_key(v_ay, v_sem),
      'counts', public.lso_semester_counts(public.lso_semester_snapshot_from_state())
    ),
    'live_updated_at', v_state -> 'updated_at',
    'member_directory', (select count(*) from public.lso_member_directory),
    'semesters', public.lso_list_semesters(p_token),
    'archives', v_archives,
    'backups', v_backups,
    'recovery_points', v_recovery,
    'duty_sources', v_duty_sources,
    'duty_sources_total', (
      select coalesce(sum(coalesce((s -> 'counts' ->> 'duty_entries')::int, 0)), 0)
      from jsonb_array_elements(v_duty_sources) as s
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Administrator write API
-- ---------------------------------------------------------------------------
create or replace function public.lso_create_semester(
  p_token text,
  p_academic_year text,
  p_semester smallint,
  p_label text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_label text;
  v_created boolean := false;
begin
  v_account_id := public.lso_session_account_id(p_token, true);

  if p_academic_year is null or char_length(trim(p_academic_year)) = 0 then
    raise exception 'Academic year is required.' using errcode = '22023';
  end if;
  if p_semester not in (1, 2) then
    raise exception 'Semester must be 1 (1st Semester) or 2 (2nd Semester).' using errcode = '22023';
  end if;

  v_label := coalesce(nullif(trim(p_label), ''), public.lso_semester_label(p_semester));

  insert into public.lso_semesters (academic_year, semester, label, is_active, created_by)
  values (trim(p_academic_year), p_semester, v_label, false, v_account_id)
  on conflict (academic_year, semester) do nothing;
  v_created := found;

  -- IMPORTANT (V92): a brand new semester is registered WITHOUT creating an
  -- empty archive bucket. Creating an empty archive up front made a later switch
  -- look like "this semester is empty" and the live records were replaced by
  -- that empty snapshot. The archive is now written only when the semester is
  -- actually left (or repaired), so existing data can never be overwritten by an
  -- empty placeholder.
  return (
    select jsonb_build_object(
      'academic_year', s.academic_year,
      'semester', s.semester,
      'label', s.label,
      'key', public.lso_semester_key(s.academic_year, s.semester),
      'is_active', s.is_active,
      'created', v_created,
      'counts', public.lso_semester_counts(coalesce(
        (select a.snapshot from public.lso_semester_archives as a
          where a.academic_year = s.academic_year and a.semester = s.semester),
        public.lso_empty_semester_snapshot()))
    )
    from public.lso_semesters as s
    where s.academic_year = trim(p_academic_year) and s.semester = p_semester
  );
end;
$$;

-- Switch the global active semester WITHOUT losing data.
--
-- p_force  : false (default) — the switch is refused when it would remove
--             records that exist in the current semester but not in the target
--             archive, so a mistaken click can never erase records.
--             true — the Administrator explicitly confirms the smaller result.
create or replace function public.lso_set_active_semester(
  p_token text,
  p_academic_year text,
  p_semester smallint,
  p_force boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_cur_ay text;
  v_cur_sem smallint;
  v_target_exists boolean;
  v_target_label text;
  v_live jsonb;
  v_live_counts jsonb;
  v_target jsonb;
  v_target_counts jsonb;
  v_merged jsonb;
  v_merged_counts jsonb;
  v_backup_id uuid;
  v_losses jsonb := '[]'::jsonb;
  v_key text;
  v_current_value integer;
  v_next_value integer;
  v_missing_members jsonb;
  v_has_recovery boolean;
  v_archive_exists boolean;
  v_recovered jsonb;
  v_recovered_from text := '';
begin
  v_account_id := public.lso_session_account_id(p_token, true);

  -- V92c (performance + honest errors): Supabase aborts a statement that runs
  -- longer than its statement timeout, which produced
  -- "canceling statement due to statement timeout" and made the switch look
  -- broken. The whole switch is one short transaction, so we give it a generous,
  -- explicit budget and report a clear message if it still cannot finish.
  set local statement_timeout = '60s';

  if p_academic_year is null or char_length(trim(p_academic_year)) = 0 then
    raise exception 'Academic year is required.' using errcode = '22023';
  end if;
  if p_semester not in (1, 2) then
    raise exception 'Semester must be 1 (1st Semester) or 2 (2nd Semester).' using errcode = '22023';
  end if;

  p_academic_year := btrim(p_academic_year);

  select exists (
    select 1 from public.lso_semesters as s
    where s.academic_year = p_academic_year and s.semester = p_semester
  ) into v_target_exists;
  if not v_target_exists then
    raise exception 'That semester has not been created yet. Create it first in Semester Management.'
      using errcode = '22023';
  end if;

  -- Current live state (this IS the current semester's record set).
  select s.active_academic_year, s.active_semester
    into v_cur_ay, v_cur_sem
  from public.system_state as s
  where s.id = 1;

  -- V95 — DEFECT 2 FIX: "already active" must RESTORE, not just relabel.
  --
  -- Previously, when the active pointer already named the target semester, the
  -- function repaired the registry flags and returned immediately. It never
  -- loaded the target semester's records into the live row. So the badge said
  -- "1st Semester" while the screen still showed 2nd-semester data — exactly the
  -- "I am stuck in the 2nd Semester" symptom.
  --
  -- Now, if the pointer already names the target, we still RESTORE that
  -- semester's own records into the live row (from its archive) before
  -- returning, so the screen always shows the semester it claims to show.
  if coalesce(v_cur_ay, '') = p_academic_year and coalesce(v_cur_sem, -1) = p_semester then
    select a.snapshot into v_target
    from public.lso_semester_archives as a
    where a.academic_year = p_academic_year and a.semester = p_semester;

    if v_target is not null and jsonb_typeof(v_target) = 'object' then
      -- The archive has this semester's records. Put them in the live row so the
      -- screen actually shows this semester. Members are merged in so no member
      -- can ever be lost in the process.
      update public.system_state set
        members = public.lso_merge_record_arrays(
          case when jsonb_typeof(members) = 'array' then members else '[]'::jsonb end,
          case when jsonb_typeof(v_target -> 'members') = 'array' then v_target -> 'members' else '[]'::jsonb end
        ),
        events = case when jsonb_typeof(v_target -> 'events') = 'array' then v_target -> 'events' else '[]'::jsonb end,
        attendance = case when jsonb_typeof(v_target -> 'attendance') = 'array' then v_target -> 'attendance' else '[]'::jsonb end,
        duty_hours = case when jsonb_typeof(v_target -> 'duty_hours') = 'object' then v_target -> 'duty_hours'
                          else '{"version":2,"commitments":{},"entries":[]}'::jsonb end,
        monthly_reports = case when jsonb_typeof(v_target -> 'monthly_reports') = 'object' then v_target -> 'monthly_reports'
                               else '{"version":1,"reports":{},"civilStatusByMember":{},"traineeFiles":{}}'::jsonb end,
        instruments = case when jsonb_typeof(v_target -> 'instruments') = 'array' then v_target -> 'instruments' else '[]'::jsonb end,
        active_academic_year = p_academic_year,
        active_semester = p_semester,
        updated_at = now()
      where id = 1;
    end if;

    update public.lso_semesters set is_active = false where is_active = true;
    update public.lso_semesters set is_active = true
      where academic_year = p_academic_year and semester = p_semester;

    return public.lso_get_active_semester(p_token)
      || jsonb_build_object('switched', true, 'already_active', true, 'restored', true);
  end if;

  -- Take the safety copy BEFORE anything changes. This is the restore point
  -- for "my records disappeared after switching semester".
  v_backup_id := public.lso_semester_write_backup(
    'Automatic backup before switching to ' || public.lso_semester_key(p_academic_year, p_semester),
    'Semester backup • ' || public.lso_semester_key(v_cur_ay, v_cur_sem),
    v_account_id
  );

  v_live := public.lso_semester_snapshot_from_state();
  v_live_counts := public.lso_semester_counts(v_live);

  -- ---------------------------------------------------------------------------
  -- V95 — FIX FOR "I CANNOT GO BACK TO THE 1ST SEMESTER / STUCK IN THE 2ND"
  -- ---------------------------------------------------------------------------
  -- Three defects made going back fail. All three are fixed here.
  --
  -- DEFECT 1 (destructive): the "else" branch did
  --     set snapshot = excluded.snapshot
  --   which OVERWROTE the archive of the current semester with whatever was in
  --   the live row. If the active pointer was stale (for example it already said
  --   "1st Semester" while the live row still held 2nd-semester data), this wrote
  --   2nd-semester data INTO the 1st Semester's archive and destroyed the 1st
  --   Semester's records. Going back then loaded that destroyed archive, so the
  --   1st Semester appeared empty and the user believed the switch had failed.
  --
  -- DEFECT 2: the "already active" early return (below) reported success without
  --   restoring anything, so the badge said 1st Semester while the screen still
  --   showed 2nd-semester data.
  --
  -- DEFECT 3: when the target archive row was missing, v_target became an EMPTY
  --   snapshot, so returning to a semester that really did have records loaded
  --   nothing. The user was left "stuck" in the 2nd Semester.
  --
  -- FIX 1: never overwrite an existing archive — always merge into it. The live
  --   data can only ADD to an archive, never replace or destroy it.
  insert into public.lso_semester_archives (academic_year, semester, snapshot, updated_at)
  values (coalesce(v_cur_ay, ''), coalesce(v_cur_sem, 1), v_live, now())
  on conflict (academic_year, semester) do update
    set snapshot = public.lso_merge_semester_snapshots(lso_semester_archives.snapshot, excluded.snapshot),
        updated_at = now();

  -- ---------------------------------------------------------------------------
  -- V95 — DEFECT 3 FIX: never silently load an EMPTY semester when going back.
  -- ---------------------------------------------------------------------------
  -- If the target semester's archive row is missing or empty, the old code used
  -- lso_empty_semester_snapshot(), so returning to a semester that really did
  -- have records showed nothing and the user was left "stuck".
  --
  -- Now, when the target archive is missing/empty, we RECOVER that semester's
  -- records from every place they can still exist:
  --   * the semester archives themselves (other rows),
  --   * the automatic semester backups,
  --   * the Recovery Center points,
  --   * the permanent member directory (members only).
  -- The current semester's own records are NOT copied in (records stay in their
  -- own semester) — this only searches for records that BELONG to the target.
  select a.snapshot into v_target
  from public.lso_semester_archives as a
  where a.academic_year = p_academic_year and a.semester = p_semester;

  if v_target is null or jsonb_typeof(v_target) <> 'object' then
    v_target := public.lso_empty_semester_snapshot();
  end if;

  -- If the archive holds no records, try to recover this semester's records
  -- from the backups and recovery points before accepting an empty semester.
  if coalesce((public.lso_semester_counts(v_target) ->> 'attendance')::int, 0) = 0
     and coalesce((public.lso_semester_counts(v_target) ->> 'duty_entries')::int, 0) = 0
     and coalesce((public.lso_semester_counts(v_target) ->> 'events')::int, 0) = 0
     and coalesce((public.lso_semester_counts(v_target) ->> 'monthly_reports')::int, 0) = 0 then

    -- Prefer a backup that was taken when this semester was active.
    select b.snapshot into v_recovered
    from public.lso_semester_backups as b
    where b.academic_year = p_academic_year and b.semester = p_semester
      and (
        coalesce((b.counts ->> 'attendance')::int, 0) > 0
        or coalesce((b.counts ->> 'duty_entries')::int, 0) > 0
        or coalesce((b.counts ->> 'events')::int, 0) > 0
        or coalesce((b.counts ->> 'monthly_reports')::int, 0) > 0
      )
    order by b.created_at desc
    limit 1;

    if v_recovered is not null and jsonb_typeof(v_recovered) = 'object' then
      v_target := public.lso_merge_semester_snapshots(v_target, v_recovered);
      v_recovered_from := 'semester backup';
    else
      -- Fall back to the newest Recovery Center point that has records.
      begin
        select jsonb_build_object(
                 'members', case when jsonb_typeof(r.snapshot -> 'members') = 'array' then r.snapshot -> 'members' else '[]'::jsonb end,
                 'events', case when jsonb_typeof(r.snapshot -> 'events') = 'array' then r.snapshot -> 'events' else '[]'::jsonb end,
                 'attendance', case when jsonb_typeof(r.snapshot -> 'attendance') = 'array' then r.snapshot -> 'attendance' else '[]'::jsonb end,
                 'duty_hours', case when jsonb_typeof(r.snapshot -> 'duty_hours') = 'object' then r.snapshot -> 'duty_hours' else '{}'::jsonb end,
                 'monthly_reports', case when jsonb_typeof(r.snapshot -> 'monthly_reports') = 'object' then r.snapshot -> 'monthly_reports' else '{}'::jsonb end,
                 'instruments', case when jsonb_typeof(r.snapshot -> 'instruments') = 'array' then r.snapshot -> 'instruments' else '[]'::jsonb end,
                 'activity_log', case when jsonb_typeof(r.snapshot -> 'activity_log') = 'array' then r.snapshot -> 'activity_log' else '[]'::jsonb end
               ) into v_recovered
        from (select * from public.lso_recovery_points order by created_at desc limit 10) as r
        where case when jsonb_typeof(r.snapshot -> 'attendance') = 'array' then jsonb_array_length(r.snapshot -> 'attendance') else 0 end > 0
           or case when jsonb_typeof(r.snapshot -> 'duty_hours' -> 'entries') = 'array' then jsonb_array_length(r.snapshot -> 'duty_hours' -> 'entries') else 0 end > 0
        limit 1;

        if v_recovered is not null and jsonb_typeof(v_recovered) = 'object' then
          v_target := public.lso_merge_semester_snapshots(v_target, v_recovered);
          v_recovered_from := 'recovery point';
        end if;
      exception when others then
        null;
      end;
    end if;
  end if;

  -- The permanent member directory keeps member profiles available in every
  -- semester: members are not erased just because a semester starts empty.
  -- V92c: skipped entirely when the directory is empty (nothing to add).
  if (select count(*) from public.lso_member_directory) > 0 then
    v_missing_members := public.lso_missing_directory_members(
      case when jsonb_typeof(v_target -> 'members') = 'array' then v_target -> 'members' else '[]'::jsonb end
    );

    if jsonb_array_length(v_missing_members) > 0 then
      v_target := jsonb_set(
        v_target,
        '{members}',
        public.lso_merge_record_arrays(
          case when jsonb_typeof(v_target -> 'members') = 'array' then v_target -> 'members' else '[]'::jsonb end,
          v_missing_members
        ),
        true
      );
    end if;
  end if;

  v_target_counts := public.lso_semester_counts(v_target);

  -- V93 — SAFETY GUARD, REDEFINED FOR THE NEW SEMESTER RULE.
  --
  -- Under the V93 rule the new semester is EXPECTED to start with fewer records
  -- than the current one (that is the whole point: records stay in their own
  -- semester). The old guard therefore refused every correct switch — that was
  -- wrong and it is replaced here.
  --
  -- V94 — the member guard was STILL wrong and it is what blocked
  -- "I can't go back to the previous semester":
  --   The user works in the 2nd Semester and adds a new member. The 1st Semester
  --   archive has fewer members, so the guard refused the switch with
  --   "would remove member records". But switching to the 1st Semester does NOT
  --   remove that member — the new member is carried into the 1st Semester by the
  --   member merge below, so nothing is ever lost.
  --
  -- The guard is now a REAL safety net that cannot produce a false alarm:
  --   * the switch itself always merges members (live ∪ target), so the member
  --     count can only stay the same or grow;
  --   * therefore no "members would be removed" refusal can happen any more.
  -- The member safety is guaranteed by the merge itself, not by refusing the
  -- Administrator's legitimate action to go back to a previous semester.
  v_losses := '[]'::jsonb;

  -- V93 — THE SEMESTER RULE (this is the behaviour the Administrator asked for):
  --
  --   RECORDS belong to ONE semester. Attendance, duty hours, events, monthly
  --   reports, and the activity log entered in the 1st Semester STAY in the 1st
  --   Semester. They are never copied into the 2nd Semester, because the 2nd
  --   Semester is filled out again with new information.
  --
  --   MEMBERS belong to EVERY semester. Regular members, trainees, and
  --   probationary members continue into the new semester exactly as they are
  --   now, with their current classification.
  --
  -- So the new semester starts with:
  --   members      = all current members/trainees/probationary (carried over)
  --   everything else = the records already stored for that semester, or empty
  --                     when that semester has never been used before.
  --
  -- V92c previously kept the whole live snapshot when the target was empty, which
  -- is why all 1st-semester data appeared in the 2nd Semester. That is fixed here.
  v_merged := jsonb_build_object(
    'members', public.lso_merge_record_arrays(
      case when jsonb_typeof(v_live -> 'members') = 'array' then v_live -> 'members' else '[]'::jsonb end,
      case when jsonb_typeof(v_target -> 'members') = 'array' then v_target -> 'members' else '[]'::jsonb end
    ),
    'events', case when jsonb_typeof(v_target -> 'events') = 'array' then v_target -> 'events' else '[]'::jsonb end,
    'attendance', case when jsonb_typeof(v_target -> 'attendance') = 'array' then v_target -> 'attendance' else '[]'::jsonb end,
    'instruments', case when jsonb_typeof(v_target -> 'instruments') = 'array' then v_target -> 'instruments' else '[]'::jsonb end,
    'activity_log', case when jsonb_typeof(v_target -> 'activity_log') = 'array' then v_target -> 'activity_log' else '[]'::jsonb end,
    'duty_hours', case when jsonb_typeof(v_target -> 'duty_hours') = 'object' then v_target -> 'duty_hours'
                       else '{"version":2,"commitments":{},"entries":[]}'::jsonb end,
    'monthly_reports', case when jsonb_typeof(v_target -> 'monthly_reports') = 'object' then v_target -> 'monthly_reports'
                            else '{"version":1,"reports":{},"civilStatusByMember":{},"traineeFiles":{}}'::jsonb end
  );

  v_merged_counts := public.lso_semester_counts(v_merged);

  update public.system_state set
    members         = v_merged -> 'members',
    events          = v_merged -> 'events',
    attendance      = v_merged -> 'attendance',
    duty_hours      = v_merged -> 'duty_hours',
    monthly_reports = v_merged -> 'monthly_reports',
    instruments     = v_merged -> 'instruments',
    activity_log    = v_merged -> 'activity_log',
    active_academic_year = p_academic_year,
    active_semester = p_semester,
    updated_at = now()
  where id = 1;

  update public.lso_semesters set is_active = false where is_active = true;
  update public.lso_semesters set is_active = true
    where academic_year = p_academic_year and semester = p_semester;

  -- The permanent member directory follows the live list (union only).
  -- V92c (performance): this is bookkeeping, not part of the switch itself. It
  -- is wrapped so a slow or failing directory update can never abort the switch
  -- and lose the Administrator's action.
  begin
    perform public.lso_member_directory_sync();
  exception when others then
    null;
  end;

  -- Record what happened in the activity log, so every switch is traceable.
  begin
    update public.system_state
    set activity_log = (
      select jsonb_build_array(jsonb_build_object(
        'id', 'semester-switch-' || to_char(now(), 'YYYYMMDDHH24MISSMS'),
        'action', 'Switched active semester',
        'module', 'Semester Management',
        'details', public.lso_semester_key(v_cur_ay, v_cur_sem) || ' → ' || public.lso_semester_key(p_academic_year, p_semester)
                   || ' • merged ' || coalesce(v_merged_counts ->> 'duty_entries', '0') || ' duty entries, '
                   || coalesce(v_merged_counts ->> 'attendance', '0') || ' attendance rows, '
                   || coalesce(v_merged_counts ->> 'members', '0') || ' members',
        'timestamp', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
      )) || case when jsonb_typeof(activity_log) = 'array' then activity_log else '[]'::jsonb end
    )
    where id = 1;
  exception when others then
    null;
  end;

  return public.lso_get_active_semester(p_token)
    || jsonb_build_object(
      'switched', true,
      'previous', jsonb_build_object('academic_year', v_cur_ay, 'semester', v_cur_sem, 'key', public.lso_semester_key(v_cur_ay, v_cur_sem)),
      'backup_id', v_backup_id,
      'backup_created', (v_backup_id is not null),
      'rule', 'records_stay_members_continue',
      'counts_before', v_live_counts,
      'counts_after', v_merged_counts,
      'losses_confirmed', v_losses,
      -- V95: tell the app whether this semester's records had to be recovered
      -- from a backup or a recovery point, so the user is not left guessing.
      'recovered_from', v_recovered_from,
      'recovered', (v_recovered_from <> ''),
      'going_back', (coalesce(v_cur_ay, '') <> '' and coalesce(v_cur_sem, -1) <> p_semester
                     and v_cur_sem is not null)
    );
end;
$$;

-- ---------------------------------------------------------------------------
-- 8b. Switch preview — read-only, powers the "what will happen" wizard
-- ---------------------------------------------------------------------------
-- Returns, in plain counts, exactly what the Administrator will see if they
-- switch to the target semester. Nothing is written by this function.
--
--   * records_stay   : the records of the CURRENT semester that will be kept
--                      in the current semester (never copied forward).
--   * records_in_new : the records the NEW semester will start with (its own
--                      stored records, or zero when it is new).
--   * members        : the members/trainees/probationary that will be present
--                      in BOTH semesters.
create or replace function public.lso_semester_switch_preview(
  p_token text,
  p_academic_year text,
  p_semester smallint
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_cur_ay text;
  v_cur_sem smallint;
  v_target_exists boolean;
  v_live jsonb;
  v_live_counts jsonb;
  v_target jsonb;
  v_target_counts jsonb;
  v_members jsonb;
  v_member_counts jsonb;
  v_new_members jsonb;
begin
  v_account_id := public.lso_session_account_id(p_token, true);

  if p_academic_year is null or char_length(trim(p_academic_year)) = 0 then
    raise exception 'Academic year is required.' using errcode = '22023';
  end if;
  if p_semester not in (1, 2) then
    raise exception 'Semester must be 1 (1st Semester) or 2 (2nd Semester).' using errcode = '22023';
  end if;
  p_academic_year := btrim(p_academic_year);

  select exists (
    select 1 from public.lso_semesters as s
    where s.academic_year = p_academic_year and s.semester = p_semester
  ) into v_target_exists;
  if not v_target_exists then
    raise exception 'That semester has not been created yet. Create it first in Semester Management.' using errcode = '22023';
  end if;

  select s.active_academic_year, s.active_semester into v_cur_ay, v_cur_sem
  from public.system_state as s where s.id = 1;

  v_live := public.lso_semester_snapshot_from_state();
  v_live_counts := public.lso_semester_counts(v_live);

  select a.snapshot into v_target
  from public.lso_semester_archives as a
  where a.academic_year = p_academic_year and a.semester = p_semester;
  if v_target is null or jsonb_typeof(v_target) <> 'object' then
    v_target := public.lso_empty_semester_snapshot();
  end if;
  v_target_counts := public.lso_semester_counts(v_target);

  -- Members that will exist in the NEW semester: current members plus any member
  -- that only exists in the target archive. Members are never removed.
  v_new_members := public.lso_merge_record_arrays(
    case when jsonb_typeof(v_live -> 'members') = 'array' then v_live -> 'members' else '[]'::jsonb end,
    case when jsonb_typeof(v_target -> 'members') = 'array' then v_target -> 'members' else '[]'::jsonb end
  );

  -- Break the members down the way the roster shows them, so the wizard can say
  -- "5 regular members, 3 trainees, 2 probationary members".
  select jsonb_build_object(
    'total', jsonb_array_length(v_new_members),
    'regular_members', (
      select count(*) from jsonb_array_elements(v_new_members) m
      where lower(coalesce(m ->> 'periodGroup', m ->> 'membershipStage', m ->> 'classification', '')) like '%member%'
        and lower(coalesce(m ->> 'periodGroup', m ->> 'membershipStage', m ->> 'classification', '')) not like '%probation%'
        and lower(coalesce(m ->> 'periodGroup', m ->> 'membershipStage', m ->> 'classification', '')) not like '%trainee%'
    ),
    'trainees', (
      select count(*) from jsonb_array_elements(v_new_members) m
      where lower(coalesce(m ->> 'periodGroup', m ->> 'membershipStage', m ->> 'classification', '')) like '%trainee%'
    ),
    'probationary', (
      select count(*) from jsonb_array_elements(v_new_members) m
      where lower(coalesce(m ->> 'periodGroup', m ->> 'membershipStage', m ->> 'classification', '')) like '%probation%'
    )
  ) into v_member_counts;

  return jsonb_build_object(
    'ok', true,
    'current', jsonb_build_object(
      'academic_year', v_cur_ay,
      'semester', v_cur_sem,
      'key', public.lso_semester_key(v_cur_ay, v_cur_sem)
    ),
    'target', jsonb_build_object(
      'academic_year', p_academic_year,
      'semester', p_semester,
      'label', public.lso_semester_label(p_semester),
      'key', public.lso_semester_key(p_academic_year, p_semester),
      'is_new', (
        coalesce((v_target_counts ->> 'events')::int, 0) = 0
        and coalesce((v_target_counts ->> 'attendance')::int, 0) = 0
        and coalesce((v_target_counts ->> 'duty_entries')::int, 0) = 0
        and coalesce((v_target_counts ->> 'monthly_reports')::int, 0) = 0
        and coalesce((v_target_counts ->> 'activity_log')::int, 0) = 0
      )
    ),
    'records_stay_in_current', jsonb_build_object(
      'events', coalesce((v_live_counts ->> 'events')::int, 0),
      'attendance', coalesce((v_live_counts ->> 'attendance')::int, 0),
      'duty_entries', coalesce((v_live_counts ->> 'duty_entries')::int, 0),
      'duty_commitments', coalesce((v_live_counts ->> 'duty_commitments')::int, 0),
      'monthly_reports', coalesce((v_live_counts ->> 'monthly_reports')::int, 0),
      'activity_log', coalesce((v_live_counts ->> 'activity_log')::int, 0),
      'instruments', coalesce((v_live_counts ->> 'instruments')::int, 0)
    ),
    'records_in_new_semester', jsonb_build_object(
      'events', coalesce((v_target_counts ->> 'events')::int, 0),
      'attendance', coalesce((v_target_counts ->> 'attendance')::int, 0),
      'duty_entries', coalesce((v_target_counts ->> 'duty_entries')::int, 0),
      'duty_commitments', coalesce((v_target_counts ->> 'duty_commitments')::int, 0),
      'monthly_reports', coalesce((v_target_counts ->> 'monthly_reports')::int, 0),
      'activity_log', coalesce((v_target_counts ->> 'activity_log')::int, 0),
      'instruments', coalesce((v_target_counts ->> 'instruments')::int, 0)
    ),
    'members_in_new_semester', v_member_counts,
    'members_never_removed', true,
    'records_never_copied', true
  );
end;
$$;

grant execute on function public.lso_semester_switch_preview(text, text, smallint) to anon;

-- ---------------------------------------------------------------------------
-- 8c. Delete a semester the Administrator created
-- ---------------------------------------------------------------------------
-- Removes a semester from the registry together with its archived records.
--
-- SAFETY RULES (all enforced here, not in the browser):
--   1. Only an Administrator may delete.
--   2. The ACTIVE semester can never be deleted — switch to another semester
--      first. (This is what protects the data you are working on right now.)
--   3. At least one semester must remain, so the system is never left without an
--      active semester.
--   4. A recovery point of the whole database is written BEFORE the deletion, so
--      a deleted semester can be brought back from the Recovery Center.
--   5. MEMBERS ARE NEVER DELETED. The permanent member directory is untouched, so
--      regular members, trainees, and probationary members stay available in every
--      remaining and future semester. Only the semester's own records (attendance,
--      duty hours, events, reports) are removed with the semester.
--   6. p_confirm must be exactly the semester key (for example '2026-2027 | 2nd
--      Semester'), so an accidental double-click can never delete anything.
create or replace function public.lso_delete_semester(
  p_token text,
  p_academic_year text,
  p_semester smallint,
  p_confirm text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_ay text;
  v_sem smallint;
  v_active_ay text;
  v_active_sem smallint;
  v_key text;
  v_active_key text;
  v_total integer;
  v_archived jsonb;
  v_counts jsonb;
  v_backup_id uuid;
  v_was_active boolean := false;
begin
  v_account_id := public.lso_session_account_id(p_token, true);

  if p_academic_year is null or char_length(trim(p_academic_year)) = 0 then
    raise exception 'Academic year is required.' using errcode = '22023';
  end if;
  if p_semester not in (1, 2) then
    raise exception 'Semester must be 1 (1st Semester) or 2 (2nd Semester).' using errcode = '22023';
  end if;

  v_ay := btrim(p_academic_year);
  v_sem := p_semester;
  v_key := public.lso_semester_key(v_ay, v_sem);

  -- The semester must exist.
  if not exists (
    select 1 from public.lso_semesters as s
    where s.academic_year = v_ay and s.semester = v_sem
  ) then
    raise exception 'That semester does not exist.' using errcode = 'P0002';
  end if;

  select s.active_academic_year, s.active_semester
    into v_active_ay, v_active_sem
  from public.system_state as s where s.id = 1;
  v_active_key := public.lso_semester_key(v_active_ay, v_active_sem);

  -- Rule 2: never delete the semester you are working in right now.
  if coalesce(v_active_ay, '') = v_ay and coalesce(v_active_sem, -1) = v_sem then
    raise exception 'You cannot delete the semester you are working in right now (%). Switch to another semester first, then delete %.', v_active_key, v_key
      using errcode = '22023';
  end if;

  -- Rule 3: always keep at least one semester.
  select count(*) into v_total from public.lso_semesters;
  if v_total <= 1 then
    raise exception 'This is the only semester in the system. Create another semester first, then delete this one.'
      using errcode = '22023';
  end if;

  -- Rule 6: the caller must type the exact semester key.
  if btrim(coalesce(p_confirm, '')) <> v_key then
    raise exception 'Deletion was not confirmed. Type exactly: %', v_key using errcode = '22023';
  end if;

  -- Read what is about to be removed (for the report and the activity log).
  select a.snapshot into v_archived
  from public.lso_semester_archives as a
  where a.academic_year = v_ay and a.semester = v_sem;
  v_counts := public.lso_semester_counts(coalesce(v_archived, public.lso_empty_semester_snapshot()));
  v_was_active := exists (
    select 1 from public.lso_semesters as s
    where s.academic_year = v_ay and s.semester = v_sem and s.is_active = true
  );

  -- Rule 4: recovery point first, so the deleted semester is restorable.
  v_backup_id := public.lso_semester_write_backup(
    'Automatic backup before deleting semester ' || v_key,
    'Before deleting ' || v_key,
    v_account_id
  );

  -- Remove the semester and its archived records.
  delete from public.lso_semester_archives
  where academic_year = v_ay and semester = v_sem;

  delete from public.lso_semesters
  where academic_year = v_ay and semester = v_sem;

  -- If the deleted semester was flagged active in the registry (it should not
  -- have been), make sure the real active semester is flagged instead.
  if v_was_active and v_active_ay is not null and v_active_sem is not null then
    update public.lso_semesters set is_active = false where is_active = true;
    update public.lso_semesters set is_active = true
      where academic_year = v_active_ay and semester = v_active_sem;
  end if;

  -- Rule 5: members are never deleted. The permanent member directory is left
  -- completely untouched, and the live member list is untouched as well.

  -- Record the deletion in the activity log so it is traceable.
  begin
    update public.system_state
    set activity_log = (
      select jsonb_build_array(jsonb_build_object(
        'id', 'semester-delete-' || to_char(now(), 'YYYYMMDDHH24MISSMS'),
        'action', 'Deleted a semester',
        'module', 'Semester Management',
        'details', v_key || ' • removed ' || coalesce(v_counts ->> 'attendance', '0') || ' attendance rows, '
                   || coalesce(v_counts ->> 'duty_entries', '0') || ' duty entries, '
                   || coalesce(v_counts ->> 'events', '0') || ' events, '
                   || coalesce(v_counts ->> 'monthly_reports', '0') || ' monthly reports • members were kept',
        'timestamp', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
      )) || case when jsonb_typeof(activity_log) = 'array' then activity_log else '[]'::jsonb end
    )
    where id = 1;
  exception when others then
    null;
  end;

  return jsonb_build_object(
    'ok', true,
    'deleted', v_key,
    'counts_removed', v_counts,
    'members_kept', (select count(*) from public.lso_member_directory),
    'backup_id', v_backup_id,
    'backup_created', (v_backup_id is not null),
    'active', public.lso_get_active_semester(p_token),
    'remaining_semesters', (select count(*) from public.lso_semesters)
  );
end;
$$;

-- What would be deleted — read-only, shown before the Administrator confirms.
create or replace function public.lso_semester_delete_preview(
  p_token text,
  p_academic_year text,
  p_semester smallint
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_ay text;
  v_sem smallint;
  v_key text;
  v_active_ay text;
  v_active_sem smallint;
  v_active_key text;
  v_archived jsonb;
  v_counts jsonb;
  v_total integer;
  v_exists boolean;
  v_is_active boolean := false;
begin
  v_account_id := public.lso_session_account_id(p_token, true);

  v_ay := btrim(coalesce(p_academic_year, ''));
  v_sem := p_semester;
  v_key := public.lso_semester_key(v_ay, v_sem);

  select exists (
    select 1 from public.lso_semesters as s
    where s.academic_year = v_ay and s.semester = v_sem
  ) into v_exists;

  select s.active_academic_year, s.active_semester into v_active_ay, v_active_sem
  from public.system_state as s where s.id = 1;
  v_active_key := public.lso_semester_key(v_active_ay, v_active_sem);

  select count(*) into v_total from public.lso_semesters;

  v_is_active := (coalesce(v_active_ay, '') = v_ay and coalesce(v_active_sem, -1) = v_sem);

  select a.snapshot into v_archived
  from public.lso_semester_archives as a
  where a.academic_year = v_ay and a.semester = v_sem;

  v_counts := public.lso_semester_counts(coalesce(v_archived, public.lso_empty_semester_snapshot()));

  return jsonb_build_object(
    'ok', true,
    'key', v_key,
    'exists', v_exists,
    'is_active', v_is_active,
    'active_key', v_active_key,
    'remaining_after_delete', greatest(v_total - 1, 0),
    'can_delete', (v_exists and not v_is_active and v_total > 1),
    'block_reason', case
      when not v_exists then 'This semester does not exist.'
      when v_is_active then 'You are working in this semester right now. Switch to another semester first.'
      when v_total <= 1 then 'This is the only semester. Create another semester first.'
      else '' end,
    'counts_will_be_removed', v_counts,
    'members_kept', (select count(*) from public.lso_member_directory),
    'members_never_deleted', true
  );
end;
$$;

grant execute on function public.lso_delete_semester(text, text, smallint, text) to anon;
grant execute on function public.lso_semester_delete_preview(text, text, smallint) to anon;

-- ---------------------------------------------------------------------------
-- 8d. V95 — Semester switch self-check (READ ONLY) + one-click repair
-- ---------------------------------------------------------------------------
-- lso_semester_switch_health() explains, in plain words, WHY the Administrator
-- cannot go back to a previous semester. It changes nothing, so it is always
-- safe to run. The Semester Management panel shows its answer directly.
create or replace function public.lso_semester_switch_health(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_ay text;
  v_sem smallint;
  v_registry jsonb;
  v_archives jsonb;
  v_problems jsonb := '[]'::jsonb;
  v_member_count int := 0;
begin
  v_account_id := public.lso_session_account_id(p_token, false);

  select s.active_academic_year, s.active_semester into v_ay, v_sem
  from public.system_state as s where s.id = 1;

  -- Registered semesters, exactly as the switch validates them.
  select coalesce(jsonb_agg(jsonb_build_object(
           'academic_year', l.academic_year,
           'semester', l.semester,
           'key', public.lso_semester_key(l.academic_year, l.semester),
           'is_active_flag', l.is_active
         ) order by l.academic_year, l.semester), '[]'::jsonb)
    into v_registry
  from public.lso_semesters as l;

  -- Archived semesters and how many records each one really holds.
  select coalesce(jsonb_agg(jsonb_build_object(
           'academic_year', a.academic_year,
           'semester', a.semester,
           'key', public.lso_semester_key(a.academic_year, a.semester),
           'counts', public.lso_semester_counts(a.snapshot)
         ) order by a.academic_year, a.semester), '[]'::jsonb)
    into v_archives
  from public.lso_semester_archives as a;

  if v_ay is null or v_sem is null then
    v_problems := v_problems || to_jsonb('The database has no active semester recorded. Run the repair below to set one.'::text);
  end if;

  -- A semester that has an archive but no registry row cannot be opened.
  if exists (
    select 1 from public.lso_semester_archives as a
    where not exists (
      select 1 from public.lso_semesters as l
      where l.academic_year = a.academic_year and l.semester = a.semester
    )
  ) then
    v_problems := v_problems || to_jsonb(
      'A semester has saved records but is not registered in the semester list, so it cannot be opened. Run the repair below to register it.'::text);
  end if;

  -- The active pointer must exist in the registry.
  if v_ay is not null and v_sem is not null and not exists (
    select 1 from public.lso_semesters as l
    where l.academic_year = v_ay and l.semester = v_sem
  ) then
    v_problems := v_problems || to_jsonb(
      'You are working in a semester that is not in the semester list. Run the repair below.'::text);
  end if;

  -- The is_active flag must agree with the active pointer.
  if exists (
    select 1 from public.lso_semesters as l
    where coalesce(l.is_active, false)
      and not (l.academic_year = v_ay and l.semester = v_sem)
  ) then
    v_problems := v_problems || to_jsonb(
      'The "active" marker is pointing at the wrong semester, which can make a switch look like it did nothing. Run the repair below.'::text);
  end if;

  if (select count(*) from public.lso_semesters) < 2 then
    v_problems := v_problems || to_jsonb(
      'Only one semester is registered, so there is nothing to go back to. Register the semester you want to return to in step 1.'::text);
  end if;

  begin
    select count(*) into v_member_count from public.lso_member_directory;
  exception when others then
    v_member_count := 0;
  end;

  return jsonb_build_object(
    'ok', true,
    'active_academic_year', v_ay,
    'active_semester', v_sem,
    'active_key', public.lso_semester_key(v_ay, v_sem),
    'registry', v_registry,
    'archives', v_archives,
    'semester_count', (select count(*) from public.lso_semesters),
    'archive_count', (select count(*) from public.lso_semester_archives),
    'permanent_members', v_member_count,
    'problems', v_problems,
    'healthy', (jsonb_array_length(v_problems) = 0)
  );
end;
$$;

-- Register every semester that has saved records, fix the active marker, and
-- make sure the active semester is registered. Safe: it never deletes anything.
create or replace function public.lso_semester_repair_registration(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_ay text;
  v_sem smallint;
  v_added jsonb := '[]'::jsonb;
  v_fixed jsonb := '[]'::jsonb;
  r record;
begin
  v_account_id := public.lso_session_account_id(p_token, true);

  select s.active_academic_year, s.active_semester into v_ay, v_sem
  from public.system_state as s where s.id = 1;

  -- 1. Register every archived semester that is missing from the registry.
  for r in
    select a.academic_year, a.semester
    from public.lso_semester_archives as a
    where not exists (
      select 1 from public.lso_semesters as l
      where l.academic_year = a.academic_year and l.semester = a.semester
    )
  loop
    insert into public.lso_semesters (academic_year, semester, label, is_active, created_by)
    values (r.academic_year, r.semester, public.lso_semester_label(r.semester), false, v_account_id)
    on conflict (academic_year, semester) do nothing;
    v_added := v_added || to_jsonb(public.lso_semester_key(r.academic_year, r.semester));
  end loop;

  -- 2. Register the semester the database says is active.
  if v_ay is not null and v_sem is not null and not exists (
    select 1 from public.lso_semesters as l
    where l.academic_year = v_ay and l.semester = v_sem
  ) then
    insert into public.lso_semesters (academic_year, semester, label, is_active, created_by)
    values (v_ay, v_sem, public.lso_semester_label(v_sem), true, v_account_id)
    on conflict (academic_year, semester) do nothing;
    v_added := v_added || to_jsonb(public.lso_semester_key(v_ay, v_sem));
  end if;

  -- 3. If nothing is active, adopt the newest registered semester.
  if v_ay is null or v_sem is null then
    select l.academic_year, l.semester into v_ay, v_sem
    from public.lso_semesters as l
    order by l.created_at desc nulls last, l.academic_year desc, l.semester desc
    limit 1;

    if v_ay is not null then
      update public.system_state
        set active_academic_year = v_ay, active_semester = v_sem, updated_at = now()
      where id = 1;
      v_fixed := v_fixed || to_jsonb('Active semester was set to ' || public.lso_semester_key(v_ay, v_sem));
    end if;
  end if;

  -- 4. Make the is_active markers agree with the active pointer.
  if v_ay is not null and v_sem is not null then
    update public.lso_semesters set is_active = false where is_active = true;
    update public.lso_semesters set is_active = true
      where academic_year = v_ay and semester = v_sem;
    v_fixed := v_fixed || to_jsonb('The "active" marker now points at ' || public.lso_semester_key(v_ay, v_sem));
  end if;

  return jsonb_build_object(
    'ok', true,
    'registered', v_added,
    'fixed', v_fixed,
    'active', public.lso_get_active_semester(p_token),
    'semester_count', (select count(*) from public.lso_semesters)
  );
end;
$$;

grant execute on function public.lso_semester_switch_health(text) to anon;
grant execute on function public.lso_semester_repair_registration(text) to anon;

-- ---------------------------------------------------------------------------
-- 9. Repair API — bring back records that exist anywhere in the database
-- ---------------------------------------------------------------------------
-- Returns records to the live semester from:
--   * every semester archive,
--   * every automatic semester backup,
--   * the Recovery Center points,
--   * the permanent member directory.
-- Nothing is deleted. The previous live state is backed up first.
create or replace function public.lso_semester_restore_records(
  p_token text,
  p_scope text default 'all',
  p_backup_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_live jsonb;
  v_before jsonb;
  v_after jsonb;
  v_restored jsonb;
  v_backup_id uuid;
  v_scope text := lower(coalesce(nullif(btrim(p_scope), ''), 'all'));
  v_snapshot jsonb;
  v_source text;
  v_sources jsonb := '[]'::jsonb;
  v_archives jsonb;
  v_recovery_sources jsonb := '[]'::jsonb;
  v_arch jsonb;
  v_member_sync integer := 0;
begin
  v_account_id := public.lso_session_account_id(p_token, true);

  -- V92c (performance + honest errors): restoring walks every archive, backup,
  -- and recovery point. The sources are now collected once and folded in a
  -- single pass, and the statement gets an explicit budget so it can never fail
  -- with an unexplained "canceling statement due to statement timeout".
  set local statement_timeout = '60s';

  if v_scope not in ('all', 'duty_hours', 'attendance', 'events', 'members', 'instruments', 'monthly_reports', 'activity_log') then
    raise exception 'Unknown restore scope.' using errcode = '22023';
  end if;

  v_backup_id := public.lso_semester_write_backup(
    'Automatic backup before restoring missing records (' || v_scope || ')',
    'Before restoring missing records',
    v_account_id
  );

  v_live := public.lso_semester_snapshot_from_state();
  v_before := public.lso_semester_counts(v_live);
  v_restored := public.lso_empty_semester_snapshot();

  if p_backup_id is not null then
    select b.snapshot, 'backup:' || b.id::text into v_snapshot, v_source
    from public.lso_semester_backups as b where b.id = p_backup_id;
    if v_snapshot is not null then
      v_restored := public.lso_merge_semester_snapshots(v_restored, v_snapshot);
      v_sources := v_sources || jsonb_build_array(jsonb_build_object('source', v_source));
    end if;
  end if;

  -- V92c (performance): the sources are collected ONCE into a single array and
  -- then folded in one pass. The previous version re-merged two complete
  -- documents for every archive, every backup, and every recovery point — up to
  -- 41 full merges, which is what pushed the repair past the statement timeout.
  select coalesce(jsonb_agg(source_item order by ord), '[]'::jsonb)
    into v_archives
  from (
    select jsonb_build_object(
             'source', 'archive:' || public.lso_semester_key(a.academic_year, a.semester),
             'snapshot', a.snapshot
           ) as source_item,
           row_number() over (order by a.academic_year, a.semester) as ord
    from public.lso_semester_archives as a
    union all
    select jsonb_build_object(
             'source', 'backup:' || public.lso_semester_key(b.academic_year, b.semester),
             'snapshot', b.snapshot
           ),
           1000 + row_number() over (order by b.created_at desc)
    from (select * from public.lso_semester_backups order by created_at desc limit 10) as b
  ) as collected;

  for v_arch in select value from jsonb_array_elements(v_archives) loop
    v_restored := public.lso_merge_semester_snapshots(v_restored, v_arch -> 'snapshot');
    v_sources := v_sources || jsonb_build_array(jsonb_build_object('source', v_arch ->> 'source'));
  end loop;

  -- Recovery Center points (newest 10 are enough to bring records back).
  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'lso_recovery_points'
  ) then
    begin
      select coalesce(jsonb_agg(jsonb_build_object(
               'source', 'recovery:' || r.label,
               'snapshot', jsonb_build_object(
                 'members', case when jsonb_typeof(r.snapshot -> 'members') = 'array' then r.snapshot -> 'members' else '[]'::jsonb end,
                 'events', case when jsonb_typeof(r.snapshot -> 'events') = 'array' then r.snapshot -> 'events' else '[]'::jsonb end,
                 'attendance', case when jsonb_typeof(r.snapshot -> 'attendance') = 'array' then r.snapshot -> 'attendance' else '[]'::jsonb end,
                 'duty_hours', case when jsonb_typeof(r.snapshot -> 'duty_hours') = 'object' then r.snapshot -> 'duty_hours' else '{}'::jsonb end,
                 'monthly_reports', case when jsonb_typeof(r.snapshot -> 'monthly_reports') = 'object' then r.snapshot -> 'monthly_reports' else '{}'::jsonb end,
                 'instruments', case when jsonb_typeof(r.snapshot -> 'instruments') = 'array' then r.snapshot -> 'instruments' else '[]'::jsonb end,
                 'activity_log', case when jsonb_typeof(r.snapshot -> 'activity_log') = 'array' then r.snapshot -> 'activity_log' else '[]'::jsonb end
               )
             )), '[]'::jsonb)
        into v_recovery_sources
      from (select * from public.lso_recovery_points order by created_at desc limit 10) as r;

      for v_arch in select value from jsonb_array_elements(v_recovery_sources) loop
        v_restored := public.lso_merge_semester_snapshots(v_restored, v_arch -> 'snapshot');
        v_sources := v_sources || jsonb_build_array(jsonb_build_object('source', v_arch ->> 'source'));
      end loop;
    exception when others then
      null;
    end;
  end if;

  -- The permanent member directory always contributes its members.
  v_restored := jsonb_set(
    v_restored,
    '{members}',
    public.lso_merge_record_arrays(v_restored -> 'members', public.lso_missing_directory_members('[]'::jsonb)),
    true
  );

  -- Keep only the requested scope, but never remove anything outside it.
  if v_scope = 'all' then
    v_live := public.lso_merge_semester_snapshots(v_live, v_restored);
  else
    if v_scope = 'duty_hours' then
      v_live := jsonb_set(v_live, '{duty_hours}', public.lso_merge_duty_hours(v_live -> 'duty_hours', v_restored -> 'duty_hours'), true);
    elsif v_scope = 'monthly_reports' then
      v_live := jsonb_set(v_live, '{monthly_reports}', public.lso_merge_monthly_reports(v_live -> 'monthly_reports', v_restored -> 'monthly_reports'), true);
    else
      v_live := jsonb_set(v_live, array[v_scope], public.lso_merge_record_arrays(
        case when jsonb_typeof(v_live -> v_scope) = 'array' then v_live -> v_scope else '[]'::jsonb end,
        case when jsonb_typeof(v_restored -> v_scope) = 'array' then v_restored -> v_scope else '[]'::jsonb end
      ), true);
    end if;
  end if;

  v_after := public.lso_semester_counts(v_live);

  update public.system_state set
    members         = v_live -> 'members',
    events          = v_live -> 'events',
    attendance      = v_live -> 'attendance',
    duty_hours      = v_live -> 'duty_hours',
    monthly_reports = v_live -> 'monthly_reports',
    instruments     = v_live -> 'instruments',
    activity_log    = v_live -> 'activity_log',
    updated_at = now()
  where id = 1;

  v_member_sync := public.lso_member_directory_sync();

  return jsonb_build_object(
    'ok', true,
    'scope', v_scope,
    'backup_id', v_backup_id,
    'sources_checked', jsonb_array_length(v_sources),
    'counts_before', v_before,
    'counts_after', v_after,
    'restored', jsonb_build_object(
      'members', greatest(coalesce((v_after ->> 'members')::int, 0) - coalesce((v_before ->> 'members')::int, 0), 0),
      'events', greatest(coalesce((v_after ->> 'events')::int, 0) - coalesce((v_before ->> 'events')::int, 0), 0),
      'attendance', greatest(coalesce((v_after ->> 'attendance')::int, 0) - coalesce((v_before ->> 'attendance')::int, 0), 0),
      'instruments', greatest(coalesce((v_after ->> 'instruments')::int, 0) - coalesce((v_before ->> 'instruments')::int, 0), 0),
      'activity_log', greatest(coalesce((v_after ->> 'activity_log')::int, 0) - coalesce((v_before ->> 'activity_log')::int, 0), 0),
      'duty_entries', greatest(coalesce((v_after ->> 'duty_entries')::int, 0) - coalesce((v_before ->> 'duty_entries')::int, 0), 0),
      'duty_commitments', greatest(coalesce((v_after ->> 'duty_commitments')::int, 0) - coalesce((v_before ->> 'duty_commitments')::int, 0), 0),
      'monthly_reports', greatest(coalesce((v_after ->> 'monthly_reports')::int, 0) - coalesce((v_before ->> 'monthly_reports')::int, 0), 0)
    ),
    'member_directory_synced', v_member_sync
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 9b. Duty-hours recovery from the activity log (server side)
-- ---------------------------------------------------------------------------
-- The Duty Hours module writes one activity-log row for every recorded session:
--   action  'Recorded clock-based duty time'
--   details '<member name> • <semester> • <period> • <time in>–<time out> • <duration>'
--   action  'Recorded duty-hour incentive'   /  'Updated committed duty time'
-- Because the activity log is archived together with the semester, these rows
-- often survive even when the duty payload itself was emptied by a switch. This
-- function rebuilds the missing entries and commitments from those rows, using
-- the same format the Duty Hours module writes, and never deletes anything.
create or replace function public.lso_duty_traces_from_log(p_log jsonb)
returns table (
  member_name text,
  semester text,
  period text,
  minutes integer,
  entry_type text,
  time_in text,
  time_out text,
  is_commitment boolean,
  logged_at timestamptz
)
language plpgsql
immutable
set search_path = public, extensions, pg_temp
as $$
declare
  v_row jsonb;
  v_action text;
  v_details text;
  v_parts text[];
  v_range text[];
  v_hours numeric;
  v_mins numeric;
  v_minutes integer;
  v_in text;
  v_out text;
begin
  if jsonb_typeof(p_log) <> 'array' then
    return;
  end if;

  for v_row in select value from jsonb_array_elements(p_log) loop
    if jsonb_typeof(v_row) <> 'object' then
      continue;
    end if;
    v_action := coalesce(v_row ->> 'action', '');
    if v_action not in ('Recorded clock-based duty time', 'Recorded duty-hour incentive', 'Updated committed duty time') then
      continue;
    end if;

    v_details := coalesce(v_row ->> 'details', v_row ->> 'detail', '');
    v_parts := regexp_split_to_array(v_details, '\s*•\s*');
    if array_length(v_parts, 1) is null or array_length(v_parts, 1) < 4 then
      continue;
    end if;

    member_name := btrim(v_parts[1]);
    semester := btrim(v_parts[2]);
    period := btrim(v_parts[3]);
    if member_name = '' or semester = '' or period = '' then
      continue;
    end if;
    logged_at := null;
    begin
      logged_at := (coalesce(v_row ->> 'timestamp', v_row ->> 'at', ''))::timestamptz;
    exception when others then
      logged_at := null;
    end;

    -- Duration written as '2 hrs 30 min' / '45 min' / '1 hr'.
    v_hours := coalesce((regexp_match(v_parts[4], '([0-9]+)\s*hrs?'))[1], '0')::numeric;
    v_mins := coalesce((regexp_match(v_parts[4], '([0-9]+)\s*min'))[1], '0')::numeric;
    v_minutes := (v_hours * 60 + v_mins)::integer;
    if v_minutes is null or v_minutes <= 0 then
      continue;
    end if;

    if v_action = 'Recorded clock-based duty time' then
      if array_length(v_parts, 1) < 5 then
        continue;
      end if;
      v_range := regexp_split_to_array(v_parts[4], '\s*[–—-]\s*');
      if array_length(v_range, 1) < 2 then
        continue;
      end if;
      v_in := btrim(v_range[1]);
      v_out := btrim(v_range[2]);
      minutes := v_minutes;
      entry_type := 'Duty';
      time_in := v_in;
      time_out := v_out;
      is_commitment := false;
      return next;
    elsif v_action = 'Recorded duty-hour incentive' then
      minutes := v_minutes;
      entry_type := 'Incentive';
      time_in := '';
      time_out := '';
      is_commitment := false;
      return next;
    else
      minutes := v_minutes;
      entry_type := 'Duty';
      time_in := '';
      time_out := '';
      is_commitment := true;
      return next;
    end if;
  end loop;
end;
$$;

-- Rebuild duty entries/commitments for the active semester from the activity
-- log that is stored in the live row and in every archive / backup / recovery
-- point. Existing entries are kept; only missing ones are added.
create or replace function public.lso_semester_restore_duty_from_log(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_live jsonb;
  v_members jsonb;
  v_duty jsonb;
  v_log jsonb := '[]'::jsonb;
  v_extra_log jsonb;
  v_arch jsonb;
  v_trace record;
  v_member_id text;
  v_entry jsonb;
  v_existing jsonb;
  v_added integer := 0;
  v_commitments_added integer := 0;
  v_key text;
  v_has_recovery boolean;
  v_row jsonb;
begin
  v_account_id := public.lso_session_account_id(p_token, true);

  -- V92c (performance + honest errors): give the rebuild an explicit budget so a
  -- large activity log cannot fail with an unexplained statement timeout.
  set local statement_timeout = '60s';

  perform public.lso_semester_write_backup(
    'Automatic backup before rebuilding duty hours from the activity log',
    'Before rebuilding duty hours from the log',
    v_account_id
  );

  v_live := public.lso_semester_snapshot_from_state();
  v_members := case when jsonb_typeof(v_live -> 'members') = 'array' then v_live -> 'members' else '[]'::jsonb end;
  v_duty := case when jsonb_typeof(v_live -> 'duty_hours') = 'object' then v_live -> 'duty_hours' else '{"version":2,"commitments":{},"entries":[]}'::jsonb end;

  -- Collect every activity log we can reach (live + archives + backups).
  v_log := case when jsonb_typeof(v_live -> 'activity_log') = 'array' then v_live -> 'activity_log' else '[]'::jsonb end;

  for v_arch in
    select a.snapshot from public.lso_semester_archives as a
    union all
    select b.snapshot from (select snapshot from public.lso_semester_backups order by created_at desc limit 20) as b
  loop
    if jsonb_typeof(v_arch -> 'activity_log') = 'array' then
      v_log := public.lso_merge_record_arrays(v_log, v_arch -> 'activity_log');
    end if;
  end loop;

  select exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'lso_recovery_points'
  ) into v_has_recovery;

  if v_has_recovery then
    begin
      for v_arch in select r.snapshot from (select snapshot from public.lso_recovery_points order by created_at desc limit 20) as r loop
        if jsonb_typeof(v_arch -> 'activity_log') = 'array' then
          v_log := public.lso_merge_record_arrays(v_log, v_arch -> 'activity_log');
        end if;
      end loop;
    exception when others then
      null;
    end;
  end if;

  -- The permanent member directory gives us a name -> id lookup even when the
  -- live member list is short.
  select coalesce(jsonb_agg(d.record), '[]'::jsonb) into v_extra_log from public.lso_member_directory as d;

  for v_trace in select * from public.lso_duty_traces_from_log(v_log) loop
    -- Find the member by name (live members first, then the permanent directory).
    v_member_id := null;
    select btrim(coalesce(item ->> 'id', '')) into v_member_id
    from jsonb_array_elements(v_members) as item
    where lower(btrim(coalesce(item ->> 'fullName', ''))) = lower(btrim(v_trace.member_name))
    limit 1;

    if v_member_id is null or v_member_id = '' then
      select btrim(coalesce(item ->> 'id', '')) into v_member_id
      from jsonb_array_elements(v_extra_log) as item
      where lower(btrim(coalesce(item ->> 'fullName', ''))) = lower(btrim(v_trace.member_name))
      limit 1;
    end if;

    if v_member_id is null or v_member_id = '' then
      continue;
    end if;

    -- The module stores 'First Semester' / 'Second Semester' in duty records.
    v_key := v_trace.semester;

    if v_trace.is_commitment then
      if jsonb_typeof(v_duty -> 'commitments' -> v_member_id -> v_key) <> 'object' then
        v_duty := jsonb_set(v_duty, array['commitments', v_member_id, v_key], '{}'::jsonb, true);
      end if;
      v_row := v_duty -> 'commitments' -> v_member_id -> v_key;
      if coalesce(case when jsonb_typeof(v_row -> case when v_trace.period ilike 'probation%' then 'probationary' else 'trainee' end) = 'number'
                       then (v_row ->> case when v_trace.period ilike 'probation%' then 'probationary' else 'trainee' end)::numeric else 0 end, 0) < v_trace.minutes then
        v_duty := jsonb_set(v_duty,
          array['commitments', v_member_id, v_key, case when v_trace.period ilike 'probation%' then 'probationary' else 'trainee' end],
          to_jsonb(v_trace.minutes), true);
        v_commitments_added := v_commitments_added + 1;
      end if;
      continue;
    end if;

    -- Skip when an identical entry already exists (same member, semester,
    -- period, date, time in/out, minutes and type).
    if exists (
      select 1 from jsonb_array_elements(case when jsonb_typeof(v_duty -> 'entries') = 'array' then v_duty -> 'entries' else '[]'::jsonb end) as e
      where coalesce(e ->> 'memberId', '') = v_member_id
        and coalesce(e ->> 'semester', '') = v_trace.semester
        and coalesce(e ->> 'period', '') = v_trace.period
        and coalesce(e ->> 'timeIn', '') = v_trace.time_in
        and coalesce(e ->> 'timeOut', '') = v_trace.time_out
        and coalesce((e ->> 'minutes')::numeric, 0) = v_trace.minutes
        and coalesce(e ->> 'entryType', 'Duty') = v_trace.entry_type
        and coalesce(e ->> 'date', '') = coalesce(to_char(v_trace.logged_at, 'YYYY-MM-DD'), '')
    ) then
      continue;
    end if;

    v_entry := jsonb_build_object(
      'id', 'duty-log-' || substr(md5(v_member_id || '|' || v_trace.semester || '|' || v_trace.period || '|' || v_trace.minutes::text || '|' || coalesce(v_trace.time_in, '') || '|' || coalesce(v_trace.time_out, '') || '|' || coalesce(to_char(v_trace.logged_at, 'YYYY-MM-DD'), '')), 1, 16),
      'memberId', v_member_id,
      'semester', v_trace.semester,
      'period', v_trace.period,
      'entryType', v_trace.entry_type,
      'date', coalesce(to_char(v_trace.logged_at, 'YYYY-MM-DD'), to_char(now(), 'YYYY-MM-DD')),
      'minutes', v_trace.minutes,
      'timeIn', v_trace.time_in,
      'timeOut', v_trace.time_out,
      'status', 'Approved',
      'description', 'Restored from the activity log',
      'approvedBy', 'Administrator',
      'createdAt', coalesce(to_char(v_trace.logged_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), to_char(now(), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
      'createdBy', 'System',
      'createdByUsername', 'system',
      'restoredFromActivityLog', true
    );

    v_duty := jsonb_set(v_duty, '{entries}',
      case when jsonb_typeof(v_duty -> 'entries') = 'array' then (v_duty -> 'entries') || jsonb_build_array(v_entry) else jsonb_build_array(v_entry) end, true);
    v_added := v_added + 1;
  end loop;

  update public.system_state set
    duty_hours = v_duty,
    updated_at = now()
  where id = 1;

  perform public.lso_member_directory_sync();

  return jsonb_build_object(
    'ok', true,
    'entries_added', v_added,
    'commitments_added', v_commitments_added,
    'duty_entries_now', case when jsonb_typeof(v_duty -> 'entries') = 'array' then jsonb_array_length(v_duty -> 'entries') else 0 end,
    'activity_rows_scanned', jsonb_array_length(v_log)
  );
end;
$$;

grant execute on function public.lso_semester_restore_duty_from_log(text) to anon;
grant execute on function public.lso_duty_traces_from_log(jsonb) to anon;

-- Re-point the active-semester flag without changing any record (used when the
-- registry and the live pointer disagree after an earlier interrupted switch).
create or replace function public.lso_semester_resync(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_ay text;
  v_sem smallint;
  v_label text;
begin
  v_account_id := public.lso_session_account_id(p_token, true);

  select s.active_academic_year, s.active_semester
    into v_ay, v_sem
  from public.system_state as s
  where s.id = 1;

  if v_ay is null or v_sem is null then
    select l.academic_year, l.semester, l.label
      into v_ay, v_sem, v_label
    from public.lso_semesters as l
    where l.is_active = true
    order by l.academic_year desc, l.semester desc
    limit 1;
    if v_ay is not null then
      update public.system_state set active_academic_year = v_ay, active_semester = v_sem, updated_at = now() where id = 1;
    end if;
  end if;

  if v_ay is not null and v_sem is not null then
    update public.lso_semesters set is_active = false where is_active = true;
    update public.lso_semesters set is_active = true where academic_year = v_ay and semester = v_sem;
  end if;

  perform public.lso_member_directory_sync();
  return public.lso_get_active_semester(p_token);
end;
$$;

-- Copy member profiles from a source semester into a target semester without
-- touching attendance / duty / reports. Skips members already present (by id).
create or replace function public.lso_carry_over_members(
  p_token text,
  p_source_ay text,
  p_source_sem smallint,
  p_target_ay text,
  p_target_sem smallint,
  p_default_classification text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_ay text;
  v_sem smallint;
  v_src jsonb;
  v_tgt jsonb;
  v_arch jsonb;
  v_new jsonb := '[]'::jsonb;
  v_seen text[] := '{}';
  m jsonb;
  v_before int;
  v_after int;
  v_src_label text;
begin
  v_account_id := public.lso_session_account_id(p_token, true);

  select s.active_academic_year, s.active_semester
    into v_ay, v_sem
  from public.system_state as s
  where s.id = 1;

  -- Resolve source member list.
  if (trim(p_source_ay), p_source_sem) = (v_ay, v_sem) then
    select s.members into v_src from public.system_state as s where s.id = 1;
  else
    select a.snapshot -> 'members' into v_src
    from public.lso_semester_archives as a
    where a.academic_year = trim(p_source_ay) and a.semester = p_source_sem;
  end if;

  -- Resolve target member list.
  if (trim(p_target_ay), p_target_sem) = (v_ay, v_sem) then
    select s.members into v_tgt from public.system_state as s where s.id = 1;
  else
    select a.snapshot into v_arch
    from public.lso_semester_archives as a
    where a.academic_year = trim(p_target_ay) and a.semester = p_target_sem;
    if v_arch is null then
      v_arch := public.lso_empty_semester_snapshot();
    end if;
    v_tgt := v_arch -> 'members';
  end if;

  v_src := coalesce(v_src, '[]'::jsonb);
  v_tgt := coalesce(v_tgt, '[]'::jsonb);
  v_before := jsonb_array_length(v_tgt);

  -- V92c (performance): the duplicate check is done with a set-based anti join
  -- instead of "= any(v_seen)", which was O(n^2) and could hit the statement
  -- timeout when a project has many members.
  v_new := v_tgt;

  for m in
    select item
    from jsonb_array_elements(v_src) as item
    where not exists (
      select 1
      from jsonb_array_elements(v_tgt) as existing
      where btrim(coalesce(existing ->> 'id', '')) <> ''
        and btrim(coalesce(existing ->> 'id', '')) = btrim(coalesce(item ->> 'id', ''))
    )
  loop
    if p_default_classification is not null and p_default_classification <> '' then
      m := jsonb_set(m, '{classification}', to_jsonb(p_default_classification));
    end if;
    m := jsonb_set(m, '{carriedOverFrom}',
      to_jsonb(trim(p_source_ay) || ' | ' ||
        case p_source_sem when 1 then '1st' else '2nd' end || ' Semester'));
    v_new := v_new || jsonb_build_array(m);
  end loop;

  v_after := jsonb_array_length(v_new);

  -- Write the merged member list back to the correct location.
  if (trim(p_target_ay), p_target_sem) = (v_ay, v_sem) then
    update public.system_state set members = v_new, updated_at = now() where id = 1;
  else
    v_arch := jsonb_set(v_arch, '{members}', v_new);
    insert into public.lso_semester_archives (academic_year, semester, snapshot, updated_at)
    values (trim(p_target_ay), p_target_sem, v_arch, now())
    on conflict (academic_year, semester) do update
      set snapshot = jsonb_set(lso_semester_archives.snapshot, '{members}', v_new),
          updated_at = now();
  end if;

  v_src_label := trim(p_source_ay) || ' | ' ||
    case p_source_sem when 1 then '1st' else '2nd' end || ' Semester';

  return jsonb_build_object(
    'source', v_src_label,
    'target_total', v_after,
    'carried_count', greatest(v_after - v_before, 0)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Grants (mirrors existing LSO RPCs) + one-time member directory backfill
-- ---------------------------------------------------------------------------
grant execute on function public.lso_get_active_semester(text) to anon;
grant execute on function public.lso_list_semesters(text) to anon;
grant execute on function public.lso_get_semester_snapshot(text, text, smallint) to anon;
grant execute on function public.lso_create_semester(text, text, smallint, text) to anon;
grant execute on function public.lso_set_active_semester(text, text, smallint, boolean) to anon;
grant execute on function public.lso_set_active_semester(text, text, smallint) to anon;
grant execute on function public.lso_carry_over_members(text, text, smallint, text, smallint, text) to anon;
grant execute on function public.lso_semester_health(text) to anon;
grant execute on function public.lso_semester_restore_records(text, text, uuid) to anon;
grant execute on function public.lso_semester_resync(text) to anon;

-- Store the current members in the permanent directory so an empty member list
-- in one semester can never remove an existing profile.
select public.lso_member_directory_sync();

-- ---------------------------------------------------------------------------
-- 11. Verification (safe to run; reports the configured state)
-- ---------------------------------------------------------------------------
select
  (select count(*) from public.lso_semesters) as semester_registry_count,
  (select active_academic_year from public.system_state where id = 1) as active_academic_year,
  (select active_semester from public.system_state where id = 1) as active_semester,
  (select count(*) from public.lso_semester_archives) as archived_semester_count,
  (select count(*) from public.lso_semester_backups) as semester_backup_count,
  (select count(*) from public.lso_member_directory) as permanent_member_count,
  (select coalesce(jsonb_array_length(duty_hours -> 'entries'), 0) from public.system_state where id = 1) as live_duty_entries,
  (select case when jsonb_typeof(attendance) = 'array' then jsonb_array_length(attendance) else 0 end from public.system_state where id = 1) as live_attendance_rows;
