(() => {
  'use strict';

  const DUTY_KEY = 'lso_duty_hours_v1';
  window.__LSO_DUTY_HOURS_VERSION__ = 'v15-live-roster-device-performance';
  const SEMESTERS = ['First Semester', 'Second Semester'];
  const PERIODS = ['Trainee Period', 'Probationary Period'];
  const PUNCH_STATUSES = ['Not Submitted', 'Pending', 'Approved', 'Rejected', 'Cancelled'];
  const el = (id) => document.getElementById(id);
  const safeText = (value) => String(value ?? '').replace(/[&<>'"]/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
  }[character]));

  let activeSemester = 'First Semester';
  let selectedMemberId = '';
  let lastSelectionEventSignature = '';
  let selectedPeriod = 'Trainee Period';
  let overallPeriod = 'Trainee Period';
  let recordMode = 'Active';
  let searchTerm = '';

  function today() {
    // Duty records follow the orchestra's Philippines calendar date, not UTC.
    // Using a fixed IANA zone keeps the browser and Supabase validation aligned.
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Manila',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(new Date());
      const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
      return `${values.year}-${values.month}-${values.day}`;
    } catch {
      const date = new Date();
      const offset = date.getTimezoneOffset();
      return new Date(date.getTime() - offset * 60_000).toISOString().slice(0, 10);
    }
  }

  function uid(prefix = 'duty') {
    return window.crypto?.randomUUID
      ? window.crypto.randomUUID()
      : `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function currentAccount() {
    return window.LSOAuth?.getActiveAccount?.() || window.LSOCurrentAccount || null;
  }

  function canManageDutyHours() {
    return window.LSORoleAccess?.can?.('manageDutyHours') ?? ['Administrator', 'Membership'].includes(currentAccount()?.role);
  }

  function canReviewDutyPunches() {
    return window.LSORoleAccess?.can?.('reviewDutyPunches') ?? ['Administrator', 'Membership', 'General Secretary', 'Staff Account'].includes(currentAccount()?.role);
  }

  // Kept as an internal compatibility alias for management-only controls.
  function isAdmin() { return canManageDutyHours(); }

  function isTraineeAccount() {
    return currentAccount()?.role === 'Trainee/Probationary';
  }

  // V99 — WHO MAY CHANGE THE SEMESTER BY HAND.
  //
  // Semester Management sets one global semester for the whole organisation.
  // Trainee/Probationary accounts (and any other account the Administrator has
  // not authorised) must simply FOLLOW that global semester — they cannot
  // override it. Changing it by hand now requires the 'overrideSemesterView'
  // permission, which only the Administrator holds by default and can grant to
  // another role in the Role Permission Center.
  function canOverrideSemester() {
    const account = currentAccount();
    if (!account) return false;
    if (account.role === 'Administrator') return true;
    if (window.LSORoleAccess?.can) return window.LSORoleAccess.can('overrideSemesterView', account);
    return false;
  }

  function showSemesterOverrideDenied() {
    const message = 'The semester is set for the whole organisation by the Administrator.\n\n' +
      'Your account follows that semester automatically, so it cannot be changed here.\n\n' +
      'If you need to view a different semester, ask the Administrator to give your account the "Change the 1st/2nd Semester manually" permission in the Role Permission Center.';
    if (window.LSOApp?.showToast) window.LSOApp.showToast(message, true);
    else window.alert(message);
  }

  // Keep the on-screen 1st/2nd Semester buttons honest for accounts that may not
  // change them: disabled, dimmed, and labelled with the reason.
  function syncSemesterTogglePermission() {
    const allowed = canOverrideSemester();
    const toggle = el('dutySemesterToggle');
    if (toggle) {
      toggle.classList.toggle('lso-semester-locked', !allowed);
      toggle.setAttribute('aria-disabled', allowed ? 'false' : 'true');
      toggle.querySelectorAll('[data-duty-semester]').forEach((button) => {
        button.disabled = !allowed;
        if (!allowed) button.title = 'Set by the Administrator in Semester Management';
        else button.removeAttribute('title');
      });
    }
    const label = el('dutySemesterLabel');
    if (label && !allowed) label.title = 'Set by the Administrator in Semester Management';
    let note = el('dutySemesterLockedNote');
    if (!allowed && toggle && toggle.parentNode) {
      if (!note) {
        note = document.createElement('div');
        note.id = 'dutySemesterLockedNote';
        note.className = 'lso-semester-locked-note';
        toggle.parentNode.insertBefore(note, toggle.nextSibling);
      }
      note.textContent = 'The semester is set by the Administrator for all accounts.';
    } else if (note) {
      note.remove();
    }
  }

  function isStaffAccount() {
    return currentAccount()?.role === 'Staff Account';
  }

  function getMembers() {
    return window.LSOApp?.getMembers?.() || [];
  }

  function normalizeSemester(value) {
    return SEMESTERS.includes(value) ? value : 'First Semester';
  }

  function normalizePeriod(value) {
    return PERIODS.includes(value) ? value : 'Trainee Period';
  }

  function periodKey(period) {
    return normalizePeriod(period) === 'Probationary Period' ? 'probationary' : 'trainee';
  }

  function numberValue(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
  }

  function minuteValue(value) {
    return Math.round(numberValue(value));
  }

  function legacyHoursToMinutes(value) {
    return Math.round(numberValue(value) * 60);
  }

  function emptySemesterCommitment() {
    return { trainee: 0, probationary: 0 };
  }

  function defaultData() {
    return { version: 8, commitments: {}, entries: [], archiveExclusions: {} };
  }

  function normalizeCommitments(rawCommitments) {
    const result = {};
    if (!rawCommitments || typeof rawCommitments !== 'object' || Array.isArray(rawCommitments)) return result;

    Object.entries(rawCommitments).forEach(([memberId, raw]) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      const hasSemesterShape = SEMESTERS.some((semester) => raw[semester] && typeof raw[semester] === 'object');
      if (hasSemesterShape) {
        result[memberId] = {};
        SEMESTERS.forEach((semester) => {
          const source = raw[semester] && typeof raw[semester] === 'object' ? raw[semester] : {};
          result[memberId][semester] = {
            trainee: Math.max(0, minuteValue(source.trainee)),
            probationary: Math.max(0, minuteValue(source.probationary))
          };
        });
      } else {
        // Previous versions stored decimal hours without a semester. Preserve them in First Semester.
        result[memberId] = {
          'First Semester': {
            trainee: Math.max(0, legacyHoursToMinutes(raw.trainee)),
            probationary: Math.max(0, legacyHoursToMinutes(raw.probationary))
          },
          'Second Semester': emptySemesterCommitment()
        };
      }
      result[memberId].updatedAt = raw.updatedAt || '';
      result[memberId].updatedBy = raw.updatedBy || '';
    });
    return result;
  }

  function normalizeEntries(rawEntries) {
    if (!Array.isArray(rawEntries)) return [];
    return rawEntries.map((entry) => {
      const entryType = entry?.entryType === 'Incentive' ? 'Incentive' : 'Duty';
      let minutes;
      if (Number.isFinite(Number(entry?.minutes))) minutes = minuteValue(entry.minutes);
      else minutes = legacyHoursToMinutes(entry?.hours);
      if (entryType === 'Duty') minutes = Math.max(0, minutes);

      const legacyOverall = ['Active', 'Pending', 'Approved', 'Rejected'].includes(entry?.approvalStatus)
        ? entry.approvalStatus
        : 'Approved';
      const timeIn = entryType === 'Duty' ? String(entry?.timeIn || '') : '';
      const timeOut = entryType === 'Duty' ? String(entry?.timeOut || '') : '';
      // V99 — FIX FOR "IT NEVER APPROVED BUT MY SCREEN SAYS TIME IN APPROVED".
      //
      // ROOT CAUSE: when an entry had no timeInApprovalStatus value at all — which
      // is exactly what the old server-side Time In produced — this fallback fell
      // all the way through to 'Approved'. So a punch that NOBODY had ever
      // reviewed was displayed as approved, and because it was not 'Pending' it
      // never appeared in the Administrator's Separate Punch Approval Queue.
      // That is why requests looked stuck and were never approved.
      //
      // A missing status now means:
      //   * 'Pending'  when the punch was submitted but never reviewed, and
      //   * the historical 'Approved' ONLY for genuinely old records that were
      //     not created by the punch system and were already treated as approved.
      // No stored record is modified — this only corrects what is DISPLAYED and
      // what is offered for review.
      const wasSubmittedByPunch = Boolean(
        String(entry?.clockInAt || '') ||
        String(entry?.timeSource || '') ||
        String(entry?.submittedByAccountId || '') ||
        String(entry?.submittedByUsername || '')
      );
      const wasActuallyReviewed = Boolean(
        String(entry?.timeInReviewedAt || '') ||
        String(entry?.timeInReviewedBy || '')
      );
      let timeInApprovalStatus = PUNCH_STATUSES.includes(entry?.timeInApprovalStatus)
        ? entry.timeInApprovalStatus
        : entryType !== 'Duty' || !timeIn
          ? 'Not Submitted'
          : legacyOverall === 'Rejected' && !timeOut
            ? 'Rejected'
            : legacyOverall === 'Pending' && !timeOut
              ? 'Pending'
              // Never reviewed but submitted through the punch system -> it is
              // waiting for approval, it is NOT approved.
              : wasSubmittedByPunch && !wasActuallyReviewed
                ? 'Pending'
                : 'Approved';
      const wasTimeOutReviewed = Boolean(
        String(entry?.timeOutReviewedAt || '') ||
        String(entry?.timeOutReviewedBy || '')
      );
      let timeOutApprovalStatus = PUNCH_STATUSES.includes(entry?.timeOutApprovalStatus)
        ? entry.timeOutApprovalStatus
        : entryType !== 'Duty' || !timeOut
          ? 'Not Submitted'
          : legacyOverall === 'Rejected'
            ? 'Rejected'
            // V99: same correction as Time In. A Time Out that was submitted
            // through the punch system and never reviewed is PENDING, not
            // approved.
            : wasSubmittedByPunch && !wasTimeOutReviewed
              ? 'Pending'
              : legacyOverall === 'Approved'
                ? 'Approved'
                : 'Pending';

      let approvalStatus = legacyOverall;
      if (entryType === 'Duty') {
        if (timeInApprovalStatus === 'Rejected' || timeInApprovalStatus === 'Cancelled' || timeOutApprovalStatus === 'Rejected' || timeOutApprovalStatus === 'Cancelled') approvalStatus = 'Rejected';
        else if (timeInApprovalStatus !== 'Approved') approvalStatus = 'Pending';
        else if (timeOutApprovalStatus === 'Approved') approvalStatus = 'Approved';
        else approvalStatus = 'Active';
      }

      return {
        id: entry?.id || uid('duty-entry'),
        memberId: String(entry?.memberId || ''),
        semester: normalizeSemester(entry?.semester),
        period: normalizePeriod(entry?.period),
        entryType,
        date: entry?.date || today(),
        minutes,
        timeIn,
        timeOut,
        description: String(entry?.description || ''),
        category: String(entry?.category || ''),
        manualReason: String(entry?.manualReason || ''),
        correctionReason: String(entry?.correctionReason || ''),
        memberApprovers: String(entry?.memberApprovers || entry?.membersApproved || ''),
        clockInAt: String(entry?.clockInAt || ''),
        clockOutAt: String(entry?.clockOutAt || ''),
        timeSource: String(entry?.timeSource || ''),
        approvalStatus,
        timeInApprovalStatus,
        timeOutApprovalStatus,
        timeInRequestedAt: String(entry?.timeInRequestedAt || entry?.clockInAt || entry?.createdAt || ''),
        timeInReviewedAt: String(entry?.timeInReviewedAt || ''),
        timeInReviewedBy: String(entry?.timeInReviewedBy || ''),
        timeOutRequestedAt: String(entry?.timeOutRequestedAt || entry?.clockOutAt || entry?.submittedAt || ''),
        timeOutReviewedAt: String(entry?.timeOutReviewedAt || ''),
        timeOutReviewedBy: String(entry?.timeOutReviewedBy || ''),
        lastRejectedTimeOut: entry?.lastRejectedTimeOut && typeof entry.lastRejectedTimeOut === 'object' ? entry.lastRejectedTimeOut : null,
        punchAudit: Array.isArray(entry?.punchAudit) ? entry.punchAudit : [],
        submittedByAccountId: String(entry?.submittedByAccountId || ''),
        submittedByUsername: String(entry?.submittedByUsername || entry?.createdByUsername || ''),
        submittedByRole: String(entry?.submittedByRole || ''),
        approvedAt: String(entry?.approvedAt || ''),
        approvedBy: String(entry?.approvedBy || ''),
        rejectedAt: String(entry?.rejectedAt || ''),
        rejectedBy: String(entry?.rejectedBy || ''),
        reviewedAt: String(entry?.reviewedAt || ''),
        reviewedBy: String(entry?.reviewedBy || ''),
        submittedAt: String(entry?.submittedAt || ''),
        createdAt: entry?.createdAt || new Date().toISOString(),
        createdBy: String(entry?.createdBy || ''),
        createdByUsername: String(entry?.createdByUsername || '')
      };
    }).filter((entry) => entry.memberId && (
      entry.entryType === 'Duty' || entry.minutes !== 0
    ));
  }

  function normalizeData(raw) {
    const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
      version: 8,
      commitments: normalizeCommitments(data.commitments),
      entries: normalizeEntries(data.entries),
      archiveExclusions: data.archiveExclusions && typeof data.archiveExclusions === 'object' && !Array.isArray(data.archiveExclusions) ? { ...data.archiveExclusions } : {}
    };
  }

  function loadRawData() {
    try {
      return JSON.parse(window.LSOStorage?.getItem(DUTY_KEY) || '{}');
    } catch {
      return {};
    }
  }

  function loadData() {
    return normalizeData(loadRawData());
  }

  function persistData(data, activity = null) {
    // Write honesty: the caller must learn when the store refused the write so it never
    // reports success for a save that stored nothing (same contract as the attendance
    // save-honesty gates). A missing storage layer keeps the legacy non-fatal behavior.
    try {
      const normalized = normalizeData(data);
      if (window.LSOStorage?.setItem?.(DUTY_KEY, JSON.stringify(normalized)) === false) return false;
      window.dispatchEvent(new CustomEvent('lso:duty-hours-changed'));
      if (activity) window.LSOOperations?.logActivity?.(activity.action, 'Duty Hours', activity.details || '');
      return true;
    } catch {
      return false;
    }
  }

  function ensureDataMigration() {
    const raw = loadRawData();
    if (raw?.version === 8 || !isAdmin()) return;
    const normalized = normalizeData(raw);
    window.LSOStorage?.setItem(DUTY_KEY, JSON.stringify(normalized));
  }

  function getSemesterCommitment(data, memberId, semester) {
    const member = data.commitments?.[memberId] || {};
    const record = member[normalizeSemester(semester)] || {};
    return {
      trainee: Math.max(0, minuteValue(record.trainee)),
      probationary: Math.max(0, minuteValue(record.probationary))
    };
  }

  function getCommitment(data, memberId, semester, period) {
    return getSemesterCommitment(data, memberId, semester)[periodKey(period)];
  }

  function entriesFor(data, memberId, semester = '', period = '') {
    return data.entries.filter((entry) => entry.memberId === memberId &&
      (!semester || entry.semester === normalizeSemester(semester)) &&
      (!period || entry.period === normalizePeriod(period)));
  }

  function calculatePeriod(data, memberId, semester, period) {
    const allEntries = entriesFor(data, memberId, semester, period);
    const entries = allEntries.filter((entry) => entry.approvalStatus === 'Approved');
    const pendingEntries = allEntries.filter((entry) => entry.approvalStatus === 'Pending' || punchStatus(entry, 'TimeIn') === 'Pending' || punchStatus(entry, 'TimeOut') === 'Pending');
    const rejectedEntries = allEntries.filter((entry) => entry.approvalStatus === 'Rejected' || punchStatus(entry, 'TimeIn') === 'Rejected' || punchStatus(entry, 'TimeOut') === 'Rejected');
    const rendered = entries.filter((entry) => entry.entryType === 'Duty')
      .reduce((sum, entry) => sum + Math.max(0, minuteValue(entry.minutes)), 0);
    const incentives = entries.filter((entry) => entry.entryType === 'Incentive')
      .reduce((sum, entry) => sum + minuteValue(entry.minutes), 0);
    const committed = getCommitment(data, memberId, semester, period);
    const credited = rendered + incentives;
    const balance = committed - credited;
    const progress = committed > 0 ? Math.max(0, Math.min(100, Math.round((credited / committed) * 100))) : 0;
    return { semester: normalizeSemester(semester), period: normalizePeriod(period), committed, rendered, incentives, credited, balance, progress, entries, allEntries, pendingEntries, rejectedEntries };
  }

  function combineSummaries(items) {
    return items.reduce((result, item) => {
      result.committed += item.committed;
      result.rendered += item.rendered;
      result.incentives += item.incentives;
      result.credited += item.credited;
      result.balance += item.balance;
      result.entries.push(...item.entries);
      return result;
    }, { committed: 0, rendered: 0, incentives: 0, credited: 0, balance: 0, entries: [] });
  }

  function calculateSemester(data, memberId, semester) {
    const trainee = calculatePeriod(data, memberId, semester, 'Trainee Period');
    const probationary = calculatePeriod(data, memberId, semester, 'Probationary Period');
    return { semester: normalizeSemester(semester), trainee, probationary, combined: combineSummaries([trainee, probationary]) };
  }

  function calculateMember(data, memberId) {
    const first = calculateSemester(data, memberId, 'First Semester');
    const second = calculateSemester(data, memberId, 'Second Semester');
    return { first, second, academicYear: combineSummaries([first.combined, second.combined]) };
  }

  function splitMinutes(totalMinutes) {
    const value = Math.abs(minuteValue(totalMinutes));
    return { hours: Math.floor(value / 60), minutes: value % 60 };
  }

  function durationLabel(totalMinutes, signed = false) {
    const value = minuteValue(totalMinutes);
    const absolute = Math.abs(value);
    const hours = Math.floor(absolute / 60);
    const minutes = absolute % 60;
    const parts = [];
    if (hours) parts.push(`${hours} hr${hours === 1 ? '' : 's'}`);
    if (minutes || !parts.length) parts.push(`${minutes} min`);
    const prefix = signed ? (value > 0 ? '+' : value < 0 ? '−' : '') : value < 0 ? '−' : '';
    return `${prefix}${parts.join(' ')}`;
  }

  function dateLabel(value) {
    if (!value) return '—';
    const date = new Date(`${value}T00:00:00`);
    return Number.isNaN(date.getTime())
      ? String(value)
      : new Intl.DateTimeFormat('en-PH', { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
  }

  function balanceText(balance, committed = 0, credited = 0) {
    const value = minuteValue(balance);
    if (minuteValue(committed) === 0 && minuteValue(credited) === 0) return 'Not set';
    if (value === 0) return 'Completed';
    return value > 0 ? `${durationLabel(value)} remaining` : `${durationLabel(Math.abs(value))} excess`;
  }

  function balanceBadge(summary) {
    const unset = summary.committed === 0 && summary.credited === 0;
    const className = unset ? 'badge-gray' : summary.balance > 0 ? 'badge-gold' : 'badge-green';
    return `<span class="badge ${className}">${safeText(balanceText(summary.balance, summary.committed, summary.credited))}</span>`;
  }

  function memberHasPeriodData(data, memberId, period) {
    return SEMESTERS.some((semester) => getCommitment(data, memberId, semester, period) > 0) ||
      data.entries.some((entry) => entry.memberId === memberId && entry.period === period);
  }

  function isMembershipPeriod(member) {
    return member?.periodGroup === 'Membership Period' || member?.membershipStage === 'Regular Member';
  }

  function archiveExclusionKey(memberId, period) {
    return `${String(memberId || '')}:${normalizePeriod(period)}`;
  }

  function archiveIsExcluded(data, memberId, period) {
    return Boolean(data.archiveExclusions?.[archiveExclusionKey(memberId, period)]);
  }

  function currentDutyMember(member, period) {
    if (!member || member.periodGroup !== normalizePeriod(period)) return false;
    const status = String(member.memberStatus || member.status || member.currentStatus || '').trim().toLowerCase();
    return !['nonactive', 'inactive', 'loa', 'leave of absence', 'archived', 'removed'].includes(status);
  }

  function periodLifecycle(member, period, data) {
    const normalizedPeriod = normalizePeriod(period);
    const hasData = memberHasPeriodData(data, member.id, normalizedPeriod);
    const isCurrent = member.periodGroup === normalizedPeriod;
    const isMember = isMembershipPeriod(member);
    const excludedFromArchive = archiveIsExcluded(data, member.id, normalizedPeriod);
    const skippedProbationary = normalizedPeriod === 'Probationary Period' && Boolean(
      member.probationarySkipped || (isMember && member.regularMemberDate && !member.probationaryStartDate)
    );

    if (normalizedPeriod === 'Trainee Period') {
      const progressed = member.periodGroup === 'Probationary Period' || isMember;
      const eligible = isCurrent || progressed || Boolean(member.traineeStartDate) || hasData;
      const archived = eligible && !isCurrent && (progressed || hasData) && !excludedFromArchive;
      return { eligible, active: isCurrent, archived, skipped: false, excludedFromArchive, label: isCurrent ? 'Active' : archived ? 'Archived' : excludedFromArchive ? 'Removed from archive' : 'Not started' };
    }

    const eligible = isCurrent || isMember || Boolean(member.probationaryStartDate) || skippedProbationary || hasData;
    const archived = eligible && !isCurrent && (isMember || skippedProbationary || hasData) && !excludedFromArchive;
    return {
      eligible,
      active: isCurrent,
      archived,
      skipped: skippedProbationary,
      excludedFromArchive,
      label: isCurrent ? 'Active' : skippedProbationary && archived ? 'Skipped • Archived' : archived ? 'Archived' : excludedFromArchive ? 'Removed from archive' : 'Not started'
    };
  }

  function rosterMembers(data, period, applySearch = true, mode = recordMode) {
    const query = applySearch ? searchTerm.trim().toLowerCase() : '';
    const requestedMode = isStaffAccount() ? 'Active' : mode;
    return getMembers()
      .filter((member) => {
        if (isStaffAccount()) return currentDutyMember(member, period);
        const lifecycle = periodLifecycle(member, period, data);
        if (!lifecycle.eligible) return false;
        if (requestedMode === 'Active') return lifecycle.active;
        if (requestedMode === 'Archive') return lifecycle.archived;
        return lifecycle.active || lifecycle.archived;
      })
      .filter((member) => !query || [member.fullName, member.membershipId, member.studentNumber]
        .some((value) => String(value || '').toLowerCase().includes(query)))
      .sort((a, b) => String(a.fullName).localeCompare(String(b.fullName)));
  }

  function lifecycleBadge(lifecycle) {
    const className = lifecycle.active ? 'active' : lifecycle.skipped ? 'skipped' : 'archived';
    return `<span class="duty-record-state ${className}">${safeText(lifecycle.label)}</span>`;
  }

  function rosterButton(member, period, data) {
    const summary = calculatePeriod(data, member.id, activeSemester, period);
    const selected = member.id === selectedMemberId && period === selectedPeriod;
    const initials = String(member.fullName || 'M').split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
    const lifecycle = periodLifecycle(member, period, data);
    const removeAction = recordMode === 'Archive' && canManageDutyHours()
      ? `<button class="duty-archive-delete-button" data-duty-archive-delete="${safeText(member.id)}" data-duty-archive-period="${safeText(period)}" type="button" aria-label="Remove ${safeText(member.fullName)} from ${safeText(period)} archive">Remove from Archive</button>`
      : '';
    return `<div class="duty-roster-person-shell${selected ? ' active' : ''}">
      <button class="duty-roster-person${selected ? ' active' : ''}${lifecycle.archived ? ' archived-record' : ''}${lifecycle.skipped ? ' skipped-record' : ''}" data-duty-member="${safeText(member.id)}" data-duty-roster-period="${safeText(period)}" type="button">
        <span class="member-avatar">${safeText(initials)}</span>
        <span class="duty-roster-person-copy"><strong>${safeText(member.fullName)}</strong><small>${safeText(member.membershipId || member.studentNumber || 'No ID')}</small>${lifecycleBadge(lifecycle)}</span>
        <span class="duty-roster-balance ${summary.balance <= 0 && summary.committed > 0 ? 'complete' : ''}">${safeText(balanceText(summary.balance, summary.committed, summary.credited))}</span>
      </button>${removeAction}
    </div>`;
  }

  function deleteArchivedPeriod(memberId, period) {
    if (!canManageDutyHours() || recordMode !== 'Archive') return;
    const normalizedPeriod = normalizePeriod(period);
    const member = getMembers().find((item) => item.id === memberId);
    if (!member) return;
    const confirmed = window.confirm(`Remove ${member.fullName} from the ${normalizedPeriod} archive?\n\nThis removes only that archived Duty Hours period, including its archived commitment and ledger entries. The member profile and the other Duty Hours period remain unchanged.`);
    if (!confirmed) return;
    const reason = window.prompt('Enter the reason for removing this archived Duty Hours record:');
    if (reason === null) return;
    if (reason.trim().length < 3) return window.LSOApp?.showToast?.('A clear removal reason is required.', true);
    const data = loadData();
    data.entries = data.entries.filter((entry) => !(entry.memberId === memberId && entry.period === normalizedPeriod));
    const key = periodKey(normalizedPeriod);
    if (data.commitments?.[memberId]) {
      SEMESTERS.forEach((semester) => {
        if (data.commitments[memberId][semester]) data.commitments[memberId][semester][key] = 0;
      });
    }
    data.archiveExclusions ||= {};
    data.archiveExclusions[archiveExclusionKey(memberId, normalizedPeriod)] = {
      memberId,
      period: normalizedPeriod,
      removedAt: new Date().toISOString(),
      removedBy: currentAccount()?.displayName || currentAccount()?.username || 'Administrator',
      reason: reason.trim()
    };
    if (!persistData(data, { action: 'Removed archived Duty Hours period', details: `${member.fullName} • ${normalizedPeriod} • ${reason.trim()}` })) {
      window.LSOApp?.showToast?.('The archive removal could not be saved on this device — nothing was removed.', true);
      renderAll();
      return;
    }
    if (selectedMemberId === memberId && selectedPeriod === normalizedPeriod) {
      selectedMemberId = '';
      selectedPeriod = 'Trainee Period';
    }
    window.LSOApp?.showToast?.(`${member.fullName} was removed from the ${normalizedPeriod} archive.`);
    renderAll();
  }

  function renderRosters() {
    if (isStaffAccount()) recordMode = 'Active';
    const data = loadData();
    document.body?.classList.toggle('duty-staff-view', isStaffAccount());
    const monitorPanel = el('dutyRosterMonitorPanel');
    if (monitorPanel) monitorPanel.classList.toggle('hidden', isTraineeAccount());
    const trainee = rosterMembers(data, 'Trainee Period');
    const probationary = rosterMembers(data, 'Probationary Period');
    const currentTrainee = rosterMembers(data, 'Trainee Period', false, 'Active');
    const currentProbationary = rosterMembers(data, 'Probationary Period', false, 'Active');
    const modeLabel = recordMode === 'Archive' ? 'archived' : 'active';
    if (el('dutyTraineeCount')) el('dutyTraineeCount').textContent = trainee.length;
    if (el('dutyProbationaryCount')) el('dutyProbationaryCount').textContent = probationary.length;
    [
      ['printDutyTraineeMembers', currentTrainee, 'current Trainee members'],
      ['printDutyTraineeMonthly', currentTrainee, 'current Trainee monthly records'],
      ['printDutyProbationaryMembers', currentProbationary, 'current Probationary members'],
      ['printDutyProbationaryMonthly', currentProbationary, 'current Probationary monthly records']
    ].forEach(([buttonId, records, description]) => {
      const button = el(buttonId);
      if (!button) return;
      button.disabled = records.length === 0;
      button.title = records.length ? `Print ${records.length} ${description}` : `No ${description} are available`;
    });
    if (el('dutyArchiveNotice')) el('dutyArchiveNotice').classList.toggle('hidden', recordMode !== 'Archive');
    document.querySelectorAll('[data-duty-record-mode]').forEach((button) => button.classList.toggle('active', button.dataset.dutyRecordMode === recordMode));
    if (el('dutyTraineeRoster')) el('dutyTraineeRoster').innerHTML = trainee.length
      ? trainee.map((member) => rosterButton(member, 'Trainee Period', data)).join('')
      : `<div class="roster-empty"><strong>No ${modeLabel} Trainee records</strong><small>${recordMode === 'Archive' ? 'Trainee records move here after progression.' : 'Current Trainee members will appear here.'}</small></div>`;
    if (el('dutyProbationaryRoster')) el('dutyProbationaryRoster').innerHTML = probationary.length
      ? probationary.map((member) => rosterButton(member, 'Probationary Period', data)).join('')
      : `<div class="roster-empty"><strong>No ${modeLabel} Probationary records</strong><small>${recordMode === 'Archive' ? 'Completed or skipped Probationary records move here.' : 'Current Probationary members will appear here.'}</small></div>`;
  }

  function summaryStat(label, value, helper = '') {
    return `<div><span>${safeText(label)}</span><strong>${safeText(value)}</strong>${helper ? `<small>${safeText(helper)}</small>` : ''}</div>`;
  }

  function progressCard(summary) {
    return `<article class="duty-focus-card">
      <div class="duty-focus-heading"><div><p class="eyebrow">${safeText(summary.semester)}</p><h4>${safeText(summary.period)}</h4></div>${balanceBadge(summary)}</div>
      <div class="duty-progress-track"><span style="width:${summary.progress}%"></span></div>
      <div class="duty-focus-stats">
        ${summaryStat('Committed', durationLabel(summary.committed))}
        ${summaryStat('Rendered', durationLabel(summary.rendered))}
        ${summaryStat('Incentives', durationLabel(summary.incentives, true), 'Net adjustment')}
        ${summaryStat('Credited', durationLabel(summary.credited), summary.pendingEntries?.length ? `${summary.pendingEntries.length} pending approval` : '')}
      </div>
    </article>`;
  }

  function linkedMember() {
    const account = currentAccount();
    if (!account?.memberId) return null;
    return getMembers().find((member) => member.id === account.memberId) || null;
  }

  function validIsoDate(value) {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
  }

  function memberPeriodOnDate(member, dateValue = today()) {
    if (!member || !validIsoDate(dateValue)) return '';
    const onDate = String(dateValue);
    const traineeStart = validIsoDate(member.traineeStartDate)
      ? member.traineeStartDate
      : validIsoDate(member.dateRegistered) ? member.dateRegistered : '';
    const probationaryStart = validIsoDate(member.probationaryStartDate) ? member.probationaryStartDate : '';
    const membershipStart = validIsoDate(member.regularMemberDate)
      ? member.regularMemberDate
      : validIsoDate(member.membershipStartDate) ? member.membershipStartDate : '';
    const skipped = member.probationarySkipped === true || ['true', '1', 'yes'].includes(String(member.probationarySkipped || '').toLowerCase());
    const hasTimeline = Boolean(traineeStart || probationaryStart || membershipStart);

    if (membershipStart && onDate >= membershipStart) return 'Membership Period';
    if (!skipped && probationaryStart && onDate >= probationaryStart) return 'Probationary Period';
    if (traineeStart && onDate >= traineeStart) return 'Trainee Period';
    if (hasTimeline) return '';

    if (PERIODS.includes(member.periodGroup)) return member.periodGroup;
    if (member.membershipStage === 'Trainee') return 'Trainee Period';
    if (member.membershipStage === 'Probationary') return 'Probationary Period';
    return '';
  }

  function activeMemberPeriod(member) {
    const period = memberPeriodOnDate(member, today());
    return PERIODS.includes(period) ? period : '';
  }

  function approvalBadge(status) {
    const normalized = ['Active', 'Pending', 'Approved', 'Rejected'].includes(status) ? status : 'Approved';
    const label = normalized === 'Active' ? 'Time In approved' : normalized;
    return `<span class="badge approval-status-badge ${normalized.toLowerCase()}">${safeText(label)}</span>`;
  }

  function normalizePunchStatus(value) {
    return PUNCH_STATUSES.includes(value) ? value : 'Not Submitted';
  }

  function punchStatus(entry, punchType) {
    return normalizePunchStatus(punchType === 'TimeOut' ? entry?.timeOutApprovalStatus : entry?.timeInApprovalStatus);
  }

  function punchStatusLabel(status) {
    if (status === 'Not Submitted') return 'Not submitted';
    if (status === 'Cancelled') return 'Cancelled';
    return status;
  }

  function punchBadge(status, label) {
    const normalized = normalizePunchStatus(status);
    const css = normalized.toLowerCase().replaceAll(' ', '-');
    return `<span class="duty-punch-status-chip ${safeText(css)}"><span class="duty-punch-chip-label">${safeText(label)}</span><strong class="duty-punch-chip-value">${safeText(punchStatusLabel(normalized))}</strong></span>`;
  }

  function sessionDisplayStatus(entry) {
    const inStatus = punchStatus(entry, 'TimeIn');
    const outStatus = punchStatus(entry, 'TimeOut');
    if (inStatus === 'Rejected' || inStatus === 'Cancelled') return { label: 'Time In rejected', className: 'rejected' };
    if (inStatus === 'Pending') return { label: entry.timeOut ? 'Both punches pending' : 'Time In pending', className: 'pending' };
    if (inStatus === 'Approved' && outStatus === 'Approved') return { label: 'Completed & credited', className: 'approved' };
    if (inStatus === 'Approved' && outStatus === 'Pending') return { label: 'Time Out pending', className: 'pending-out' };
    if (inStatus === 'Approved' && outStatus === 'Rejected') return { label: 'Time Out rejected', className: 'rejected-out' };
    if (inStatus === 'Approved') return { label: 'Officially timed in', className: 'active' };
    return { label: 'Awaiting review', className: 'pending' };
  }

  // ---------------------------------------------------------------------------
  // V100 — CANCEL A DUTY HOURS REQUEST.
  //
  // A Trainee/Probationary member can cancel their own request from the
  // "Duty Request Status" card. Cancelling removes it from the Administrator's
  // approval queue, and because the ledger only ever counts APPROVED requests,
  // a cancelled request is never recorded there.
  //
  // SAFETY — the Cancel button is offered ONLY when it is genuinely safe:
  //   * the request belongs to the signed-in member, and
  //   * no Administrator has approved any part of it, and
  //   * it carries no credited minutes.
  // Approved duty time is real recorded data, so it can never be removed from
  // here — the member is told to ask the Administrator instead.
  // The database enforces all of this as well, so it cannot be bypassed.
  // ---------------------------------------------------------------------------
  function cancelOptionsFor(entry) {
    if (!entry || !isTraineeAccount()) return { canCancelRequest: false, canCancelTimeOut: false, reason: '' };
    const inStatus = punchStatus(entry, 'TimeIn');
    const outStatus = punchStatus(entry, 'TimeOut');
    const minutes = Math.max(0, minuteValue(entry.minutes));
    const inReviewed = Boolean(String(entry.timeInReviewedAt || '') || String(entry.timeInReviewedBy || ''));
    const outReviewed = Boolean(String(entry.timeOutReviewedAt || '') || String(entry.timeOutReviewedBy || ''));
    const approved = inStatus === 'Approved' || inReviewed || outStatus === 'Approved' || outReviewed || minutes > 0;
    const canCancelRequest = !approved && (inStatus === 'Pending' || outStatus === 'Pending');
    const canCancelTimeOut = Boolean(entry.timeOut) && outStatus === 'Pending' && !outReviewed;
    const reason = approved
      ? 'This request has already been approved, so it cannot be cancelled here. Ask the Administrator if it needs to be corrected.'
      : '';
    return { canCancelRequest, canCancelTimeOut, reason };
  }

  async function cancelDutyRequest(entryId, scope) {
    const data = loadData();
    const entry = data.entries.find((item) => String(item.id) === String(entryId));
    if (!entry) { window.LSOApp?.showToast?.('That Duty Hours request could not be found.', true); return; }
    const options = cancelOptionsFor(entry);
    const cancellingTimeOut = scope === 'timeout';
    if (cancellingTimeOut ? !options.canCancelTimeOut : !options.canCancelRequest) {
      window.LSOApp?.showToast?.(options.reason || 'This request can no longer be cancelled.', true);
      renderAll();
      return;
    }

    const question = cancellingTimeOut
      ? 'Cancel your pending Time Out request?\n\nYour approved Time In is kept. You will go back to being timed in and can submit a new Time Out.'
      : 'Cancel this Duty Hours request?\n\n' +
        '• It will be removed from the Administrator\u2019s approval queue straight away.\n' +
        '• It will NOT be recorded in your Duty Hours ledger.\n' +
        '• No duty time will be credited for it.\n\n' +
        'This cannot be undone. Do you want to continue?';
    if (!window.confirm(question)) return;

    try {
      if (!window.LSOCloud?.cancelDutyRequest) throw new Error('The shared database connection is not ready. Refresh the page and try again.');
      await window.LSOCloud.cancelDutyRequest(entryId, cancellingTimeOut ? 'timeout' : 'request');
      window.LSOApp?.showToast?.(cancellingTimeOut
        ? 'Your Time Out request has been cancelled. Your approved Time In was kept.'
        : 'Your Duty Hours request has been cancelled. It was removed from the approval queue and will not be recorded in your ledger.');
    } catch (error) {
      const message = String(error?.message || error || 'Unknown error');
      window.LSOApp?.showToast?.(message, true);
    }
    try { await refreshDutyState({ announce: false }); } catch (e) { /* the normal refresh path covers it */ }
    renderAll();
  }

  function isOpenPunch(entry) {
    if (!entry || entry.entryType !== 'Duty' || entry.timeOut) return false;
    const inStatus = punchStatus(entry, 'TimeIn');
    return inStatus === 'Pending' || inStatus === 'Approved';
  }

  function activePunchEntry(data, memberId) {
    return data.entries
      .filter((entry) => entry.memberId === memberId && isOpenPunch(entry))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0] || null;
  }

  function pendingPunchRequests(data) {
    const requests = [];
    data.entries.forEach((entry) => {
      if (entry.entryType !== 'Duty') return;
      if (punchStatus(entry, 'TimeIn') === 'Pending') {
        requests.push({ entry, punchType: 'TimeIn', requestedAt: entry.timeInRequestedAt || entry.clockInAt || entry.createdAt || '' });
      }
      if (punchStatus(entry, 'TimeOut') === 'Pending') {
        requests.push({ entry, punchType: 'TimeOut', requestedAt: entry.timeOutRequestedAt || entry.clockOutAt || entry.submittedAt || '' });
      }
    });
    return requests.sort((a, b) => String(a.requestedAt).localeCompare(String(b.requestedAt)));
  }




  // V102 — FIX FOR THE RED "No active shared-database session." TOAST.
  //
  // ROOT CAUSE: the dashboard refreshes Duty Hours notifications on window focus
  // and when the tab becomes visible. If the page was hard-refreshed (Ctrl+F5),
  // the session token is restored a moment LATER than those first calls. So
  // loadSharedState() correctly refused with "No active shared-database
  // session." — but this catch turned that into a loud RED ERROR TOAST.
  //
  // Not being signed in yet is NOT a Duty Hours error. It is a normal, temporary
  // state. It now fails quietly, and Duty Hours refreshes itself as soon as the
  // session is available. A genuine failure while signed in is still reported,
  // but in plain language instead of a raw technical string.
  function hasSharedSession() {
    try { return Boolean(window.LSOCloud?.getSessionToken?.()); } catch (e) { return false; }
  }

  async function refreshDutyState({ announce = false, button = null } = {}) {
    // No session yet -> say nothing and try again when one appears.
    if (!hasSharedSession()) return false;
    const originalLabel = button?.textContent || '';
    if (button) {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      button.textContent = 'Refreshing…';
    }
    try {
      if (window.LSOCloud?.loadSharedState) await window.LSOCloud.loadSharedState({ quiet: true });
      else if (window.LSOCloud?.pollNow) await window.LSOCloud.pollNow();
      renderAll();
      if (announce) window.LSOApp?.showToast?.('Duty Hours requests refreshed from the shared database.');
      return true;
    } catch (error) {
      const raw = String(error?.message || '');
      // The session disappeared mid-refresh (expired / signed out). Quiet.
      if (/no active shared-database session|session expired|invalid session|log in again/i.test(raw)) return false;
      window.LSOApp?.showToast?.('Duty Hours could not be refreshed just now. Use Refresh to try again.', true);
      return false;
    } finally {
      if (button) {
        button.disabled = false;
        button.removeAttribute('aria-busy');
        button.textContent = originalLabel || 'Refresh';
      }
    }
  }

  function renderTodaySessions(data, member) {
    const container = el('dutyTodaySessions');
    const count = el('dutyTodaySessionsCount');
    const title = el('dutyTodaySessionsTitle');
    if (!container || !count) return;
    if (!member) {
      count.textContent = '0 sessions';
      if (title) title.textContent = 'Current and today’s punch requests';
      container.innerHTML = '<div class="empty-state compact-empty duty-session-empty"><h4>No linked member</h4><p>Ask the Administrator to link this account to your member record.</p></div>';
      return;
    }

    const todayValue = today();
    const memberDutyEntries = data.entries
      .filter((entry) => entry.memberId === member.id && entry.entryType === 'Duty');
    const openEntries = memberDutyEntries.filter(isOpenPunch);
    const todayEntries = memberDutyEntries.filter((entry) => entry.date === todayValue);
    const ids = new Set();
    const sessions = [...openEntries, ...todayEntries]
      .filter((entry) => {
        if (ids.has(entry.id)) return false;
        ids.add(entry.id);
        return true;
      })
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

    const openCount = openEntries.length;
    count.textContent = openCount
      ? `${openCount} open • ${todayEntries.length} today`
      : `${todayEntries.length} session${todayEntries.length === 1 ? '' : 's'} today`;
    if (title) title.textContent = openCount ? 'Current open request and today’s sessions' : 'Today’s punch requests and approvals';

    container.innerHTML = sessions.length ? sessions.map((entry) => {
      const display = sessionDisplayStatus(entry);
      const hasComputedDuration = Boolean(entry.timeIn && entry.timeOut);
      const outStatus = punchStatus(entry, 'TimeOut');
      const duration = outStatus === 'Approved'
        ? durationLabel(entry.minutes)
        : hasComputedDuration ? `${durationLabel(entry.minutes)} requested` : 'Waiting for Time Out';
      const range = entry.timeOut
        ? `${formatClockTime(entry.timeIn)} – ${formatClockTime(entry.timeOut)}`
        : `${formatClockTime(entry.timeIn)} – open`;
      const isOpen = isOpenPunch(entry);
      const dateContext = entry.date === todayValue ? 'Today' : dateLabel(entry.date);
      return `<article class="duty-today-session ${safeText(display.className)}${isOpen ? ' is-open-request' : ''}" data-duty-session-id="${safeText(entry.id)}">
        <header class="duty-session-card-header">
          <div class="duty-session-main-copy">
            <span class="duty-session-date-label">${safeText(dateContext)}</span>
            <strong class="duty-session-time-range">${safeText(range)}</strong>
            <small class="duty-session-description">${safeText(entry.description || 'No duty description entered')}</small>
          </div>
          <span class="duty-session-overall ${safeText(display.className)}">${safeText(display.label)}</span>
        </header>
        ${isOpen ? '<div class="duty-open-request-notice"><strong>This request is already saved.</strong><span>Submit Time Out when your duty ends. An assigned Duty Hours reviewer approves or rejects Time In and Time Out separately.</span></div>' : ''}
        <section class="duty-session-approval-section" aria-label="Punch approval status">
          <span class="duty-session-section-label">Approval status</span>
          <div class="duty-punch-status-row">${punchBadge(punchStatus(entry, 'TimeIn'), 'Time In')}${punchBadge(punchStatus(entry, 'TimeOut'), 'Time Out')}</div>
        </section>
        <div class="duty-session-summary-grid">
          <div><span>Duration</span><strong>${safeText(duration)}</strong></div>
          <div><span>Member/s Approved</span><strong>${safeText(entry.memberApprovers || 'Not provided')}</strong></div>
        </div>
        ${(() => {
          // V100: the Cancel action. Shown only where it is genuinely safe.
          const options = cancelOptionsFor(entry);
          const buttons = [];
          if (options.canCancelRequest) {
            buttons.push(`<button class="button button-danger duty-cancel-button" data-duty-cancel-request="${safeText(entry.id)}" type="button">Cancel</button>`);
          } else if (options.canCancelTimeOut) {
            buttons.push(`<button class="button button-danger duty-cancel-button" data-duty-cancel-timeout="${safeText(entry.id)}" type="button">Cancel Time Out request</button>`);
          }
          // Only explain why cancelling is unavailable when there is no button.
          if (!buttons.length) {
            return options.reason
              ? `<p class="duty-cancel-note">${safeText(options.reason)}</p>`
              : '';
          }
          const hint = options.canCancelRequest
            ? 'Cancelling removes this request from the approval queue. It will not be recorded in your Duty Hours ledger.'
            : 'Cancelling withdraws the pending Time Out request only. Your approved Time In is kept.';
          return `<footer class="duty-session-cancel-actions">${buttons.join('')}<small>${safeText(hint)}</small></footer>`;
        })()}
      </article>`;
    }).join('') : '<div class="empty-state compact-empty duty-session-empty"><h4>No duty request has been submitted today</h4><p>Press Submit Time In once. The saved request will immediately appear here while it waits for an assigned Duty Hours reviewer.</p></div>';
  }

  function renderSelfService() {
    const panel = el('dutySelfEntryPanel');
    if (!panel) return;
    const trainee = isTraineeAccount();
    panel.classList.toggle('hidden', !trainee);
    if (!trainee) return;

    const member = linkedMember();
    const currentPeriod = activeMemberPeriod(member);
    const data = loadData();
    const openEntry = member ? activePunchEntry(data, member.id) : null;
    const status = el('dutySelfAccountStatus');
    const timeInButton = el('dutySelfTimeInButton');
    const timeOutButton = el('dutySelfTimeOutButton');
    const description = el('dutySelfDescription');
    const approvers = el('dutySelfMemberApprovers');
    const heading = el('dutyPunchHeading');
    const helper = el('dutyPunchHelper');
    const contextPeriod = el('dutySelfPeriod');
    const contextSemester = el('dutySelfSemester');
    const contextDate = el('dutySelfDateLabel');
    const contextSession = el('dutySelfCurrentSession');

    if (contextPeriod) contextPeriod.textContent = currentPeriod || 'Not eligible';
    if (contextSemester) contextSemester.textContent = openEntry?.semester || activeSemester;
    if (contextDate) contextDate.textContent = dateLabel(today());

    const openInStatus = openEntry ? punchStatus(openEntry, 'TimeIn') : 'Not Submitted';
    if (contextSession) contextSession.textContent = openEntry
      ? `${formatClockTime(openEntry.timeIn)} • Time In ${punchStatusLabel(openInStatus)}`
      : 'No open punch';

    const accountEnabled = Boolean(member && PERIODS.includes(currentPeriod));
    if (timeInButton) timeInButton.disabled = !accountEnabled || Boolean(openEntry);
    if (timeOutButton) timeOutButton.disabled = !accountEnabled || !openEntry;
    if (description) description.disabled = !accountEnabled;
    if (approvers) approvers.disabled = !accountEnabled;

    if (openEntry) {
      if (heading) heading.textContent = openInStatus === 'Approved' ? 'Time In approved — submit Time Out when finished' : 'Time In awaiting an assigned Duty Hours reviewer';
      if (helper) helper.textContent = 'You may still submit your Time Out when you finish. Time Out will be reviewed separately and will not become official automatically.';
      if (description && !description.matches(':focus') && !description.value) description.value = openEntry.description || '';
      if (approvers && !approvers.matches(':focus') && !approvers.value) approvers.value = openEntry.memberApprovers || '';
    } else {
      if (heading) heading.textContent = 'Ready to submit Time In';
      if (helper) helper.textContent = 'Pressing the button creates a Time In request. It becomes official only after a role assigned to review Duty Hours punches approves it.';
    }

    renderTodaySessions(data, member);
    if (!status) return;

    if (!member) {
      status.innerHTML = '<div class="duty-self-status-warning"><strong>No member record is linked to this account.</strong><br>Ask the Administrator to open Accounts and link your username to your Trainee or Probationary member record.</div>';
      if (el('dutySelfAccountBadge')) el('dutySelfAccountBadge').textContent = 'Account not linked';
      return;
    }
    if (!currentPeriod) {
      status.innerHTML = `<div class="duty-self-status-warning"><strong>${safeText(member.fullName)} is not currently in the Trainee or Probationary Period.</strong><br>The account cannot record duty until the Administrator corrects the membership timeline or account link.</div>`;
      if (el('dutySelfAccountBadge')) el('dutySelfAccountBadge').textContent = 'Not eligible';
      return;
    }

    const memberEntries = entriesFor(data, member.id).filter((entry) => entry.entryType === 'Duty');
    const pendingPunches = pendingPunchRequests({ entries: memberEntries }).length;
    const credited = memberEntries.filter((entry) => entry.approvalStatus === 'Approved').length;
    const activeApproved = memberEntries.filter((entry) => entry.approvalStatus === 'Active').length;
    status.innerHTML = `<div class="duty-self-status-item"><span>Linked member</span><strong>${safeText(member.fullName)}</strong></div><div class="duty-self-status-item"><span>Current duty period</span><strong>${safeText(currentPeriod)}</strong></div><div class="duty-self-status-item"><span>Approval status</span><strong>${pendingPunches} pending punch${pendingPunches === 1 ? '' : 'es'} • ${activeApproved} officially timed in • ${credited} credited</strong></div>`;
    if (el('dutySelfAccountBadge')) el('dutySelfAccountBadge').textContent = openEntry
      ? openInStatus === 'Approved' ? 'Time In approved' : 'Time In pending'
      : pendingPunches ? `${pendingPunches} pending` : 'Ready';
    selectedMemberId = member.id;
    selectedPeriod = currentPeriod;
  }

  function renderApprovalQueue() {
    const panel = el('dutyApprovalPanel');
    const body = el('dutyApprovalTableBody');
    const count = el('dutyPendingApprovalCount');
    if (!panel || !body || !count) return;
    panel.classList.toggle('hidden', !canReviewDutyPunches());
    if (!canReviewDutyPunches()) return;
    const data = loadData();
    const members = getMembers();
    const pending = pendingPunchRequests(data);
    count.textContent = `${pending.length} pending punch${pending.length === 1 ? '' : 'es'}`;
    body.innerHTML = pending.length ? pending.map(({ entry, punchType, requestedAt }) => {
      const member = members.find((item) => item.id === entry.memberId);
      const isTimeOut = punchType === 'TimeOut';
      const inStatus = punchStatus(entry, 'TimeIn');
      const punchLabel = isTimeOut ? 'Time Out' : 'Time In';
      const requestedTime = isTimeOut ? entry.timeOut : entry.timeIn;
      const dependencyBlocked = isTimeOut && inStatus !== 'Approved';
      const duration = entry.timeIn && entry.timeOut ? durationLabel(entry.minutes) : 'Not available yet';
      const requestDate = requestedAt ? new Date(requestedAt) : null;
      const requestMeta = requestDate && !Number.isNaN(requestDate.getTime())
        ? requestDate.toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' })
        : `${dateLabel(entry.date)} ${formatClockTime(requestedTime)}`;
      return `<article class="duty-punch-review-card ${isTimeOut ? 'time-out' : 'time-in'}" data-review-entry-card="${safeText(entry.id)}-${safeText(punchType)}">
        <header class="duty-review-card-header">
          <div class="duty-review-member-copy">
            <span class="duty-review-type ${isTimeOut ? 'time-out' : 'time-in'}">${safeText(punchLabel)} request</span>
            <h4>${safeText(member?.fullName || 'Unknown member')}</h4>
            <small>@${safeText(entry.submittedByUsername || entry.createdByUsername || 'account')} • ${safeText(member?.membershipId || member?.studentNumber || entry.memberId)}</small>
          </div>
          ${punchBadge('Pending', punchLabel)}
        </header>
        <div class="duty-review-card-body">
          <section class="duty-review-time-block">
            <span>Requested server time</span>
            <strong>${safeText(formatClockTime(requestedTime) || requestedTime || '—')}</strong>
            <small>${safeText(requestMeta)}</small>
          </section>
          <section class="duty-review-details-grid" aria-label="Request details">
            <div><span>Session</span><strong>${safeText(entry.timeOut ? clockRangeLabel(entry) : `${formatClockTime(entry.timeIn)} – open`)}</strong></div>
            <div><span>Computed duration</span><strong>${safeText(duration)}</strong></div>
            <div><span>Semester / Period</span><strong>${safeText(entry.semester)} • ${safeText(entry.period)}</strong></div>
            <div><span>Other punch</span><strong>${safeText(isTimeOut ? `Time In: ${punchStatusLabel(inStatus)}` : `Time Out: ${punchStatusLabel(punchStatus(entry, 'TimeOut'))}`)}</strong></div>
          </section>
          <section class="duty-review-notes" aria-label="Optional request information">
            <div><span>Description</span><p>${safeText(entry.description || 'No description provided')}</p></div>
            <div><span>Member/s Approved</span><p>${safeText(entry.memberApprovers || 'Not provided')}</p></div>
          </section>
        </div>
        ${dependencyBlocked ? '<div class="duty-review-dependency"><strong>Approve Time In first.</strong><span>This Time Out request can be rejected now, but it cannot be approved until the linked Time In has been approved.</span></div>' : ''}
        <footer class="duty-review-card-actions"><button class="button button-primary" data-duty-punch-review="Approved" data-punch-type="${safeText(punchType)}" data-entry-id="${safeText(entry.id)}" type="button" ${dependencyBlocked ? 'disabled title="Approve the Time In request first"' : ''}>Approve ${safeText(punchLabel)}</button><button class="button button-danger" data-duty-punch-review="Rejected" data-punch-type="${safeText(punchType)}" data-entry-id="${safeText(entry.id)}" type="button">Reject ${safeText(punchLabel)}</button></footer>
      </article>`;
    }).join('') : '<div class="empty-state compact-empty duty-review-empty"><h4>No pending punch requests</h4><p>Separate Time In and Time Out requests will appear here for roles assigned to review Duty Hours punches.</p></div>';
  }

  function renderSelectedMember() {
    const data = loadData();
    const member = getMembers().find((item) => item.id === selectedMemberId);
    const summaryContainer = el('dutyHoursSummary');
    const adminControls = el('dutyHoursAdminControls');
    const ledgerSection = el('dutyLedgerSection');
    const printButton = el('printDutyHoursIndividual');
    if (!summaryContainer || !adminControls || !ledgerSection || !printButton) return;

    if (!member) {
      if (el('dutySelectedTitle')) el('dutySelectedTitle').textContent = isTraineeAccount() ? 'Duty Hours account is not linked' : 'Choose a Trainee or Probationary member';
      if (el('dutySelectedContext')) el('dutySelectedContext').textContent = isTraineeAccount() ? 'Ask the Administrator to link this account to your member record.' : 'The selected semester and period control every calculation below.';
      if (el('dutySelectedBadge')) { el('dutySelectedBadge').textContent = 'No selection'; el('dutySelectedBadge').className = 'badge badge-gray'; }
      summaryContainer.innerHTML = '<div class="dashboard-empty-state"><span>◷</span><strong>Select a name from either roster</strong><small>Committed time, rendered time, incentives, and remaining balance will appear here.</small></div>';
      adminControls.classList.add('hidden');
      el('dutyRestoreFromLog')?.classList.add('hidden');
      ledgerSection.classList.add('hidden');
      printButton.disabled = true;
      renderAcademicYearSummary(null, data);
      return;
    }

    const focus = calculatePeriod(data, member.id, activeSemester, selectedPeriod);
    const semester = calculateSemester(data, member.id, activeSemester);
    const semesterCombined = semester.combined;
    const lifecycle = periodLifecycle(member, selectedPeriod, data);
    if (el('dutySelectedTitle')) el('dutySelectedTitle').textContent = member.fullName;
    if (el('dutySelectedContext')) el('dutySelectedContext').textContent = `${member.membershipId || member.studentNumber || 'No ID'} • ${activeSemester} • ${selectedPeriod} • ${lifecycle.label}`;
    if (el('dutySelectedBadge')) {
      el('dutySelectedBadge').textContent = lifecycle.label;
      el('dutySelectedBadge').className = `badge ${lifecycle.active ? (selectedPeriod === 'Trainee Period' ? 'badge-blue' : 'badge-gold') : lifecycle.skipped ? 'badge-purple' : 'badge-gray'}`;
    }

    summaryContainer.innerHTML = `${lifecycle.archived ? `<div class="duty-selected-archive-banner${lifecycle.skipped ? ' skipped' : ''}"><span>${lifecycle.skipped ? 'Skipped period archive' : 'Completed period archive'}</span><strong>${safeText(selectedPeriod)} records remain editable and included in all semester and academic-year totals.</strong></div>` : ''}<div class="duty-profile-snapshot">
      ${progressCard(focus)}
      <article class="duty-semester-total-card"><p class="eyebrow">Semester Total</p><h4>${safeText(activeSemester)}</h4><div class="duty-focus-stats">
        ${summaryStat('Both Periods Committed', durationLabel(semesterCombined.committed))}
        ${summaryStat('Both Periods Rendered', durationLabel(semesterCombined.rendered))}
        ${summaryStat('Net Incentives', durationLabel(semesterCombined.incentives, true))}
        ${summaryStat('Semester Balance', balanceText(semesterCombined.balance, semesterCombined.committed, semesterCombined.credited))}
      </div></article>
    </div>`;

    writeTimeInputs('dutyCommittedHours', 'dutyCommittedMinutes', focus.committed);
    adminControls.classList.toggle('hidden', !isAdmin());
    el('dutyRestoreFromLog')?.classList.toggle('hidden', !isAdmin());
    ledgerSection.classList.remove('hidden');
    printButton.disabled = false;
    renderLedger(data, member);
    renderAcademicYearSummary(member, data);
  }

  function renderAcademicYearSummary(member, data) {
    const container = el('dutyAcademicYearSummary');
    if (!container) return;
    if (!member) {
      container.innerHTML = '<div class="dashboard-empty-state compact-dashboard-empty"><span>↔</span><strong>No profile selected</strong><small>Select a roster name to compare semesters.</small></div>';
      return;
    }
    const summary = calculateMember(data, member.id);
    const cards = [
      ['First Semester', summary.first.combined],
      ['Second Semester', summary.second.combined],
      ['Whole Academic Year', summary.academicYear]
    ];
    container.innerHTML = `<div class="duty-year-card-grid">${cards.map(([label, item]) => `<article class="duty-year-card${label === 'Whole Academic Year' ? ' total' : ''}"><span>${safeText(label)}</span><strong>${safeText(balanceText(item.balance, item.committed, item.credited))}</strong><small>${safeText(durationLabel(item.credited))} credited of ${safeText(durationLabel(item.committed))}</small><div class="mini-progress"><i style="width:${item.committed > 0 ? Math.max(0, Math.min(100, Math.round(item.credited / item.committed * 100))) : 0}%"></i></div></article>`).join('')}</div>`;
  }

  function renderLedger(data, member) {
    const body = el('dutyLedgerTableBody');
    const caption = el('dutyLedgerCaption');
    if (!body || !caption) return;
    const entries = entriesFor(data, member.id, activeSemester, selectedPeriod)
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    caption.textContent = `${activeSemester} • ${selectedPeriod} • ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}`;
    body.innerHTML = entries.length ? entries.map((entry) => {
      const isIncentive = entry.entryType === 'Incentive';
      const minutes = minuteValue(entry.minutes);
      const effect = isIncentive
        ? minutes > 0 ? `Reduces remaining by ${durationLabel(minutes)}` : `Adds ${durationLabel(Math.abs(minutes))} to remaining`
        : `Adds ${durationLabel(minutes)} rendered`;
      const countedEffect = entry.approvalStatus === 'Approved' ? effect : entry.approvalStatus === 'Active' ? 'Time In approved; Time Out not yet approved' : entry.approvalStatus === 'Pending' ? 'No punch applied until an assigned reviewer approves it' : 'Rejected — not credited';
      const punchDisplay = isIncentive
        ? approvalBadge(entry.approvalStatus)
        : `<div class="ledger-punch-statuses">${punchBadge(punchStatus(entry, 'TimeIn'), 'In')}${punchBadge(punchStatus(entry, 'TimeOut'), 'Out')}</div>`;
      return `<tr>
        <td>${safeText(dateLabel(entry.date))}</td>
        <td><strong>${safeText(isIncentive ? '—' : clockRangeLabel(entry))}</strong></td>
        <td>${safeText(entry.semester)}</td>
        <td><span class="badge ${entry.period === 'Trainee Period' ? 'badge-blue' : 'badge-gold'}">${safeText(entry.period)}</span></td>
        <td>${safeText(isIncentive ? 'Incentive Adjustment' : 'Rendered Duty')}</td>
        <td><strong class="${minutes < 0 ? 'negative-value' : ''}">${safeText(entry.approvalStatus === 'Approved' || isIncentive ? durationLabel(minutes, isIncentive) : entry.timeOut ? `${durationLabel(minutes)} requested` : 'Not complete')}</strong></td>
        <td>${punchDisplay}</td>
        <td>${safeText(countedEffect)}</td>
        <td>${safeText(entry.description || '—')}<small class="table-subtext">${safeText(entry.createdBy || '')}</small></td>
        <td>${safeText(entry.memberApprovers || '—')}</td>
        <td class="admin-only"><div class="duty-approval-actions"><button class="table-action danger" data-duty-delete="${safeText(entry.id)}" type="button" aria-label="Delete duty entry">×</button></div></td>
      </tr>`;
    }).join('') : '<tr><td colspan="11"><div class="empty-state compact-empty"><h4>No entries in this ledger</h4><p>Add clock-based rendered time or an incentive for the selected semester and period.</p></div></td></tr>';
    body.querySelectorAll('.admin-only').forEach((node) => node.classList.toggle('hidden', !isAdmin()));
  }

  function renderOverall() {
    const data = loadData();
    const members = rosterMembers(data, overallPeriod, false, 'Active')
      .filter((member) => member.periodGroup === overallPeriod && !isMembershipPeriod(member));
    const metrics = el('dutyOverallMetrics');
    const body = el('dutyOverallTableBody');
    const caption = el('dutyOverallCaption');
    if (!metrics || !body || !caption) return;
    const summaries = members.map((member) => ({ member, summary: calculatePeriod(data, member.id, activeSemester, overallPeriod), lifecycle: periodLifecycle(member, overallPeriod, data) }));
    const totals = combineSummaries(summaries.map((item) => item.summary));
    const completed = summaries.filter((item) => item.summary.committed > 0 && item.summary.balance <= 0).length;
    const pending = summaries.reduce((sum, item) => sum + item.summary.pendingEntries.length, 0);
    const outstanding = summaries.reduce((sum, item) => sum + Math.max(0, item.summary.balance), 0);

    metrics.innerHTML = [
      ['Live Roster', members.length, `Current ${overallPeriod.replace(' Period', '')} members`],
      ['Pending Punches', pending, 'Awaiting review'],
      ['Committed', durationLabel(totals.committed), activeSemester],
      ['Rendered', durationLabel(totals.rendered), 'Approved service'],
      ['Completed', completed, 'Met required time'],
      ['Outstanding', durationLabel(outstanding), 'Still to render']
    ].map(([label, value, helper]) => `<div class="attendance-kpi"><span>${safeText(label)}</span><strong>${safeText(value)}</strong><small>${safeText(helper)}</small></div>`).join('');
    caption.textContent = `${activeSemester} • Live ${overallPeriod} roster only • Official Members excluded`;
    body.innerHTML = summaries.length ? summaries.map(({ member, summary, lifecycle }) => `<tr>
      <td><strong>${safeText(member.fullName)}</strong><small class="table-subtext">${safeText(member.membershipId || member.studentNumber || 'No ID')}</small></td>
      <td>${lifecycleBadge(lifecycle)}</td>
      <td>${safeText(durationLabel(summary.committed))}</td>
      <td>${safeText(durationLabel(summary.rendered))}</td>
      <td><span class="${summary.incentives < 0 ? 'negative-value' : ''}">${safeText(durationLabel(summary.incentives, true))}</span></td>
      <td>${safeText(durationLabel(summary.credited))}</td>
      <td>${balanceBadge(summary)}</td>
      <td><div class="table-progress"><span style="width:${summary.progress}%"></span></div><small>${summary.progress}%</small></td>
    </tr>`).join('') : '<tr><td colspan="8"><div class="empty-state compact-empty"><h4>No live roster records</h4><p>No current Trainee or Probationary members match this semester and period.</p></div></td></tr>';
  }

  function parseTimeInputs(hoursId, minutesId) {
    const hours = Math.floor(numberValue(el(hoursId)?.value));
    const minutes = Math.floor(numberValue(el(minutesId)?.value));
    if (hours < 0 || minutes < 0 || minutes > 59) return null;
    return hours * 60 + minutes;
  }

  function writeTimeInputs(hoursId, minutesId, totalMinutes) {
    const parts = splitMinutes(totalMinutes);
    if (el(hoursId)) el(hoursId).value = parts.hours || '';
    if (el(minutesId)) el(minutesId).value = parts.minutes || '';
  }

  function parseClockValue(value) {
    const match = /^(\d{2}):(\d{2})$/.exec(String(value || ''));
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
    return hours * 60 + minutes;
  }

  function calculateClockDuration(timeIn, timeOut) {
    const start = parseClockValue(timeIn);
    const end = parseClockValue(timeOut);
    if (start === null || end === null) return { valid: false, reason: 'missing', minutes: 0 };
    if (end <= start) return { valid: false, reason: 'order', minutes: 0 };
    return { valid: true, reason: '', minutes: end - start };
  }

  function overlapsExistingDuty(data, memberId, date, timeIn, timeOut) {
    const start = parseClockValue(timeIn);
    const end = parseClockValue(timeOut);
    if (start === null || end === null) return false;
    return data.entries.some((entry) => {
      if (entry.memberId !== memberId || entry.entryType !== 'Duty' || entry.date !== date || entry.approvalStatus === 'Rejected') return false;
      const existingStart = parseClockValue(entry.timeIn);
      const existingEnd = parseClockValue(entry.timeOut);
      return existingStart !== null && existingEnd !== null && existingStart < end && existingEnd > start;
    });
  }

  function formatClockTime(value) {
    const total = parseClockValue(value);
    if (total === null) return '';
    const hours = Math.floor(total / 60);
    const minutes = total % 60;
    const date = new Date(2000, 0, 1, hours, minutes, 0, 0);
    return new Intl.DateTimeFormat('en-PH', { hour: 'numeric', minute: '2-digit', hour12: true }).format(date);
  }

  function clockRangeLabel(entry) {
    if (entry?.entryType !== 'Duty' || !entry.timeIn) return 'Manual duration';
    if (!entry.timeOut && entry.approvalStatus === 'Active') return `${formatClockTime(entry.timeIn)} – active`;
    if (!entry.timeOut) return `${formatClockTime(entry.timeIn)} – no Time Out`;
    return `${formatClockTime(entry.timeIn)} – ${formatClockTime(entry.timeOut)}`;
  }

  function updateRenderedDurationPreview() {
    const preview = el('dutyRenderedDurationPreview');
    if (!preview) return;
    const timeIn = el('dutyRenderedTimeIn')?.value || '';
    const timeOut = el('dutyRenderedTimeOut')?.value || '';
    const result = calculateClockDuration(timeIn, timeOut);
    const title = preview.querySelector('strong');
    const helper = preview.querySelector('small');
    preview.classList.toggle('valid', result.valid);
    preview.classList.toggle('invalid', !result.valid && Boolean(timeIn && timeOut));
    if (!timeIn || !timeOut) {
      if (title) title.textContent = 'Select Time In and Time Out';
      if (helper) helper.textContent = 'Example: 12:00 PM to 5:00 PM = 5 hrs';
      return;
    }
    if (!result.valid) {
      if (title) title.textContent = 'Time Out must be later than Time In';
      if (helper) helper.textContent = 'This entry is treated as same-day duty service.';
      return;
    }
    if (title) title.textContent = durationLabel(result.minutes);
    if (helper) helper.textContent = `${formatClockTime(timeIn)} to ${formatClockTime(timeOut)} • computed automatically`;
  }

  function selectedMember() {
    return getMembers().find((member) => member.id === selectedMemberId) || null;
  }

  function setPunchBusy(button, busy, busyLabel, readyLabel) {
    if (!button) return;
    button.disabled = busy;
    if (busy) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
    button.textContent = busy ? busyLabel : readyLabel;
  }

  function categorizedDescription(category, description) {
    const cleanCategory = String(category || '').trim();
    const cleanDescription = String(description || '').trim();
    if (!cleanCategory) return cleanDescription;
    return cleanDescription ? `[${cleanCategory}] ${cleanDescription}` : `[${cleanCategory}]`;
  }

  async function timeInNow() {
    const memberApprovers = el('dutySelfMemberApprovers')?.value.trim() || '';
    if (!memberApprovers) {
      el('dutySelfMemberApprovers')?.focus();
      return window.LSOApp?.showToast?.('Member/s Approved is required before submitting Time In.', true);
    }
    if (!isTraineeAccount()) return;
    const member = linkedMember();
    const currentPeriod = activeMemberPeriod(member);
    if (!member || !PERIODS.includes(currentPeriod)) {
      window.LSOApp?.showToast?.('This account is not linked to a current Trainee or Probationary member record.', true);
      return;
    }

    const button = el('dutySelfTimeInButton');
    setPunchBusy(button, true, 'Checking requests…', 'Submit Time In');
    try {
      // Always read the server before creating a punch. This prevents a stale PWA
      // cache or another device from creating duplicate open requests.
      if (!hasSharedSession()) {
        window.LSOApp?.showToast?.('Your session is not active. Please log in again, then submit your Time In.', true);
        return;
      }
      if (window.LSOCloud?.loadSharedState) await window.LSOCloud.loadSharedState({ quiet: true });
      const data = loadData();
      const openEntry = activePunchEntry(data, member.id);
      if (openEntry) {
        const inStatus = punchStatus(openEntry, 'TimeIn');
        const message = inStatus === 'Pending'
          ? `Your Time In request for ${dateLabel(openEntry.date)} at ${formatClockTime(openEntry.timeIn)} is already saved and waiting for an assigned Duty Hours reviewer.`
          : `Your approved Time In for ${dateLabel(openEntry.date)} at ${formatClockTime(openEntry.timeIn)} is still open.`;
        window.LSOApp?.showToast?.(`${message} Submit Time Out when your duty ends.`, false);
        renderAll();
        document.querySelector(`[data-duty-session-id="${CSS.escape(openEntry.id)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }

      if (!window.LSOCloud?.timeInDuty) {
        throw new Error('The separate punch approval update is not installed yet. Run LSO_DUTY_PUNCH_SEPARATE_APPROVAL_INSTALL.sql in Supabase.');
      }
      setPunchBusy(button, true, 'Submitting Time In…', 'Submit Time In');
      await window.LSOCloud.timeInDuty({
        semester: activeSemester,
        description: categorizedDescription(el('dutySelfCategory')?.value, el('dutySelfDescription')?.value),
        memberApprovers
      });
      renderAll();
      const saved = activePunchEntry(loadData(), member.id);
      if (!saved) throw new Error('The database accepted the request but the updated record was not returned. Press Refresh Requests and try again.');
      window.LSOApp?.showToast?.(`Time In at ${formatClockTime(saved.timeIn)} was submitted and is waiting for an assigned Duty Hours reviewer.`);
      document.querySelector(`[data-duty-session-id="${CSS.escape(saved.id)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (error) {
      window.LSOApp?.showToast?.(error.message || 'Time In could not be submitted.', true);
      await refreshDutyState({ announce: false });
    } finally {
      setPunchBusy(button, false, 'Submitting Time In…', 'Submit Time In');
      renderSelfService();
    }
  }

  async function timeOutNow() {
    const memberApprovers = el('dutySelfMemberApprovers')?.value.trim() || '';
    if (!memberApprovers) {
      el('dutySelfMemberApprovers')?.focus();
      return window.LSOApp?.showToast?.('Member/s Approved is required before submitting Time Out.', true);
    }
    if (!isTraineeAccount()) return;
    const member = linkedMember();
    const button = el('dutySelfTimeOutButton');
    setPunchBusy(button, true, 'Checking session…', 'Submit Time Out');
    try {
      if (!hasSharedSession()) {
        window.LSOApp?.showToast?.('Your session is not active. Please log in again, then submit your Time Out.', true);
        return;
      }
      if (window.LSOCloud?.loadSharedState) await window.LSOCloud.loadSharedState({ quiet: true });
      const openEntry = member ? activePunchEntry(loadData(), member.id) : null;
      if (!openEntry) {
        window.LSOApp?.showToast?.('There is no open Time In request for this member. The latest Duty Hours data has been refreshed.', true);
        renderAll();
        return;
      }

      const confirmed = typeof window.confirm !== 'function' || window.confirm(
        `Submit a Time Out request now?

This will record the secure server time for the session that started on ${dateLabel(openEntry.date)} at ${formatClockTime(openEntry.timeIn)}. Time Out remains pending until an Administrator approves it separately.`
      );
      if (!confirmed) return;
      if (!window.LSOCloud?.timeOutDuty) {
        throw new Error('The separate punch approval update is not installed yet. Run LSO_DUTY_PUNCH_SEPARATE_APPROVAL_INSTALL.sql in Supabase.');
      }

      setPunchBusy(button, true, 'Submitting Time Out…', 'Submit Time Out');
      await window.LSOCloud.timeOutDuty({
        description: categorizedDescription(el('dutySelfCategory')?.value, el('dutySelfDescription')?.value),
        memberApprovers
      });
      if (el('dutySelfDescription')) el('dutySelfDescription').value = '';
      if (el('dutySelfMemberApprovers')) el('dutySelfMemberApprovers').value = '';
      renderAll();
      window.LSOApp?.showToast?.('Time Out was submitted for separate review. No minutes are credited until an assigned Duty Hours reviewer approves both punches.');
    } catch (error) {
      window.LSOApp?.showToast?.(error.message || 'Time Out could not be submitted.', true);
      await refreshDutyState({ announce: false });
    } finally {
      setPunchBusy(button, false, 'Submitting Time Out…', 'Submit Time Out');
      renderSelfService();
    }
  }

  async function reviewDutyPunch(entryId, punchType, decision) {
    if (!canReviewDutyPunches() || !entryId || !['TimeIn', 'TimeOut'].includes(punchType) || !['Approved', 'Rejected'].includes(decision)) return;
    const data = loadData();
    const entry = data.entries.find((item) => item.id === entryId);
    const currentStatus = entry ? punchStatus(entry, punchType) : 'Not Submitted';
    if (!entry || currentStatus !== 'Pending') {
      window.LSOApp?.showToast?.('This punch request is no longer pending. The approval queue has been refreshed.', true);
      renderAll();
      return;
    }
    if (punchType === 'TimeOut' && decision === 'Approved' && punchStatus(entry, 'TimeIn') !== 'Approved') {
      window.LSOApp?.showToast?.('Approve the linked Time In request before approving Time Out.', true);
      return;
    }
    if (!window.LSOCloud?.reviewDutyPunch) {
      window.LSOApp?.showToast?.('The separate punch approval database update is not installed. Run LSO_DUTY_PUNCH_SEPARATE_APPROVAL_INSTALL.sql in Supabase.', true);
      return;
    }
    const member = getMembers().find((item) => item.id === entry.memberId);
    const punchLabel = punchType === 'TimeOut' ? 'Time Out' : 'Time In';
    const punchValue = punchType === 'TimeOut' ? entry.timeOut : entry.timeIn;
    const confirmed = typeof window.confirm !== 'function' || window.confirm(
      `${decision === 'Approved' ? 'Approve' : 'Reject'} ${punchLabel} at ${formatClockTime(punchValue)} for ${member?.fullName || 'this member'}?\n\nOnly an approved Time In becomes official. Duty minutes are credited only after both Time In and Time Out are approved.`
    );
    if (!confirmed) return;

    const card = [...document.querySelectorAll('[data-review-entry-card]')].find((node) => node.dataset.reviewEntryCard === `${entryId}-${punchType}`);
    card?.classList.add('duty-review-busy');
    card?.querySelectorAll('button').forEach((button) => { button.disabled = true; });
    try {
      await window.LSOCloud?.reviewDutyPunch?.(entryId, punchType, decision);
      const message = decision === 'Approved'
        ? `${punchLabel} approved.${punchType === 'TimeOut' ? ' The completed session is now credited if Time In was approved.' : ' The member is now officially timed in for this session.'}`
        : `${punchLabel} rejected. No unapproved punch was applied to the member.`;
      window.LSOApp?.showToast?.(message);
      renderAll();
    } catch (error) {
      window.LSOApp?.showToast?.(error.message || 'The punch review could not be saved.', true);
      renderAll();
    }
  }

  function saveCommitment(event) {
    event.preventDefault();
    const member = selectedMember();
    if (!member || !isAdmin()) return;
    const minutes = parseTimeInputs('dutyCommittedHours', 'dutyCommittedMinutes');
    if (minutes === null) {
      window.LSOApp?.showToast?.('Minutes must be from 0 to 59, and time cannot be negative.', true);
      return;
    }
    const data = loadData();
    data.commitments[member.id] = data.commitments[member.id] || {};
    data.commitments[member.id][activeSemester] = data.commitments[member.id][activeSemester] || emptySemesterCommitment();
    data.commitments[member.id][activeSemester][periodKey(selectedPeriod)] = minutes;
    data.commitments[member.id].updatedAt = new Date().toISOString();
    data.commitments[member.id].updatedBy = currentAccount()?.displayName || currentAccount()?.username || 'Administrator';
    if (!persistData(data, { action: 'Updated committed duty time', details: `${member.fullName} • ${activeSemester} • ${selectedPeriod} • ${durationLabel(minutes)}` })) {
      window.LSOApp?.showToast?.('Committed duty time could not be saved on this device — nothing was stored.', true);
      renderAll();
      return;
    }
    window.LSOApp?.showToast?.('Committed duty time saved.');
    renderAll();
  }

  function saveRendered(event) {
    event.preventDefault();
    const member = selectedMember();
    if (!member || !isAdmin()) return;
    const date = el('dutyRenderedDate')?.value;
    const timeIn = el('dutyRenderedTimeIn')?.value || '';
    const timeOut = el('dutyRenderedTimeOut')?.value || '';
    const duration = calculateClockDuration(timeIn, timeOut);
    if (!date || !duration.valid) {
      const message = !date
        ? 'Select the duty date.'
        : duration.reason === 'order'
          ? 'Time Out must be later than Time In for a same-day duty entry.'
          : 'Enter both Time In and Time Out.';
      window.LSOApp?.showToast?.(message, true);
      updateRenderedDurationPreview();
      return;
    }
    // V105 — "Manual Entry Reason" is now OPTIONAL, as requested. An
    // Administrator may record clock-based duty time without having to justify
    // it in a text box. If a reason IS typed it is still saved exactly as before;
    // if it is left blank the entry is stored with an empty reason.
    // No existing record is read, changed or removed by this.
    const manualReason = el('dutyRenderedManualReason')?.value.trim() || '';
    const minutes = duration.minutes;
    const data = loadData();
    const account = currentAccount();
    data.entries.push({
      id: uid('duty-entry'), memberId: member.id, semester: activeSemester, period: selectedPeriod,
      entryType: 'Duty', date, minutes, timeIn, timeOut,
      category: el('dutyRenderedCategory')?.value || 'Other',
      manualReason,
      description: el('dutyRenderedDescription')?.value.trim() || '',
      approvalStatus: 'Approved', approvedAt: new Date().toISOString(), approvedBy: account?.username || 'Administrator',
      createdAt: new Date().toISOString(), createdBy: account?.displayName || account?.username || 'Administrator', createdByUsername: account?.username || ''
    });
    const saved = persistData(data, { action: 'Recorded clock-based duty time', details: `${member.fullName} • ${activeSemester} • ${selectedPeriod} • ${formatClockTime(timeIn)}–${formatClockTime(timeOut)} • ${durationLabel(minutes)}` });
    if (!saved) {
      window.LSOApp?.showToast?.('Duty Hours could not be saved on this device — the entry was not stored. Free up browser storage or check site permissions, then add it again.', true);
      updateRenderedDurationPreview();
      renderAll();
      return;
    }
    if (el('dutyRenderedTimeIn')) el('dutyRenderedTimeIn').value = '';
    if (el('dutyRenderedTimeOut')) el('dutyRenderedTimeOut').value = '';
    if (el('dutyRenderedDescription')) el('dutyRenderedDescription').value = '';
    if (el('dutyRenderedManualReason')) el('dutyRenderedManualReason').value = '';
    updateRenderedDurationPreview();
    window.LSOApp?.showToast?.(`Rendered duty added: ${durationLabel(minutes)}.`);
    renderAll();
  }

  function saveIncentive(event) {
    event.preventDefault();
    const member = selectedMember();
    if (!member || !isAdmin()) return;
    const amount = parseTimeInputs('dutyIncentiveHours', 'dutyIncentiveMinutes');
    const date = el('dutyIncentiveDate')?.value;
    const direction = el('dutyIncentiveDirection')?.value === 'Deduction' ? 'Deduction' : 'Credit';
    if (!date || amount === null || amount <= 0) {
      window.LSOApp?.showToast?.('Enter a date and incentive time greater than zero. Minutes must be 0 to 59.', true);
      return;
    }
    const minutes = direction === 'Credit' ? amount : -amount;
    const data = loadData();
    const account = currentAccount();
    data.entries.push({
      id: uid('duty-entry'), memberId: member.id, semester: activeSemester, period: selectedPeriod,
      entryType: 'Incentive', date, minutes,
      category: direction === 'Credit' ? 'Incentive Credit' : 'Incentive Deduction',
      manualReason: el('dutyIncentiveDescription')?.value.trim() || '',
      description: el('dutyIncentiveDescription')?.value.trim() || '',
      approvalStatus: 'Approved', approvedAt: new Date().toISOString(), approvedBy: account?.username || 'Administrator',
      createdAt: new Date().toISOString(), createdBy: account?.displayName || account?.username || 'Administrator', createdByUsername: account?.username || ''
    });
    if (!persistData(data, { action: 'Recorded duty-hour incentive', details: `${member.fullName} • ${activeSemester} • ${selectedPeriod} • ${durationLabel(minutes, true)}` })) {
      window.LSOApp?.showToast?.('The incentive adjustment could not be saved on this device — nothing was stored.', true);
      renderAll();
      return;
    }
    writeTimeInputs('dutyIncentiveHours', 'dutyIncentiveMinutes', 0);
    if (el('dutyIncentiveDescription')) el('dutyIncentiveDescription').value = '';
    window.LSOApp?.showToast?.('Incentive adjustment added.');
    renderAll();
  }

  function deleteEntry(entryId) {
    if (!isAdmin()) return;
    const data = loadData();
    const entry = data.entries.find((item) => item.id === entryId);
    const member = getMembers().find((item) => item.id === entry?.memberId);
    if (!entry) return;
    const reason = window.prompt('Enter the reason for deleting this duty-hour ledger entry:');
    if (reason === null) return;
    if (reason.trim().length < 3) {
      window.LSOApp?.showToast?.('A deletion reason with at least 3 characters is required.', true);
      return;
    }
    data.entries = data.entries.filter((item) => item.id !== entryId);
    if (!persistData(data, { action: 'Deleted duty-hour entry', details: `${member?.fullName || 'Member'} • ${entry.semester} • ${entry.period} • ${durationLabel(entry.minutes, entry.entryType === 'Incentive')} • Reason: ${reason.trim()}` })) {
      window.LSOApp?.showToast?.('The deletion could not be saved on this device — the entry was kept.', true);
      renderAll();
      return;
    }
    window.LSOApp?.showToast?.('Duty-hour entry deleted.');
    renderAll();
  }

  function setSelected(memberId, period) {
    selectedMemberId = memberId || '';
    selectedPeriod = normalizePeriod(period);
    renderAll();
  }

  function setSemester(semester, options = {}) {
    const requested = normalizeSemester(semester);
    // V99: an UNAUTHORISED account may not move the semester away from the
    // global one. `options.fromGlobal` marks the automatic follow coming from
    // Semester Management, which is always allowed — that is the account
    // doing exactly what it is supposed to do.
    if (!options.fromGlobal && requested !== activeSemester && !canOverrideSemester()) {
      syncSemesterTogglePermission();
      showSemesterOverrideDenied();
      // Put the buttons back on the semester that is actually in force.
      document.querySelectorAll('[data-duty-semester]').forEach((button) => button.classList.toggle('active', button.dataset.dutySemester === activeSemester));
      return;
    }
    activeSemester = requested;
    if (el('dutySemesterLabel')) el('dutySemesterLabel').textContent = activeSemester;
    if (el('dutyPrintSemesterLabel')) el('dutyPrintSemesterLabel').textContent = activeSemester;
    document.querySelectorAll('[data-duty-semester]').forEach((button) => button.classList.toggle('active', button.dataset.dutySemester === activeSemester));
    syncSemesterTogglePermission();
    renderAll();
  }

  function setOverallPeriod(period) {
    overallPeriod = normalizePeriod(period);
    document.querySelectorAll('[data-duty-period]').forEach((button) => button.classList.toggle('active', button.dataset.dutyPeriod === overallPeriod));
    renderOverall();
  }

  function printStyles(orientation = 'portrait') {
    return `@page{size:A4 portrait;margin:0}*{box-sizing:border-box}body{font-family:Arial,Helvetica,sans-serif;color:#17211d;margin:0}.summary{display:grid}.period-table{margin:14px 0}.positive{color:#126443}.negative{color:#9b1c1c}.sign{display:grid;grid-template-columns:1fr 1fr;gap:34px;margin-top:38px}.sign>div{display:grid;gap:5px;padding-top:7px;border-top:1px solid #263b33;text-align:center}.sign>div strong{font-size:10px;color:#17211d}.sign>div span{font-size:8px;text-transform:uppercase;letter-spacing:.06em;color:#66766f}.footer{font-size:8px;text-align:center}${window.LSOBrand?.printCss || ''}`;
  }

  function openPrint(html) {
    const popup = window.open('', '_blank', 'width=1100,height=800');
    if (!popup) {
      window.LSOApp?.showToast?.('Allow pop-ups to generate the printable report.', true);
      return;
    }
    popup.document.write(html);
    popup.document.close();
  }

  function collectPrintSignatories(reportName) {
    const account = currentAccount?.() || {};
    const defaultPrepared = account.displayName || account.fullName || account.username || '';
    const preparedInput = el('dutyPrintPreparedBy');
    const authorizedInput = el('dutyPrintAuthorizedBy');
    if (preparedInput && authorizedInput) {
      if (!preparedInput.value.trim() && defaultPrepared) preparedInput.value = defaultPrepared;
      if (!preparedInput.value.trim()) {
        window.LSOApp?.showToast?.(`Enter Prepared By before generating ${reportName}.`, true);
        preparedInput.focus();
        return null;
      }
      if (!authorizedInput.value.trim()) {
        window.LSOApp?.showToast?.(`Enter Authorized By before generating ${reportName}.`, true);
        authorizedInput.focus();
        return null;
      }
      return { preparedBy: preparedInput.value.trim(), authorizedBy: authorizedInput.value.trim() };
    }

    // Compatibility fallback for a device that still has an older cached HTML shell.
    const preparedBy = window.prompt(`Prepared By for ${reportName}:`, defaultPrepared);
    if (preparedBy === null || !preparedBy.trim()) return null;
    const authorizedBy = window.prompt(`Authorized By for ${reportName}:`, '');
    if (authorizedBy === null || !authorizedBy.trim()) return null;
    return { preparedBy: preparedBy.trim(), authorizedBy: authorizedBy.trim() };
  }

  function signatoryHtml(signatories) {
    return `<div class="sign sign-filled"><div><strong>${safeText(signatories.preparedBy)}</strong><span>Prepared By</span></div><div><strong>${safeText(signatories.authorizedBy)}</strong><span>Authorized By</span></div></div>`;
  }

  function printIndividual() {
    const data = loadData();
    const member = selectedMember();
    if (!member) return;
    const signatories = collectPrintSignatories(`${member.fullName} Individual Duty Hours Report`);
    if (!signatories) return;
    const focus = calculatePeriod(data, member.id, activeSemester, selectedPeriod);
    const lifecycle = periodLifecycle(member, selectedPeriod, data);
    const year = calculateMember(data, member.id);
    const yearRows = [
      ['First Semester', year.first.combined], ['Second Semester', year.second.combined], ['Whole Academic Year', year.academicYear]
    ].map(([label, item]) => `<tr><td><strong>${safeText(label)}</strong></td><td>${safeText(durationLabel(item.committed))}</td><td>${safeText(durationLabel(item.rendered))}</td><td>${safeText(durationLabel(item.incentives, true))}</td><td>${safeText(durationLabel(item.credited))}</td><td>${safeText(balanceText(item.balance, item.committed, item.credited))}</td></tr>`).join('');
    const entries = entriesFor(data, member.id, activeSemester, selectedPeriod).sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const ledgerRows = entries.map((entry) => `<tr><td>${safeText(dateLabel(entry.date))}</td><td>${safeText(entry.entryType === 'Duty' ? clockRangeLabel(entry) : '—')}</td><td>${safeText(entry.entryType === 'Duty' ? 'Rendered Duty' : 'Incentive Adjustment')}</td><td class="${entry.minutes < 0 ? 'negative' : 'positive'}">${safeText(entry.approvalStatus === 'Active' ? 'In progress' : durationLabel(entry.minutes, entry.entryType === 'Incentive'))}</td><td>${safeText(entry.approvalStatus === 'Active' ? 'Clocked In' : entry.approvalStatus)}</td><td>${safeText(entry.description || '—')}</td><td>${safeText(entry.memberApprovers || '—')}</td><td>${safeText(entry.createdBy || '—')}</td></tr>`).join('');
    const html = `<!doctype html><html><head><title>${safeText(member.fullName)} — Duty Hours</title><style>${printStyles('portrait')}</style></head><body class="lso-print-portrait">
      ${window.LSOBrand.printHeader({ title: 'Individual Duty Hours Report', subtitle: `${member.fullName} • ${activeSemester} • ${selectedPeriod} • ${lifecycle.label}`, meta: `Generated ${dateLabel(today())}` })}
      <div class="summary">${[
        ['Committed', durationLabel(focus.committed)], ['Rendered', durationLabel(focus.rendered)], ['Net Incentives', durationLabel(focus.incentives, true)], ['Credited', durationLabel(focus.credited)], ['Remaining / Excess', balanceText(focus.balance, focus.committed, focus.credited)], ['Ledger Entries', entries.length]
      ].map(([label, value]) => `<div><span>${safeText(label)}</span><strong>${safeText(value)}</strong></div>`).join('')}</div>
      <table class="period-table"><thead><tr><th>Academic Period</th><th>Committed</th><th>Rendered</th><th>Incentives</th><th>Credited</th><th>Balance</th></tr></thead><tbody>${yearRows}</tbody></table>
      <table><thead><tr><th>Date</th><th>Clock In–Out</th><th>Entry</th><th>Computed Time</th><th>Status</th><th>Description / Basis</th><th>Member/s Approved</th><th>Recorded By</th></tr></thead><tbody>${ledgerRows || '<tr><td colspan="8">No entries in the selected semester and period.</td></tr>'}</tbody></table>
      ${signatoryHtml(signatories)}<div class="footer">Rendered duty is calculated automatically from Time In and Time Out and stored in exact minutes.</div>${window.LSOBrand.printRuntimeScript}</body></html>`;
    openPrint(html);
  }

  function periodStartValue(member, period) {
    const normalized = normalizePeriod(period);
    if (normalized === 'Probationary Period') {
      if (member.probationarySkipped) return 'Skipped';
      return member.probationaryStartDate ? dateLabel(member.probationaryStartDate) : 'Not recorded';
    }
    return dateLabel(member.traineeStartDate || member.dateRegistered || '');
  }

  function memberAcademicDetails(member) {
    const program = [member.college, member.course].filter(Boolean).join(' • ');
    const level = [member.yearLevel, member.section].filter(Boolean).join(' — ');
    return [program, level].filter(Boolean).join('<br>') || '—';
  }

  function memberContactDetails(member) {
    const details = [member.outlook].filter(Boolean);
    return details.length ? details.map((value) => safeText(value)).join('<br>') : '—';
  }

  function reportMonthValue() {
    const value = String(el('dutyReportMonth')?.value || '').trim();
    return /^\d{4}-\d{2}$/.test(value) ? value : today().slice(0, 7);
  }

  function reportMonthLabel(value) {
    const normalized = /^\d{4}-\d{2}$/.test(String(value || '')) ? value : today().slice(0, 7);
    const date = new Date(`${normalized}-01T00:00:00`);
    return Number.isNaN(date.getTime())
      ? normalized
      : new Intl.DateTimeFormat('en-PH', { month: 'long', year: 'numeric' }).format(date);
  }

  function summarizeEntries(entries) {
    const approved = entries.filter((entry) => entry.approvalStatus === 'Approved');
    const rendered = approved.filter((entry) => entry.entryType === 'Duty')
      .reduce((sum, entry) => sum + Math.max(0, minuteValue(entry.minutes)), 0);
    const incentives = approved.filter((entry) => entry.entryType === 'Incentive')
      .reduce((sum, entry) => sum + minuteValue(entry.minutes), 0);
    return {
      rendered,
      incentives,
      credited: rendered + incentives,
      dutyEntries: approved.filter((entry) => entry.entryType === 'Duty').length,
      incentiveEntries: approved.filter((entry) => entry.entryType === 'Incentive').length,
      entries
    };
  }

  function currentPeriodRecords(period, data = loadData()) {
    const normalizedPeriod = normalizePeriod(period);
    return rosterMembers(data, normalizedPeriod, false, 'Active')
      .map((member) => ({
        member,
        lifecycle: periodLifecycle(member, normalizedPeriod, data),
        summary: calculatePeriod(data, member.id, activeSemester, normalizedPeriod)
      }))
      .sort((a, b) => String(a.member.fullName).localeCompare(String(b.member.fullName)));
  }

  function printPeriodMembers(period) {
    const normalizedPeriod = normalizePeriod(period);
    const data = loadData();
    const records = currentPeriodRecords(normalizedPeriod, data);
    if (!records.length) {
      window.LSOApp?.showToast?.(`No current ${normalizedPeriod} members are available to print.`, true);
      return;
    }
    const signatories = collectPrintSignatories(`Current ${normalizedPeriod} Members Duty Hours Report`);
    if (!signatories) return;

    const totals = combineSummaries(records.map((item) => item.summary));
    const outstanding = records.reduce((sum, item) => sum + Math.max(0, item.summary.balance), 0);
    const completed = records.filter((item) => item.summary.committed > 0 && item.summary.balance <= 0).length;
    const rows = records.map(({ member, summary }) => `<tr>
      <td><strong>${safeText(member.fullName)}</strong><br><span class="muted">${safeText(member.membershipId || 'No Membership ID')} • ${safeText(member.studentNumber || 'No Student No.')}</span></td>
      <td>${safeText(member.periodGroup || member.membershipStage || normalizedPeriod)}</td>
      <td>${safeText(durationLabel(summary.committed))}</td>
      <td>${safeText(durationLabel(summary.rendered))}</td>
      <td class="${summary.incentives < 0 ? 'negative' : 'positive'}">${safeText(durationLabel(summary.incentives, true))}</td>
      <td>${safeText(durationLabel(summary.credited))}</td>
      <td>${safeText(balanceText(summary.balance, summary.committed, summary.credited))}</td>
      <td>${summary.progress}%</td>
    </tr>`).join('');

    const html = `<!doctype html><html><head><title>Current ${safeText(normalizedPeriod)} Members — Duty Hours</title><style>${printStyles('portrait')}
      body{font-size:9px}.report-note{padding:9px 11px;border:1px solid #d8e6df;border-radius:7px;background:#f7fbf9;margin:10px 0 16px;line-height:1.45}.roster-detail-table{font-size:7.5px}.roster-detail-table th{font-size:6.8px}.roster-detail-table td{padding:5px}.muted{color:#687c74;font-size:7px;line-height:1.35}
      </style></head><body class="lso-print-portrait">
      ${window.LSOBrand.printHeader({ title: `Current ${normalizedPeriod} Members Duty Hours Report`, subtitle: `${activeSemester} • Current active roster only`, meta: `Generated ${dateLabel(today())}` })}
      <div class="summary">${[
        ['Current Members', records.length], ['Completed', completed], ['Committed', durationLabel(totals.committed)], ['Rendered', durationLabel(totals.rendered)], ['Credited', durationLabel(totals.credited)], ['Outstanding', durationLabel(outstanding)]
      ].map(([label, value]) => `<div><span>${safeText(label)}</span><strong>${safeText(value)}</strong></div>`).join('')}</div>
      <div class="report-note"><strong>Report scope:</strong> This report lists only members who are currently in the ${safeText(normalizedPeriod)}. It is separate from the selected-name Individual Duty Hours Report and excludes archived or completed-period records.</div>
      <table class="roster-detail-table"><thead><tr><th>Member / IDs</th><th>Current Stage</th><th>Committed</th><th>Rendered</th><th>Incentives</th><th>Credited</th><th>Balance</th><th>Progress</th></tr></thead><tbody>${rows}</tbody></table>
      ${signatoryHtml(signatories)}<div class="footer">Rendered duty is calculated automatically from clock-based Time In and Time Out and stored in exact minutes.</div>${window.LSOBrand.printRuntimeScript}</body></html>`;
    openPrint(html);
  }

  function printMonthlyPeriodReport(period) {
    const normalizedPeriod = normalizePeriod(period);
    const data = loadData();
    const month = reportMonthValue();
    const monthName = reportMonthLabel(month);
    const records = currentPeriodRecords(normalizedPeriod, data).map((record) => {
      const monthEntries = entriesFor(data, record.member.id, activeSemester, normalizedPeriod)
        .filter((entry) => String(entry.date || '').slice(0, 7) === month)
        .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.createdAt).localeCompare(String(b.createdAt)));
      return { ...record, monthSummary: summarizeEntries(monthEntries) };
    });

    if (!records.length) {
      window.LSOApp?.showToast?.(`No current ${normalizedPeriod} members are available for the monthly report.`, true);
      return;
    }
    const signatories = collectPrintSignatories(`${monthName} ${normalizedPeriod} Duty Hours Report`);
    if (!signatories) return;

    const membersWithEntries = records.filter((item) => item.monthSummary.entries.length > 0).length;
    const monthlyRendered = records.reduce((sum, item) => sum + item.monthSummary.rendered, 0);
    const monthlyIncentives = records.reduce((sum, item) => sum + item.monthSummary.incentives, 0);
    const monthlyCredited = records.reduce((sum, item) => sum + item.monthSummary.credited, 0);
    const dutySessions = records.reduce((sum, item) => sum + item.monthSummary.dutyEntries, 0);

    const rows = records.map(({ member, summary, monthSummary }) => `<tr>
      <td><strong>${safeText(member.fullName)}</strong><br><span class="muted">${safeText(member.membershipId || 'No Membership ID')} • ${safeText(member.studentNumber || 'No Student No.')}</span></td>
      <td>${monthSummary.dutyEntries}</td>
      <td>${safeText(durationLabel(monthSummary.rendered))}</td>
      <td class="${monthSummary.incentives < 0 ? 'negative' : 'positive'}">${safeText(durationLabel(monthSummary.incentives, true))}</td>
      <td>${safeText(durationLabel(monthSummary.credited))}</td>
      <td>${safeText(durationLabel(summary.committed))}</td>
      <td>${safeText(durationLabel(summary.credited))}</td>
      <td>${safeText(balanceText(summary.balance, summary.committed, summary.credited))}</td>
    </tr>`).join('');

    const ledgerRows = records.flatMap(({ member, monthSummary }) => monthSummary.entries.map((entry) => ({ member, entry })))
      .sort((a, b) => String(a.entry.date).localeCompare(String(b.entry.date)) || String(a.member.fullName).localeCompare(String(b.member.fullName)))
      .map(({ member, entry }) => `<tr><td>${safeText(dateLabel(entry.date))}</td><td>${safeText(member.fullName)}</td><td>${safeText(member.membershipId || member.studentNumber || '—')}</td><td>${safeText(entry.entryType === 'Duty' ? clockRangeLabel(entry) : '—')}</td><td>${safeText(entry.entryType === 'Duty' ? 'Rendered Duty' : 'Incentive Adjustment')}</td><td class="${entry.minutes < 0 ? 'negative' : 'positive'}">${safeText(entry.approvalStatus === 'Active' ? 'In progress' : durationLabel(entry.minutes, entry.entryType === 'Incentive'))}</td><td>${safeText(entry.approvalStatus === 'Active' ? 'Clocked In' : entry.approvalStatus)}</td><td>${safeText(entry.description || '—')}</td><td>${safeText(entry.memberApprovers || '—')}</td></tr>`).join('');

    const html = `<!doctype html><html><head><title>${safeText(monthName)} ${safeText(normalizedPeriod)} Duty Hours</title><style>${printStyles('portrait')}
      body{font-size:9px}.report-note{padding:9px 11px;border:1px solid #d8e6df;border-radius:7px;background:#f7fbf9;margin:10px 0 16px;line-height:1.45}.monthly-roster{font-size:5.8px}.monthly-roster th{font-size:5.2px}.monthly-roster td{padding:3px}.muted{color:#687c74;font-size:7px}.section-title{display:flex;justify-content:space-between;align-items:end;margin:20px 0 7px}.section-title h2{margin:0;font-size:15px;color:#0b4c3a}.page-break{break-before:page;page-break-before:always}
      </style></head><body class="lso-print-portrait">
      ${window.LSOBrand.printHeader({ title: `${monthName} ${normalizedPeriod} Duty Hours Report`, subtitle: `${activeSemester} • Current active roster only`, meta: `Generated ${dateLabel(today())}` })}
      <div class="summary">${[
        ['Current Members', records.length], ['With Entries', membersWithEntries], ['Duty Sessions', dutySessions], ['Monthly Rendered', durationLabel(monthlyRendered)], ['Net Incentives', durationLabel(monthlyIncentives, true)], ['Monthly Credited', durationLabel(monthlyCredited)]
      ].map(([label, value]) => `<div><span>${safeText(label)}</span><strong>${safeText(value)}</strong></div>`).join('')}</div>
      <div class="report-note"><strong>Monthly scope:</strong> Only ${safeText(monthName)} entries from ${safeText(activeSemester)} are included. Semester commitment, credited-to-date, and balance columns are shown for context and are not recalculated as monthly commitments.</div>
      <table class="monthly-roster"><thead><tr><th>Member / IDs</th><th>Duty Sessions</th><th>Monthly Rendered</th><th>Monthly Incentives</th><th>Monthly Credited</th><th>Semester Committed</th><th>Semester Credited to Date</th><th>Semester Balance</th></tr></thead><tbody>${rows}</tbody></table>
      <div class="section-title page-break"><h2>Monthly Duty Ledger</h2><span>${ledgerRows ? `${records.reduce((sum, item) => sum + item.monthSummary.entries.length, 0)} entries` : 'No entries'}</span></div>
      <table><thead><tr><th>Date</th><th>Member</th><th>ID</th><th>Clock In–Out</th><th>Entry</th><th>Computed Time</th><th>Status</th><th>Description / Basis</th><th>Member/s Approved</th></tr></thead><tbody>${ledgerRows || '<tr><td colspan="9">No rendered-duty or incentive entries were recorded for this month.</td></tr>'}</tbody></table>
      ${signatoryHtml(signatories)}<div class="footer">This monthly report is separate for the ${safeText(normalizedPeriod)} and does not combine Trainee and Probationary records.</div>${window.LSOBrand.printRuntimeScript}</body></html>`;
    openPrint(html);
  }

  function printOverall() {
    const data = loadData();
    const members = rosterMembers(data, overallPeriod, false, 'Active');
    const summaries = members.map((member) => ({ member, summary: calculatePeriod(data, member.id, activeSemester, overallPeriod), lifecycle: periodLifecycle(member, overallPeriod, data) }));
    const totals = combineSummaries(summaries.map((item) => item.summary));
    const outstanding = summaries.reduce((sum, item) => sum + Math.max(0, item.summary.balance), 0);
    const rows = summaries.map(({ member, summary, lifecycle }) => `<tr><td>${safeText(member.fullName)}</td><td>${safeText(member.membershipId || member.studentNumber || '—')}</td><td>${safeText(lifecycle.label)}</td><td>${safeText(durationLabel(summary.committed))}</td><td>${safeText(durationLabel(summary.rendered))}</td><td>${safeText(durationLabel(summary.incentives, true))}</td><td>${safeText(durationLabel(summary.credited))}</td><td>${safeText(balanceText(summary.balance, summary.committed, summary.credited))}</td><td>${summary.progress}%</td></tr>`).join('');
    const html = `<!doctype html><html><head><title>${safeText(activeSemester)} Duty Hours</title><style>${printStyles('portrait')}</style></head><body class="lso-print-portrait">
      ${window.LSOBrand.printHeader({ title: `${activeSemester} Duty Hours Report`, subtitle: `${overallPeriod} roster`, meta: `Generated ${dateLabel(today())}` })}
      <div class="summary">${[
        ['Roster', members.length], ['Committed', durationLabel(totals.committed)], ['Rendered', durationLabel(totals.rendered)], ['Net Incentives', durationLabel(totals.incentives, true)], ['Credited', durationLabel(totals.credited)], ['Outstanding', durationLabel(outstanding)]
      ].map(([label, value]) => `<div><span>${safeText(label)}</span><strong>${safeText(value)}</strong></div>`).join('')}</div>
      <table><thead><tr><th>Member</th><th>ID</th><th>Record Status</th><th>Committed</th><th>Rendered</th><th>Incentives</th><th>Credited</th><th>Remaining / Excess</th><th>Progress</th></tr></thead><tbody>${rows || '<tr><td colspan="9">No duty-hour records.</td></tr>'}</tbody></table>
      <div class="sign"><div>Prepared by</div><div>Authorized Officer</div></div><div class="footer">Rendered duty is calculated automatically from clock-based Time In and Time Out and stored in exact minutes.</div>${window.LSOBrand.printRuntimeScript}</body></html>`;
    openPrint(html);
  }

  function getDashboardSummary(semester) {
    const data = loadData();
    const trackedMap = new Map();
    PERIODS.forEach((period) => rosterMembers(data, period, false, 'All').forEach((member) => trackedMap.set(`${member.id}:${period}`, { member, period })));
    const rows = [...trackedMap.values()].map(({ member, period }) => calculatePeriod(data, member.id, normalizeSemester(semester), period));
    const totals = combineSummaries(rows);
    const remaining = rows.reduce((sum, item) => sum + Math.max(0, item.balance), 0);
    const completed = rows.filter((item) => item.committed > 0 && item.balance <= 0).length;
    const progress = totals.committed > 0 ? Math.max(0, Math.min(100, Math.round(totals.credited / totals.committed * 100))) : 0;
    return { semester: normalizeSemester(semester), tracked: rows.length, completed, remaining, remainingLabel: remaining ? `${durationLabel(remaining)} left` : rows.length ? 'All complete' : 'No records', progress };
  }

  let renderAllTimer = 0;
  let renderAllFrame = 0;
  let dutyRenderPending = false;

  function dutyViewActive() {
    const view = el('dutyHoursView');
    return Boolean(view && !view.classList.contains('hidden') && view.classList.contains('active'));
  }

  function scheduleRenderAll(delay = 35, force = false) {
    clearTimeout(renderAllTimer);
    renderAllTimer = window.setTimeout(() => {
      if (!force && !dutyViewActive()) {
        dutyRenderPending = true;
        return;
      }
      dutyRenderPending = false;
      if (renderAllFrame) window.cancelAnimationFrame(renderAllFrame);
      renderAllFrame = window.requestAnimationFrame(() => {
        renderAllFrame = 0;
        renderAll();
      });
    }, delay);
  }

  function notifySelectionChanged() {
    const signature = `${selectedMemberId}::${selectedPeriod}`;
    if (signature === lastSelectionEventSignature) return;
    lastSelectionEventSignature = signature;
    window.dispatchEvent(new CustomEvent('lso:duty-hours-selection-changed', { detail: { memberId: selectedMemberId, period: selectedPeriod } }));
  }

  function renderAll() {
    // V99: keep the semester switch locked/unlocked in step with the account's
    // permission on every redraw.
    try { syncSemesterTogglePermission(); } catch (e) { /* cosmetic */ }
    if (isStaffAccount()) {
      recordMode = 'Active';
      const staffData = loadData();
      const allowedIds = new Set(PERIODS.flatMap((period) => rosterMembers(staffData, period, false, 'Active').map((member) => `${member.id}:${period}`)));
      if (selectedMemberId && !allowedIds.has(`${selectedMemberId}:${selectedPeriod}`)) {
        selectedMemberId = '';
        selectedPeriod = 'Trainee Period';
      }
    }
    if (isTraineeAccount()) {
      const member = linkedMember();
      selectedMemberId = member?.id || '';
      selectedPeriod = activeMemberPeriod(member) || 'Trainee Period';
    }
    // Every selection path (roster pick, openRecord, archive removal, account
    // normalization) converges here, so consumers can re-sync selection-driven
    // UI — such as the Generate Certification button — from one signal.
    notifySelectionChanged();
    if (el('dutySemesterLabel')) el('dutySemesterLabel').textContent = activeSemester;
    document.querySelectorAll('[data-duty-semester]').forEach((button) => button.classList.toggle('active', button.dataset.dutySemester === activeSemester));
    document.querySelectorAll('[data-duty-period]').forEach((button) => button.classList.toggle('active', button.dataset.dutyPeriod === overallPeriod));
    renderSelfService();
    renderRosters();
    renderSelectedMember();
    renderOverall();
    renderApprovalQueue();
  }

  // ---------------------------------------------------------------------------
  // Recovery: rebuild missing ledger records from the operations activity log.
  // Duty traces are logged to their own synced column (lso_activity_log_v2), so
  // they survive even when the duty payload lost entries (legacy filtering,
  // partial state loss, or a refused write). A deletion recorded at-or-after a
  // trace suppresses its restoration so intentionally removed sessions stay gone.
  const RESTORE_TRACE_ACTIONS = new Set([
    'Recorded clock-based duty time',
    'Recorded duty-hour incentive',
    'Updated committed duty time'
  ]);
  const RESTORE_DELETE_ACTIONS = new Set([
    'Deleted duty-hour entry',
    'Removed archived Duty Hours period'
  ]);

  function parseRestoreDuration(label) {
    const text = String(label || '');
    const hours = /(\d+)\s*hrs?/.exec(text);
    const minutes = /(\d+)\s*min/.exec(text);
    return (hours ? Number(hours[1]) * 60 : 0) + (minutes ? Number(minutes[1]) : 0);
  }

  function parseRestoreClock(label) {
    const cleaned = String(label || '').replace(/[\u202f\u00a0]/g, ' ').trim();
    const match = /^(\d{1,2}):(\d{2})\s*([AP])\.?\s*M\.?$/i.exec(cleaned);
    if (!match) return null;
    let hours = Number(match[1]) % 12;
    if (/p/i.test(match[3])) hours += 12;
    return `${String(hours).padStart(2, '0')}:${match[2]}`;
  }

  function restoreDateOf(timestamp) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit'
      }).formatToParts(new Date(timestamp));
      const pick = (type) => parts.find((part) => part.type === type)?.value || '';
      const year = pick('year');
      const month = pick('month');
      const day = pick('day');
      return year && month && day ? `${year}-${month}-${day}` : today();
    } catch {
      return today();
    }
  }

  function activityLogRows() {
    const rows = [];
    const collect = (value) => {
      if (Array.isArray(value)) value.forEach((row) => { if (row && typeof row === 'object') rows.push(row); });
    };
    collect(loadData().activityLog);
    try { collect(JSON.parse(window.LSOStorage?.getItem?.('lso_activity_log_v2') || 'null')); } catch { /* ignore unreadable log */ }
    return rows;
  }

  function traceRecordKey(memberId, trace) {
    return `${memberId}|${trace.semester}|${trace.period}|${trace.timeIn}|${trace.timeOut}|${trace.minutes}|${trace.entryType}`;
  }

  function traceDeleteKeys(memberId, trace) {
    return [
      `${memberId}|${trace.semester}|${trace.period}|${trace.minutes}`,
      `${memberId}|${trace.period}`
    ];
  }

  function parseDutyTrace(row) {
    const action = String(row?.action || '');
    if (!RESTORE_TRACE_ACTIONS.has(action)) return null;
    const details = String(row?.details || row?.detail || '');
    const parts = details.split('•').map((segment) => segment.trim());
    if (parts.length < 4) return null;
    const [memberName, semester, period] = parts;
    if (!memberName || !semester || !period) return null;
    const timestamp = String(row?.timestamp || row?.at || '');
    const date = restoreDateOf(timestamp || new Date().toISOString());
    if (action === 'Recorded clock-based duty time') {
      if (parts.length < 5) return null;
      const range = parts[3].split(/[\u2013\u2014-]/);
      if (range.length < 2) return null;
      const timeIn = parseRestoreClock(range[0]);
      const timeOut = parseRestoreClock(range[1]);
      const minutes = parseRestoreDuration(parts[4]);
      if (!timeIn || !timeOut || !minutes) return null;
      return { action, memberName, semester, period, minutes, entryType: 'Duty', timeIn, timeOut, date, timestamp };
    }
    const minutes = parseRestoreDuration(parts[3]);
    if (!minutes) return null;
    if (action === 'Recorded duty-hour incentive') {
      const negative = /^[\u2212-]/.test(parts[3]);
      return {
        action, memberName, semester, period, minutes, entryType: 'Incentive',
        direction: negative ? 'Deduction' : 'Credit',
        timeIn: '', timeOut: '', date, timestamp
      };
    }
    return { action, memberName, semester, period, minutes, entryType: 'Duty', timeIn: '', timeOut: '', commitment: true, date, timestamp };
  }

  function restoreMissingSessionsFromLog() {
    const rows = activityLogRows();
    if (!rows.length) return 0;
    const members = getMembers();
    const memberByName = new Map(members.map((member) => [String(member.fullName || '').trim().toLowerCase(), member]));
    const data = loadData();
    const present = new Set(data.entries.map((entry) => traceRecordKey(entry.memberId, {
      semester: entry.semester,
      period: entry.period,
      timeIn: entry.timeIn || '',
      timeOut: entry.timeOut || '',
      minutes: Math.abs(minuteValue(entry.minutes)),
      entryType: entry.entryType || 'Duty'
    })));
    // Deletion traces: 'Deleted duty-hour entry' lists member • semester • period •
    // duration; 'Removed archived Duty Hours period' lists member • period (removes
    // every entry of that member+period).
    const deleted = rows
      .filter((row) => RESTORE_DELETE_ACTIONS.has(String(row?.action || '')))
      .map((row) => {
        const details = String(row?.details || row?.detail || '');
        const parts = details.split('•').map((segment) => segment.trim());
        const member = members.find((item) => String(item.fullName || '').trim().toLowerCase() === String(parts[0] || '').toLowerCase());
        if (!member) return null;
        const at = Date.parse(String(row?.timestamp || row?.at || '')) || 0;
        if (String(row?.action || '') === 'Removed archived Duty Hours period') {
          return { keys: [`${member.id}|${parts[1] || ''}`], at };
        }
        const minutes = parseRestoreDuration(parts[3]);
        if (!minutes || parts.length < 4) return null;
        return { keys: [`${member.id}|${parts[1]}|${parts[2]}|${minutes}`], at };
      })
      .filter(Boolean);
    const wasDeletedAfter = (memberId, trace) => {
      const traceAt = Date.parse(trace.timestamp || '') || 0;
      const keys = traceDeleteKeys(memberId, trace);
      return deleted.some((entry) => entry.keys.some((key) => keys.includes(key)) && (entry.at === 0 || entry.at >= traceAt));
    };

    let restored = 0;
    const account = currentAccount();
    rows.forEach((row) => {
      const trace = parseDutyTrace(row);
      if (!trace) return;
      const member = memberByName.get(trace.memberName.trim().toLowerCase());
      if (!member) return;
      const recordKey = traceRecordKey(member.id, trace);
      if (trace.commitment) {
        // Commitments are stored in the commitments map (no ledger row), matching saveCommitment.
        data.commitments[member.id] = data.commitments[member.id] || {};
        data.commitments[member.id][trace.semester] = data.commitments[member.id][trace.semester] || emptySemesterCommitment();
        const key = periodKey(trace.period);
        if (Number(data.commitments[member.id][trace.semester][key] || 0) >= trace.minutes) return;
        if (wasDeletedAfter(member.id, trace)) return;
        data.commitments[member.id][trace.semester][key] = trace.minutes;
        data.commitments[member.id].updatedAt = new Date().toISOString();
        data.commitments[member.id].updatedBy = account?.displayName || account?.username || 'Administrator';
        restored += 1;
        return;
      }
      if (present.has(recordKey)) return;
      if (wasDeletedAfter(member.id, trace)) return;
      present.add(recordKey);
      const base = {
        id: uid('duty-entry'), memberId: member.id, semester: trace.semester, period: trace.period,
        entryType: trace.entryType, date: trace.date, minutes: trace.entryType === 'Incentive'
          ? (trace.direction === 'Deduction' ? -trace.minutes : trace.minutes)
          : trace.minutes,
        timeIn: trace.timeIn, timeOut: trace.timeOut,
        category: trace.entryType === 'Incentive'
          ? (trace.direction === 'Deduction' ? 'Incentive Deduction' : 'Incentive Credit')
          : 'Other',
        manualReason: 'Restored from the activity log',
        description: 'Reconstructed by Restore Missing Sessions from the recorded Duty Hours activity trace.',
        approvalStatus: 'Approved', approvedAt: new Date().toISOString(),
        approvedBy: account?.username || 'Administrator',
        createdAt: trace.timestamp || new Date().toISOString(),
        createdBy: account?.displayName || account?.username || 'Administrator',
        createdByUsername: account?.username || '',
        restoredFromActivityLog: true
      };
      data.entries.push(base);
      restored += 1;
    });
    if (!restored) return 0;
    if (!persistData(data, { action: 'Restored duty sessions from the activity log', details: `${restored} record(s) reconstructed from recorded activity history.` })) {
      window.LSOApp?.showToast?.('Restored sessions could not be saved on this device.', true);
      return 0;
    }
    renderAll();
    return restored;
  }

  function wireEvents() {
    el('dutySemesterToggle')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-duty-semester]');
      if (!button) return;
      // V99: blocked for accounts without the Administrator's permission.
      if (!canOverrideSemester()) {
        event.preventDefault();
        event.stopPropagation();
        showSemesterOverrideDenied();
        syncSemesterTogglePermission();
        return;
      }
      setSemester(button.dataset.dutySemester);
    });
    el('dutyOverallPeriodToggle')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-duty-period]');
      if (button) setOverallPeriod(button.dataset.dutyPeriod);
    });
    el('dutyRecordModeToggle')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-duty-record-mode]');
      if (!button) return;
      if (isStaffAccount() && button.dataset.dutyRecordMode === 'Archive') {
        recordMode = 'Active';
        return window.LSOApp?.showToast?.('Staff accounts can monitor current Trainee and Probationary members only.', true);
      }
      recordMode = button.dataset.dutyRecordMode === 'Archive' ? 'Archive' : 'Active';
      renderRosters();
    });
    el('dutyMemberSearch')?.addEventListener('input', (event) => { searchTerm = event.target.value; renderRosters(); });
    ['dutyTraineeRoster', 'dutyProbationaryRoster'].forEach((id) => el(id)?.addEventListener('click', (event) => {
      const archiveDelete = event.target.closest('[data-duty-archive-delete]');
      if (archiveDelete) {
        event.preventDefault();
        deleteArchivedPeriod(archiveDelete.dataset.dutyArchiveDelete, archiveDelete.dataset.dutyArchivePeriod);
        return;
      }
      const button = event.target.closest('[data-duty-member]');
      if (button) setSelected(button.dataset.dutyMember, button.dataset.dutyRosterPeriod);
    }));
    el('dutySelfEntryForm')?.addEventListener('submit', (event) => event.preventDefault());
    el('dutySelfTimeInButton')?.addEventListener('click', timeInNow);
    el('dutySelfTimeOutButton')?.addEventListener('click', timeOutNow);
    el('dutySelfRefreshButton')?.addEventListener('click', (event) => refreshDutyState({ announce: true, button: event.currentTarget }));
    el('dutyAdminRefreshButton')?.addEventListener('click', (event) => refreshDutyState({ announce: true, button: event.currentTarget }));

    // V100 — the Cancel button in "Duty Request Status".
    el('dutyTodaySessions')?.addEventListener('click', (event) => {
      const cancelRequest = event.target.closest('[data-duty-cancel-request]');
      if (cancelRequest) {
        event.preventDefault();
        cancelDutyRequest(cancelRequest.dataset.dutyCancelRequest, 'request');
        return;
      }
      const cancelTimeOut = event.target.closest('[data-duty-cancel-timeout]');
      if (cancelTimeOut) {
        event.preventDefault();
        cancelDutyRequest(cancelTimeOut.dataset.dutyCancelTimeout, 'timeout');
      }
    });
    el('dutyApprovalTableBody')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-duty-punch-review]');
      if (button) reviewDutyPunch(button.dataset.entryId, button.dataset.punchType, button.dataset.dutyPunchReview);
    });
    el('dutyCommitmentForm')?.addEventListener('submit', saveCommitment);
    el('dutyRenderedForm')?.addEventListener('submit', saveRendered);
    ['dutyRenderedTimeIn', 'dutyRenderedTimeOut'].forEach((id) => {
      el(id)?.addEventListener('input', updateRenderedDurationPreview);
      el(id)?.addEventListener('change', updateRenderedDurationPreview);
      el(id)?.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        el('dutyRenderedForm')?.requestSubmit();
      });
    });
    el('dutyIncentiveForm')?.addEventListener('submit', saveIncentive);
    el('dutyLedgerTableBody')?.addEventListener('click', (event) => {
      const deleteButton = event.target.closest('[data-duty-delete]');
      if (deleteButton) deleteEntry(deleteButton.dataset.dutyDelete);
    });
    el('dutyRestoreFromLog')?.addEventListener('click', () => {
      try {
        const restored = restoreMissingSessionsFromLog();
        window.LSOApp?.showToast?.(restored
          ? `Restored ${restored} missing session${restored === 1 ? '' : 's'} from the activity log.`
          : 'No missing sessions found — every recorded session is already present.');
      } catch {
        window.LSOApp?.showToast?.('Sessions could not be restored from the activity log.', true);
      }
    });
    el('printDutyHoursIndividual')?.addEventListener('click', printIndividual);
    el('printDutyHoursOverall')?.addEventListener('click', printOverall);
    el('printDutyTraineeMembers')?.addEventListener('click', () => printPeriodMembers('Trainee Period'));
    el('printDutyTraineeMonthly')?.addEventListener('click', () => printMonthlyPeriodReport('Trainee Period'));
    el('printDutyProbationaryMembers')?.addEventListener('click', () => printPeriodMembers('Probationary Period'));
    el('printDutyProbationaryMonthly')?.addEventListener('click', () => printMonthlyPeriodReport('Probationary Period'));
    ['lso:members-changed', 'lso:duty-hours-changed', 'lso:cloud-state-changed', 'lso:auth-changed'].forEach((name) => {
      window.addEventListener(name, () => scheduleRenderAll(name === 'lso:cloud-state-changed' ? 70 : 35));
    });
    document.querySelectorAll('[data-view="dutyHoursView"]').forEach((button) => button.addEventListener('click', () => {
      if (dutyRenderPending || !dutyViewActive()) scheduleRenderAll(100, true);
      else scheduleRenderAll(45, true);
    }));
  }

  function initialize() {
    if (!el('dutyHoursView')) return;
    ensureDataMigration();
    if (el('dutyRenderedDate')) el('dutyRenderedDate').value = today();
    if (el('dutyIncentiveDate')) el('dutyIncentiveDate').value = today();
    if (el('dutyReportMonth') && !el('dutyReportMonth').value) el('dutyReportMonth').value = today().slice(0, 7);
    wireEvents();
    updateRenderedDurationPreview();
    syncSemesterTogglePermission();
    renderAll();
  }

  window.LSODutyHours = {
    getData: loadData,
    getSelectedMemberId: () => selectedMemberId,
    getSelectedPeriod: () => selectedPeriod,
    getActiveSemester: () => activeSemester,
    getSelectedMember: () => selectedMember(),
    persistData,
    calculateMember: (memberId) => calculateMember(loadData(), memberId),
    calculateClockDuration,
    memberPeriodOnDate,
    overlapsExistingDuty: (memberId, date, timeIn, timeOut) => overlapsExistingDuty(loadData(), memberId, date, timeIn, timeOut),
    formatClockTime,
    getDashboardSummary,
    getPeriodLifecycle: (memberId, period) => {
      const data = loadData();
      const member = getMembers().find((item) => item.id === memberId);
      return member ? periodLifecycle(member, period, data) : null;
    },
    getRosterMembers: (period, mode = 'All') => rosterMembers(loadData(), period, false, mode).map((member) => member.id),
    printPeriodMembers,
    printMonthlyPeriodReport,
    setSemester,
    canOverrideSemester,
    syncSemesterTogglePermission,
    openRecord: (memberId, period, semester = activeSemester, entryId = '') => {
      setSemester(semester);
      recordMode = 'All';
      setSelected(memberId, period);
      setTimeout(() => {
        const row = entryId ? [...document.querySelectorAll('[data-duty-delete]')].find((button) => String(button.dataset.dutyDelete) === String(entryId))?.closest('tr') : null;
        row?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        row?.classList.add('notification-target-highlight');
        if (row) setTimeout(() => row.classList.remove('notification-target-highlight'), 2400);
      }, 80);
      return true;
    },
    setRecordMode: (mode) => { recordMode = isStaffAccount() ? 'Active' : mode === 'Archive' ? 'Archive' : 'Active'; renderAll(); },
    deleteArchivedPeriod,
    refresh: () => scheduleRenderAll(0, true),
    refreshFromServer: () => refreshDutyState({ announce: false }),
    // V102: no-op when signed out, so callers can never raise a red error.
    hasSharedSession
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, { once: true });
  else initialize();
})();
