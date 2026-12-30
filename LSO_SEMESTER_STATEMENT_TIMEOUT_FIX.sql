-- ============================================================================
-- LSO — SEMESTER / SHARED-STATE STATEMENT TIMEOUT FIX
-- Version 1 (2026-12-28)
-- ============================================================================
--
-- !! READ THIS FIRST — THIS FILE IS NOT THE ROOT-CAUSE FIX !!
--
--   This file only widens the statement budget. It does NOT make the slow
--   operation faster.
--
--   The real cause of "canceling statement due to statement timeout" was found
--   on 2026-12-30: public.lso_update_state_core() — the shared-state WRITER
--   that every module saves through — checked the non-Administrator protection
--   rules with O(n^2) nested scans over the whole JSONB collection, using full
--   JSONB document comparisons, on EVERY save. On a database with a few
--   thousand attendance rows one save needs minutes, and because the same
--   statement holds the single shared-state row lock the whole time, every
--   other writer queues behind it. That is why the website "timed out" as
--   soon as it got busy.
--
--   The fix is:  LSO_UPDATE_STATE_PERFORMANCE_FIX_V125.sql
--   Run that file FIRST (or instead). It makes the writer finish quickly.
--   This file may still be applied afterwards to widen the budget; it is
--   harmless and idempotent.
--
--   This file has NOT been removed or changed in any way. Only the note above
--   was added.
--
-- SYMPTOM
--   "Shared Database needs attention" / NET-CONNECTION-001 with
--   "canceling statement due to statement timeout". The operation did not
--   complete and nothing was deleted. It kept appearing even after
--   LSO_SEMESTER_MANAGEMENT_V91.sql was run in Supabase SQL Editor.
--
-- ROOT CAUSE (checked first, as requested)
--   LSO_SEMESTER_MANAGEMENT_V91.sql (V92c) gave only THREE functions an explicit
--   60-second statement budget (set local statement_timeout = '60s'):
--       lso_set_active_semester
--       lso_semester_restore_records
--       lso_semester_restore_duty_from_log
--   Every OTHER operation that reads or writes the large shared system_state
--   JSONB was left on Supabase's DEFAULT statement_timeout (~10s). On a project
--   with a few thousand attendance / duty / member rows these operations are
--   aborted by the default timeout before they finish. That is why the same
--   timeout error survived running V91: the V91 performance rewrites were
--   installed, but the operations that actually timed out were not the three
--   protected ones — they were the unprotected readers / previews / health
--   report / directory sync / backup writer, and the main state loader
--   lso_get_state that runs on every synchronization.
--
--   The unprotected operations are, in full:
--     lso_get_state                  (main shared-state loader, every sync)
--     lso_semester_write_backup     (writes a full snapshot backup)
--     lso_member_directory_sync     (row-by-row member directory sync)
--     lso_missing_directory_members (anti-join over the directory)
--     lso_get_active_semester
--     lso_list_semesters            (counts every semester's snapshot)
--     lso_get_semester_snapshot
--     lso_semester_health           (aggregates archives + backups)
--     lso_create_semester
--     lso_semester_switch_preview   (the "what will happen" wizard)
--     lso_delete_semester
--     lso_semester_delete_preview
--     lso_semester_repair_registration
--     lso_semester_resync
--     lso_carry_over_members
--
-- THIS FIX
--   Gives EVERY semester / shared-state operation the same 60-second budget
--   that V92c already uses. It does this with
--       ALTER FUNCTION ... SET statement_timeout = '60s'
--   which only sets the function-local execution parameter. NO function body
--   is re-defined, NO logic is changed, and NO stored data is read, written,
--   moved or deleted. The system is not affected — each operation is simply
--   allowed to finish instead of being killed by the default timeout.
--
-- SAFETY
--   * Idempotent: run it as many times as you like; it re-sets the same value.
--   * Read-only w.r.t. your data: no INSERT / UPDATE / DELETE / table change.
--   * Safe on a half-installed project: functions that do not exist yet are
--     skipped with a notice, never an error.
--   * Grants are untouched; only the execution budget changes.
--
-- HOW TO USE
--   1. Supabase -> SQL Editor -> New query.
--   2. Paste this ENTIRE file and press RUN.
--   3. Read the Notices panel: each line says SET or SKIP.
--   4. Run the verification query at the end of the file to confirm the budget
--      is applied.
--   5. Hard-refresh the app (Ctrl+F5) and try the semester operation again.
-- ============================================================================

do $lso_timeout_fix$
declare
  v_sigs  text[] := ARRAY[
    'public.lso_get_state(text)',
    'public.lso_semester_write_backup(text,text,uuid)',
    'public.lso_member_directory_sync()',
    'public.lso_missing_directory_members(jsonb)',
    'public.lso_get_active_semester(text)',
    'public.lso_list_semesters(text)',
    'public.lso_get_semester_snapshot(text,text,smallint)',
    'public.lso_semester_health(text)',
    'public.lso_create_semester(text,text,smallint,text)',
    'public.lso_semester_switch_preview(text,text,smallint)',
    'public.lso_delete_semester(text,text,smallint,text)',
    'public.lso_semester_delete_preview(text,text,smallint)',
    'public.lso_semester_repair_registration(text)',
    'public.lso_semester_resync(text)',
    'public.lso_carry_over_members(text,text,smallint,text,smallint,text)',
    'public.lso_set_active_semester(text,text,smallint,boolean)',
    'public.lso_semester_restore_records(text,text,uuid)',
    'public.lso_semester_restore_duty_from_log(text)'
  ];
  v_sig   text;
  v_i     int := 1;
  v_count int := 0;
begin
  raise notice '===================================================================';
  raise notice ' LSO SEMESTER / SHARED-STATE STATEMENT TIMEOUT FIX (read-only)';
  raise notice '===================================================================';
  raise notice ' Applying a 60s statement_timeout budget to every semester /';
  raise notice ' shared-state operation so none is killed by the default ~10s.';
  raise notice ' No function logic and no stored data is changed.';
  raise notice '';

  -- Each entry is the exact installed signature (schema + name + argument
  -- types). ALTER FUNCTION resolves it directly. Functions that are not yet
  -- installed are skipped with a notice so this never errors on a partial
  -- installation.
  while v_i <= array_length(v_sigs, 1) loop
    v_sig := v_sigs[v_i];
    if to_regprocedure(v_sig) is null then
      raise notice '  SKIP  (not installed yet): %', v_sig;
    else
      execute format('ALTER FUNCTION %s SET statement_timeout = %L', v_sig, '60s');
      v_count := v_count + 1;
      raise notice '  SET   60s budget : %', v_sig;
    end if;
    v_i := v_i + 1;
  end loop;

  raise notice '';
  raise notice ' Done. % function(s) now carry a 60-second statement budget.', v_count;
  raise notice '===================================================================';
end
$lso_timeout_fix$;

-- ============================================================================
-- VERIFICATION (read-only)
-- Shows the statement_timeout setting now attached to each function. A value
-- of "60s" means the budget is applied. NULL means it was skipped because the
-- function is not installed (run LSO_SEMESTER_MANAGEMENT_V91.sql first).
-- ============================================================================
select
  p.proname                                                        as function,
  (select x
     from unnest(coalesce(p.proconfig, '{}'::text[])) x
     where x like 'statement_timeout=%')                          as statement_timeout
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'lso_get_state',
    'lso_semester_write_backup',
    'lso_member_directory_sync',
    'lso_missing_directory_members',
    'lso_get_active_semester',
    'lso_list_semesters',
    'lso_get_semester_snapshot',
    'lso_semester_health',
    'lso_create_semester',
    'lso_semester_switch_preview',
    'lso_delete_semester',
    'lso_semester_delete_preview',
    'lso_semester_repair_registration',
    'lso_semester_resync',
    'lso_carry_over_members',
    'lso_set_active_semester',
    'lso_semester_restore_records',
    'lso_semester_restore_duty_from_log'
  )
order by p.proname;
