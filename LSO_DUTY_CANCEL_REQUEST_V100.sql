-- ===========================================================================
-- LASALLIAN SYMPHONY ORCHESTRA
-- DUTY HOURS — CANCEL A PENDING DUTY REQUEST  (V100)
-- ---------------------------------------------------------------------------
-- WHAT THIS ADDS
--   A "Cancel" action for Trainee / Probationary accounts in
--   "Duty Request Status". Pressing it cancels their own Duty Hours request:
--
--     * the request disappears from the Administrator's
--       "Separate Punch Approval Queue", and
--     * it is never recorded in the Duty Hours ledger, because the ledger only
--       ever counts requests an Administrator has approved.
--
-- SAFETY RULES ENFORCED IN THE DATABASE (not just in the browser)
--   1. Only a Trainee/Probationary account may call it.
--   2. The request MUST belong to that account's own linked member record.
--      Nobody can ever cancel another person's request.
--   3. If an Administrator has ALREADY APPROVED the request, it is REFUSED.
--      Approved duty time is real recorded data and must not be removed this
--      way — ask the Administrator instead.
--   4. A request that already has credited minutes is REFUSED for the same
--      reason.
--   5. Cancelling is written to the activity log, so there is still a record
--      of who cancelled what and when. Only the request itself is removed.
--
-- WHAT THIS FILE DOES *NOT* DO
--   It contains NO insert, NO update and NO delete against your stored data.
--   It only creates two new functions. Not one existing member, account,
--   attendance record, duty entry, report, setting or log line is read,
--   changed, moved or removed when you run it.
--   It is safe to run more than once.
-- ===========================================================================

begin;

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Cancel a pending Duty Hours request owned by the signed-in Trainee member.
--
-- p_scope:
--     'request'  (default) cancel the whole request. The request is removed
--                completely, so it leaves the Administrator's queue and can
--                never reach the ledger.
--     'timeout'  cancel only a PENDING Time Out request, when the Time In has
--                already been approved. The approved Time In is untouched; the
--                member simply goes back to being timed in and may submit a new
--                Time Out.
-- ---------------------------------------------------------------------------
create or replace function public.lso_cancel_duty_request(
  p_token text,
  p_entry_id text,
  p_scope text default 'request'
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_account public.lso_accounts%rowtype;
  v_now timestamptz := clock_timestamp();
  v_scope text := lower(coalesce(nullif(btrim(p_scope), ''), 'request'));
  v_entry_id text := btrim(coalesce(p_entry_id, ''));
  v_member_id text;
  v_duty_hours jsonb;
  v_entries jsonb;
  v_target jsonb;
  v_time_in_status text;
  v_time_out_status text;
  v_minutes integer;
  v_in_reviewed boolean;
  v_out_reviewed boolean;
  v_next_entries jsonb;
  v_activity jsonb;
  v_activity_log jsonb;
  v_removed integer := 0;
begin
  v_account_id := public.lso_session_account_id(p_token, false);

  select * into v_account from public.lso_accounts where id = v_account_id;

  -- RULE 1: only a Trainee/Probationary account cancels its own request.
  if v_account.role <> 'Trainee/Probationary' then
    raise exception 'Only a Trainee/Probationary account may cancel its own Duty Hours request.' using errcode = '42501';
  end if;

  v_member_id := nullif(btrim(coalesce(v_account.member_id, '')), '');
  if v_member_id is null then
    raise exception 'This account is not linked to a member record.' using errcode = '42501';
  end if;

  if v_entry_id = '' then
    raise exception 'Choose the Duty Hours request you want to cancel.' using errcode = '22023';
  end if;

  if v_scope not in ('request', 'timeout') then
    raise exception 'Choose a valid cancellation.' using errcode = '22023';
  end if;

  select duty_hours, activity_log
  into v_duty_hours, v_activity_log
  from public.system_state
  where id = 1
  for update;

  if not found then
    raise exception 'The shared system state is missing.' using errcode = 'P0002';
  end if;

  if v_duty_hours is null or jsonb_typeof(v_duty_hours) <> 'object' then
    v_duty_hours := '{"version":7,"commitments":{},"entries":[]}'::jsonb;
  end if;
  v_entries := case when jsonb_typeof(v_duty_hours -> 'entries') = 'array'
    then v_duty_hours -> 'entries' else '[]'::jsonb end;

  select entry into v_target
  from jsonb_array_elements(v_entries) as entry
  where entry ->> 'id' = v_entry_id
  limit 1;

  if v_target is null then
    raise exception 'That Duty Hours request could not be found. It may already have been reviewed or removed.' using errcode = 'P0002';
  end if;

  -- RULE 2: the request must belong to this account's own member record.
  if coalesce(v_target ->> 'memberId', '') <> v_member_id then
    raise exception 'You can only cancel your own Duty Hours request.' using errcode = '42501';
  end if;

  v_time_in_status := coalesce(nullif(v_target ->> 'timeInApprovalStatus', ''),
    case when coalesce(v_target ->> 'approvalStatus', 'Approved') in ('Pending', 'Active') then 'Pending' else 'Approved' end);
  v_time_out_status := coalesce(nullif(v_target ->> 'timeOutApprovalStatus', ''),
    case
      when nullif(v_target ->> 'timeOut', '') is null then 'Not Submitted'
      when coalesce(v_target ->> 'approvalStatus', 'Approved') = 'Rejected' then 'Rejected'
      else 'Pending'
    end);
  v_minutes := coalesce(nullif(v_target ->> 'minutes', '')::numeric, 0)::integer;
  v_in_reviewed := nullif(v_target ->> 'timeInReviewedAt', '') is not null or nullif(v_target ->> 'timeInReviewedBy', '') is not null;
  v_out_reviewed := nullif(v_target ->> 'timeOutReviewedAt', '') is not null or nullif(v_target ->> 'timeOutReviewedBy', '') is not null;

  if v_scope = 'timeout' then
    -- Cancelling a PENDING Time Out only. The approved Time In is preserved.
    if nullif(v_target ->> 'timeOut', '') is null then
      raise exception 'There is no Time Out request to cancel.' using errcode = '22023';
    end if;
    if v_time_out_status = 'Approved' or v_out_reviewed then
      raise exception 'This Time Out has already been approved, so it cannot be cancelled. Ask the Administrator if it needs to be corrected.' using errcode = '42501';
    end if;

    select coalesce(jsonb_agg(
      case
        when entry ->> 'id' = v_entry_id then
          (entry
            || jsonb_build_object(
                 'timeOut', '',
                 'clockOutAt', '',
                 'minutes', 0,
                 'timeOutApprovalStatus', 'Not Submitted',
                 'timeOutRequestedAt', '',
                 'timeOutReviewedAt', '',
                 'timeOutReviewedBy', '',
                 'approvalStatus', case when v_time_in_status = 'Approved' then 'Active' else 'Pending' end
               ))
        else entry
      end
      order by ordinal_position
    ), '[]'::jsonb)
    into v_next_entries
    from jsonb_array_elements(v_entries) with ordinality as records(entry, ordinal_position);

    v_activity := jsonb_build_object(
      'id', gen_random_uuid()::text,
      'timestamp', v_now,
      'action', 'Cancelled Duty Time Out request',
      'category', 'Duty Hours',
      'details', coalesce(v_target ->> 'date', '') || ' • pending Time Out request cancelled by the member',
      'account', v_account.display_name,
      'username', v_account.username
    );
  else
    -- RULE 3 + 4: a request an Administrator has approved, or that already
    -- carries credited minutes, is real recorded data and is never removed here.
    if v_time_in_status = 'Approved' or v_in_reviewed then
      raise exception 'This Duty Hours request has already been approved, so it cannot be cancelled. Approved duty time is part of your official record — ask the Administrator if it needs to be corrected.' using errcode = '42501';
    end if;
    if v_time_out_status = 'Approved' or v_out_reviewed then
      raise exception 'This Duty Hours request has already been approved, so it cannot be cancelled. Ask the Administrator if it needs to be corrected.' using errcode = '42501';
    end if;
    if v_minutes > 0 then
      raise exception 'This Duty Hours request already has recorded time, so it cannot be cancelled. Ask the Administrator if it needs to be corrected.' using errcode = '42501';
    end if;

    -- Remove the request completely. It leaves the Administrator's approval
    -- queue and can never reach the Duty Hours ledger.
    select coalesce(jsonb_agg(entry order by ordinal_position), '[]'::jsonb)
    into v_next_entries
    from jsonb_array_elements(v_entries) with ordinality as records(entry, ordinal_position)
    where entry ->> 'id' is distinct from v_entry_id;

    get diagnostics v_removed = row_count;

    v_activity := jsonb_build_object(
      'id', gen_random_uuid()::text,
      'timestamp', v_now,
      'action', 'Cancelled Duty Hours request',
      'category', 'Duty Hours',
      'details', coalesce(v_target ->> 'date', '') || ' • ' || coalesce(nullif(v_target ->> 'timeIn', ''), 'no time') || ' • pending request cancelled by the member before review',
      'account', v_account.display_name,
      'username', v_account.username
    );
  end if;

  v_duty_hours := jsonb_set(v_duty_hours, '{entries}', v_next_entries, true);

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

-- ---------------------------------------------------------------------------
-- Read-only helper: may this request still be cancelled?
-- Changes nothing. The browser uses it to show or hide the Cancel button.
-- ---------------------------------------------------------------------------
create or replace function public.lso_duty_cancel_preview(
  p_token text,
  p_entry_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_account public.lso_accounts%rowtype;
  v_member_id text;
  v_duty_hours jsonb;
  v_entries jsonb;
  v_target jsonb;
  v_in_status text;
  v_out_status text;
  v_minutes integer;
  v_in_reviewed boolean;
  v_out_reviewed boolean;
  v_has_out boolean;
  v_can_request boolean := false;
  v_can_timeout boolean := false;
  v_reason text := '';
begin
  v_account_id := public.lso_session_account_id(p_token, false);
  select * into v_account from public.lso_accounts where id = v_account_id;

  if v_account.role <> 'Trainee/Probationary' then
    return jsonb_build_object('ok', true, 'can_cancel_request', false, 'can_cancel_timeout', false,
      'reason', 'Only a Trainee/Probationary account may cancel its own Duty Hours request.');
  end if;

  v_member_id := nullif(btrim(coalesce(v_account.member_id, '')), '');
  select duty_hours into v_duty_hours from public.system_state where id = 1;
  v_entries := case when jsonb_typeof(v_duty_hours -> 'entries') = 'array'
    then v_duty_hours -> 'entries' else '[]'::jsonb end;

  select entry into v_target
  from jsonb_array_elements(v_entries) as entry
  where entry ->> 'id' = btrim(coalesce(p_entry_id, ''))
  limit 1;

  if v_target is null then
    return jsonb_build_object('ok', true, 'exists', false, 'can_cancel_request', false, 'can_cancel_timeout', false,
      'reason', 'That Duty Hours request could not be found.');
  end if;

  if coalesce(v_target ->> 'memberId', '') <> coalesce(v_member_id, '') then
    return jsonb_build_object('ok', true, 'exists', true, 'can_cancel_request', false, 'can_cancel_timeout', false,
      'reason', 'You can only cancel your own Duty Hours request.');
  end if;

  v_in_status := coalesce(nullif(v_target ->> 'timeInApprovalStatus', ''),
    case when coalesce(v_target ->> 'approvalStatus', 'Approved') in ('Pending', 'Active') then 'Pending' else 'Approved' end);
  v_out_status := coalesce(nullif(v_target ->> 'timeOutApprovalStatus', ''),
    case
      when nullif(v_target ->> 'timeOut', '') is null then 'Not Submitted'
      when coalesce(v_target ->> 'approvalStatus', 'Approved') = 'Rejected' then 'Rejected'
      else 'Pending'
    end);
  v_minutes := coalesce(nullif(v_target ->> 'minutes', '')::numeric, 0)::integer;
  v_in_reviewed := nullif(v_target ->> 'timeInReviewedAt', '') is not null or nullif(v_target ->> 'timeInReviewedBy', '') is not null;
  v_out_reviewed := nullif(v_target ->> 'timeOutReviewedAt', '') is not null or nullif(v_target ->> 'timeOutReviewedBy', '') is not null;
  v_has_out := nullif(v_target ->> 'timeOut', '') is not null;

  if v_in_status = 'Approved' or v_in_reviewed or v_out_status = 'Approved' or v_out_reviewed or v_minutes > 0 then
    v_reason := 'This request has already been approved, so it cannot be cancelled. Ask the Administrator if it needs to be corrected.';
  else
    v_can_request := true;
  end if;

  if v_has_out and v_out_status <> 'Approved' and not v_out_reviewed then
    v_can_timeout := true;
  end if;

  return jsonb_build_object(
    'ok', true,
    'exists', true,
    'can_cancel_request', v_can_request,
    'can_cancel_timeout', v_can_timeout,
    'reason', v_reason,
    'time_in_status', v_in_status,
    'time_out_status', v_out_status
  );
end;
$$;

grant execute on function public.lso_cancel_duty_request(text, text, text) to anon, authenticated;
grant execute on function public.lso_duty_cancel_preview(text, text) to anon, authenticated;

commit;

-- Verification: both functions must be listed below.
select p.proname as function_name
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('lso_cancel_duty_request', 'lso_duty_cancel_preview')
order by p.proname;
