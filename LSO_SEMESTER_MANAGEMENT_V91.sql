-- ============================================================================
-- LSO Semester Management (V91)
-- ----------------------------------------------------------------------------
-- Adds the "Semester Management" capability: the Administrator can switch the
-- entire system between independent 1st / 2nd Semester record sets, organized
-- by academic year, without deleting, overwriting, or mixing any data.
--
-- Design (additive, safe to re-run):
--   * lso_semesters           -> registry of available semesters (AY + 1/2).
--   * system_state.active_*   -> the single global active semester pointer.
--   * lso_semester_archives   -> one independent full record set per semester,
--                                keyed by (academic_year, semester).
--   * Switching swaps the live system_state operational collections in/out of
--     the archive. Settings (permissions / maintenance) stay org-wide.
--   * Existing live data is preserved exactly as the initial 1st Semester.
--
-- Run this ONCE in Supabase SQL Editor AFTER the main installer
-- (LSO_SUPABASE_COMPLETE_INSTALL_V89.sql or later). It is idempotent.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Registry + archive tables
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

-- ---------------------------------------------------------------------------
-- 2. Active-semester pointer on system_state
-- ---------------------------------------------------------------------------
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
-- 3. Expose the active semester through the existing get-state contract
--    (additive: two extra fields the app can ignore until it consumes them)
-- ---------------------------------------------------------------------------
create or replace function public.lso_get_state(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_state jsonb;
begin
  v_account_id := public.lso_session_account_id(p_token, false);

  select jsonb_build_object(
    'id', state.id,
    'members', state.members,
    'events', state.events,
    'attendance', state.attendance,
    'duty_hours', state.duty_hours,
    'monthly_reports', state.monthly_reports,
    'instruments', state.instruments,
    'settings', state.settings,
    'activity_log', state.activity_log,
    'active_academic_year', state.active_academic_year,
    'active_semester', state.active_semester,
    'updated_at', state.updated_at
  ) into v_state
  from public.system_state as state
  where state.id = 1;

  return v_state;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Helpers
-- ---------------------------------------------------------------------------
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
    'members',       coalesce(s.members, '[]'::jsonb),
    'events',        coalesce(s.events, '[]'::jsonb),
    'attendance',    coalesce(s.attendance, '[]'::jsonb),
    'duty_hours',    coalesce(s.duty_hours, '{"version":2,"commitments":{},"entries":[]}'::jsonb),
    'monthly_reports', coalesce(s.monthly_reports, '{"version":1,"reports":{},"civilStatusByMember":{},"traineeFiles":{}}'::jsonb),
    'instruments',   coalesce(s.instruments, '[]'::jsonb),
    'activity_log',  coalesce(s.activity_log, '[]'::jsonb)
  )
  from public.system_state as s
  where s.id = 1;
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

create or replace function public.lso_semester_label(p_semester smallint)
returns text
language sql
immutable
set search_path = public, extensions, pg_temp
as $$
  select case p_semester when 1 then '1st Semester' when 2 then '2nd Semester' else 'Unknown Semester' end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Read API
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

  return jsonb_build_object(
    'academic_year', v_ay,
    'semester', v_sem,
    'label', v_label,
    'active', true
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
begin
  v_account_id := public.lso_session_account_id(p_token, false);

  return coalesce(
    (
      select jsonb_agg(
        jsonb_build_object(
          'academic_year', s.academic_year,
          'semester', s.semester,
          'label', s.label,
          'is_active', s.is_active,
          'created_at', s.created_at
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
  v_events jsonb;
  v_attendance jsonb;
  v_instruments jsonb;
  v_activity jsonb;
  v_duty jsonb;
  v_reports jsonb;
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

  v_members    := coalesce(v_snap -> 'members', '[]'::jsonb);
  v_events     := coalesce(v_snap -> 'events', '[]'::jsonb);
  v_attendance := coalesce(v_snap -> 'attendance', '[]'::jsonb);
  v_instruments:= coalesce(v_snap -> 'instruments', '[]'::jsonb);
  v_activity   := coalesce(v_snap -> 'activity_log', '[]'::jsonb);
  v_duty       := coalesce(v_snap -> 'duty_hours', '{"version":2,"commitments":{},"entries":[]}'::jsonb);
  v_reports    := coalesce(v_snap -> 'monthly_reports', '{"version":1,"reports":{},"civilStatusByMember":{},"traineeFiles":{}}'::jsonb);

  select coalesce(l.label, public.lso_semester_label(p_semester))
    into v_label
  from public.lso_semesters as l
  where l.academic_year = p_academic_year and l.semester = p_semester;

  return jsonb_build_object(
    'academic_year', p_academic_year,
    'semester', p_semester,
    'label', v_label,
    'is_active', v_is_active,
    'from_archive', (not v_is_active),
    'counts', jsonb_build_object(
      'members', jsonb_array_length(v_members),
      'events', jsonb_array_length(v_events),
      'attendance', jsonb_array_length(v_attendance),
      'instruments', jsonb_array_length(v_instruments),
      'activity_log', jsonb_array_length(v_activity),
      'duty_entries', jsonb_array_length(coalesce(v_duty -> 'entries', '[]'::jsonb)),
      'monthly_reports', (select count(*) from jsonb_object_keys(coalesce(v_reports -> 'reports', '{}'::jsonb)))
    ),
    'members_sample', (
      select jsonb_agg(jsonb_build_object(
        'id', m ->> 'id',
        'name', coalesce(m ->> 'fullName', m ->> 'name', m ->> 'displayName', '(unnamed)'),
        'classification', m ->> 'classification'
      ))
      from jsonb_array_elements(v_members) as m
      limit 50
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Administrator write API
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

  -- Ensure an archive bucket exists so "View" works and switching starts empty.
  insert into public.lso_semester_archives (academic_year, semester, snapshot, updated_at)
  values (trim(p_academic_year), p_semester, public.lso_empty_semester_snapshot(), now())
  on conflict (academic_year, semester) do nothing;

  return (
    select jsonb_build_object(
      'academic_year', s.academic_year,
      'semester', s.semester,
      'label', s.label,
      'is_active', s.is_active
    )
    from public.lso_semesters as s
    where s.academic_year = trim(p_academic_year) and s.semester = p_semester
  );
end;
$$;

-- Switch the global active semester. Archives the current live operational
-- collections, then loads the target semester's independent record set.
create or replace function public.lso_set_active_semester(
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
  v_snap jsonb;
begin
  v_account_id := public.lso_session_account_id(p_token, true);

  if p_academic_year is null or char_length(trim(p_academic_year)) = 0 then
    raise exception 'Academic year is required.' using errcode = '22023';
  end if;
  if p_semester not in (1, 2) then
    raise exception 'Semester must be 1 (1st Semester) or 2 (2nd Semester).' using errcode = '22023';
  end if;

  select exists (
    select 1 from public.lso_semesters as s
    where s.academic_year = trim(p_academic_year) and s.semester = p_semester
  ) into v_target_exists;
  if not v_target_exists then
    raise exception 'That semester has not been created yet. Create it first in Semester Management.'
      using errcode = '22023';
  end if;

  -- Current active pointer.
  select s.active_academic_year, s.active_semester
    into v_cur_ay, v_cur_sem
  from public.system_state as s
  where s.id = 1;

  -- Archive the CURRENT live operational collections (preserve history).
  insert into public.lso_semester_archives (academic_year, semester, snapshot, updated_at)
  select v_cur_ay, v_cur_sem, public.lso_semester_snapshot_from_state(), now()
  on conflict (academic_year, semester) do update
    set snapshot = excluded.snapshot, updated_at = now();

  -- Load the TARGET semester's record set (or an empty one if brand new).
  select a.snapshot into v_snap
  from public.lso_semester_archives as a
  where a.academic_year = trim(p_academic_year) and a.semester = p_semester;
  if v_snap is null then
    v_snap := public.lso_empty_semester_snapshot();
  end if;

  -- Write the target operational collections into the live row.
  -- Settings (permissions / maintenance) are intentionally left untouched.
  update public.system_state set
    members         = coalesce(v_snap -> 'members', '[]'::jsonb),
    events          = coalesce(v_snap -> 'events', '[]'::jsonb),
    attendance      = coalesce(v_snap -> 'attendance', '[]'::jsonb),
    duty_hours      = coalesce(v_snap -> 'duty_hours', '{"version":2,"commitments":{},"entries":[]}'::jsonb),
    monthly_reports = coalesce(v_snap -> 'monthly_reports', '{"version":1,"reports":{},"civilStatusByMember":{},"traineeFiles":{}}'::jsonb),
    instruments     = coalesce(v_snap -> 'instruments', '[]'::jsonb),
    activity_log    = coalesce(v_snap -> 'activity_log', '[]'::jsonb),
    active_academic_year = trim(p_academic_year),
    active_semester = p_semester,
    updated_at = now()
  where id = 1;

  -- Mark the target as the single active semester in the registry.
  -- (Two WHERE-guarded updates: some SQL layers reject UPDATE without WHERE.)
  update public.lso_semesters
  set is_active = false
  where is_active = true;

  update public.lso_semesters
  set is_active = true
  where academic_year = trim(p_academic_year) and semester = p_semester;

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

  -- Keep every existing target member.
  for m in select jsonb_array_elements(v_tgt) loop
    v_new := v_new || jsonb_build_array(m);
    if m ? 'id' then
      v_seen := v_seen || (m ->> 'id');
    end if;
  end loop;

  -- Add source members not already present in the target.
  for m in select jsonb_array_elements(v_src) loop
    if (m ? 'id') and (m ->> 'id' = any(v_seen)) then
      continue;
    end if;
    if p_default_classification is not null and p_default_classification <> '' then
      m := jsonb_set(m, '{classification}', to_jsonb(p_default_classification));
    end if;
    m := jsonb_set(m, '{carriedOverFrom}',
      to_jsonb(trim(p_source_ay) || ' | ' ||
        case p_source_sem when 1 then '1st' else '2nd' end || ' Semester'));
    v_new := v_new || jsonb_build_array(m);
    if m ? 'id' then
      v_seen := v_seen || (m ->> 'id');
    end if;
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
-- 7. Grant execution to the anon role (mirrors existing LSO RPCs)
-- ---------------------------------------------------------------------------
grant execute on function public.lso_get_active_semester(text) to anon;
grant execute on function public.lso_list_semesters(text) to anon;
grant execute on function public.lso_get_semester_snapshot(text, text, smallint) to anon;
grant execute on function public.lso_create_semester(text, text, smallint, text) to anon;
grant execute on function public.lso_set_active_semester(text, text, smallint) to anon;
grant execute on function public.lso_carry_over_members(text, text, smallint, text, smallint, text) to anon;

-- ---------------------------------------------------------------------------
-- 8. Verification (safe to run; reports the configured state)
-- ---------------------------------------------------------------------------
select
  (select count(*) from public.lso_semesters) as semester_registry_count,
  (select active_academic_year from public.system_state where id = 1) as active_academic_year,
  (select active_semester from public.system_state where id = 1) as active_semester,
  (select count(*) from public.lso_semester_archives) as archived_semester_count;
