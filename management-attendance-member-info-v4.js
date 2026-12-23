(() => {
  'use strict';
  window.__LSO_ATTENDANCE_OPERATIONS_VERSION__ = 'v6-debugged-lifecycle-attendance';

  const EVENTS_KEY = 'lso_events_v2';
  const ATTENDANCE_KEY = 'lso_attendance_v2';
  const INSTRUMENTS_KEY = 'lso_instruments_v2';
  const ACTIVITY_KEY = 'lso_activity_log_v2';
  const SETTINGS_KEY = 'lso_system_settings_v2';
  const MEMBERS_KEY = 'lso_member_database_v1';
  const DUTY_HOURS_KEY = 'lso_duty_hours_v1';
  const MONTHLY_REPORTS_KEY = 'lso_monthly_reports_v1';
  const ATTENDANCE_SEMESTERS = ['First Semester', 'Second Semester'];
  const ATTENDANCE_GROUPS = ['Official Members', 'Trainee Members', 'Probationary Members'];
  const ATTENDANCE_ROSTER_MODES = ['Current', 'Archive'];

  const DEFAULT_SETTINGS = {
    traineeDays: '',
    probationaryDays: '',
    regular1Days: '',
    alertDays: 30,
    attendanceThreshold: 75
  };

  let events = loadArray(EVENTS_KEY);
  let attendance = loadArray(ATTENDANCE_KEY);
  let instruments = loadArray(INSTRUMENTS_KEY);
  let selectedEventId = events[0]?.id || null;
  const actionCenterState = { search: '', module: '', priority: '' };

  const el = (id) => document.getElementById(id);
  const qsa = (selector, root = document) => [...root.querySelectorAll(selector)];

  function safeText(value) {
    return String(value ?? '').replace(/[&<>'"]/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[char]));
  }

  function normalize(value) {
    return String(value ?? '').trim().toLowerCase();
  }

  function sameId(left, right) {
    return String(left ?? '') === String(right ?? '');
  }

  function loadArray(key) {
    try {
      const parsed = JSON.parse(window.LSOStorage.getItem(key) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveArray(key, value, source = 'user-action') {
    const saved = window.LSOStorage?.setItem?.(key, JSON.stringify(value));
    if (saved === false) {
      // A rejected write must never look like a success: the caller would clear
      // the unsaved draft, toast "saved", and the next shared-database poll
      // would silently revert the records — the exact "modifications are wrong"
      // symptom. Report the failure and skip the change event instead.
      toast('Your changes could not be saved. This account may lack write access for that record, or device storage is unavailable.', true);
      return false;
    }
    window.dispatchEvent(new CustomEvent('lso:operations-changed', { detail: { key, source } }));
    return true;
  }

  function loadSettings() {
    try {
      const parsed = JSON.parse(window.LSOStorage.getItem(SETTINGS_KEY) || '{}');
      return { ...DEFAULT_SETTINGS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings(settings) {
    window.LSOStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, ...settings }));
  }


  function loadDutyHours() {
    try {
      const parsed = JSON.parse(window.LSOStorage.getItem(DUTY_HOURS_KEY) || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed
        : { version: 1, commitments: {}, entries: [] };
    } catch {
      return { version: 1, commitments: {}, entries: [] };
    }
  }

  function loadMonthlyReports() {
    try {
      const parsed = JSON.parse(window.LSOStorage.getItem(MONTHLY_REPORTS_KEY) || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed
        : { version: 1, reports: {}, civilStatusByMember: {}, traineeFiles: {} };
    } catch {
      return { version: 1, reports: {}, civilStatusByMember: {}, traineeFiles: {} };
    }
  }

  function getMembers() {
    if (window.LSOApp?.getMembers) return window.LSOApp.getMembers();
    try {
      const parsed = JSON.parse(window.LSOStorage.getItem(MEMBERS_KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function uid(prefix) {
    return window.crypto?.randomUUID ? window.crypto.randomUUID() : `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function today() {
    if (window.LSOApp?.getToday) return window.LSOApp.getToday();
    const now = new Date();
    const offset = now.getTimezoneOffset();
    return new Date(now.getTime() - offset * 60_000).toISOString().slice(0, 10);
  }

  function dateLabel(value, short = false) {
    if (!value) return '—';
    const date = new Date(`${value}T00:00:00`);
    if (Number.isNaN(date.getTime())) return value;
    return new Intl.DateTimeFormat('en-PH', short
      ? { year: 'numeric', month: 'short', day: 'numeric' }
      : { year: 'numeric', month: 'long', day: 'numeric' }).format(date);
  }

  function timeLabel(value) {
    if (!value) return '';
    const [hour, minute] = String(value).split(':').map(Number);
    if (!Number.isFinite(hour)) return value;
    const date = new Date();
    date.setHours(hour, Number.isFinite(minute) ? minute : 0, 0, 0);
    return new Intl.DateTimeFormat('en-PH', { hour: 'numeric', minute: '2-digit' }).format(date);
  }

  function daysBetween(from, to) {
    const a = new Date(`${from}T00:00:00`);
    const b = new Date(`${to}T00:00:00`);
    if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return null;
    return Math.ceil((b.getTime() - a.getTime()) / 86_400_000);
  }

  function addDays(value, days) {
    if (!value || !Number.isFinite(Number(days))) return '';
    const date = new Date(`${value}T00:00:00`);
    if (Number.isNaN(date.getTime())) return '';
    date.setDate(date.getDate() + Number(days));
    const offset = date.getTimezoneOffset();
    return new Date(date.getTime() - offset * 60_000).toISOString().slice(0, 10);
  }

  function currentAccount() {
    return window.LSOAuth?.getActiveAccount?.() || window.LSOCurrentAccount || null;
  }

  function isAdmin() {
    return currentAccount()?.role === 'Administrator';
  }

  function can(action) {
    return window.LSORoleAccess?.can?.(action) ?? isAdmin();
  }

  function canManageEvents() { return can('manageEvents'); }
  function canDeleteEvents() { return can('deleteEvents'); }
  function canSaveDraftAttendance() { return can('saveDraftAttendance'); }
  function canLogActivity() { return can('writeActivityLog'); }

  function toast(message, error = false) {
    if (window.LSOApp?.showToast) {
      window.LSOApp.showToast(message, error);
      return;
    }
    window.alert(message);
  }

  function logActivity(action, category = 'System', details = '') {
    if (!canLogActivity()) return;
    const account = currentAccount();
    const log = loadArray(ACTIVITY_KEY);
    log.unshift({
      id: uid('activity'),
      timestamp: new Date().toISOString(),
      action: String(action || 'Activity'),
      category: String(category || 'System'),
      details: String(details || ''),
      account: account?.displayName || account?.username || 'Local user',
      username: account?.username || '',
      role: account?.role || ''
    });
    saveArray(ACTIVITY_KEY, log.slice(0, 800));
    renderActivityLog();
  }

  function showModal(id) {
    el(id)?.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }

  function hideModal(id) {
    el(id)?.classList.add('hidden');
    if (!document.querySelector('.modal-backdrop:not(.hidden)')) document.body.style.overflow = '';
  }

  function formMessage(id, message = '') {
    const node = el(id);
    if (!node) return;
    node.textContent = message;
    node.classList.toggle('hidden', !message);
  }

  function downloadBlob(filename, blob) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 500);
  }

  function csvEscape(value) {
    const text = String(value ?? '');
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function setView(viewId) {
    if (window.LSOApp?.setView) window.LSOApp.setView(viewId);
    refreshView(viewId);
  }

  // Attendance and events
  function normalizeSemester(value) {
    return ATTENDANCE_SEMESTERS.includes(value) ? value : 'First Semester';
  }

  function activeAttendanceSemester() {
    return normalizeSemester(window.LSOAttendanceSemester);
  }

  function normalizeAttendanceMonth(value) {
    const text = String(value || '').trim();
    if (/^\d{4}-\d{2}$/.test(text)) {
      const month = Number(text.slice(5, 7));
      if (month >= 1 && month <= 12) return text;
    }
    return today().slice(0, 7);
  }

  function activeAttendanceMonth() {
    const month = normalizeAttendanceMonth(window.LSOAttendanceMonth);
    window.LSOAttendanceMonth = month;
    return month;
  }

  function attendanceMonthLabel(value = activeAttendanceMonth()) {
    const date = new Date(`${normalizeAttendanceMonth(value)}-01T00:00:00`);
    return Number.isNaN(date.getTime())
      ? String(value || '')
      : new Intl.DateTimeFormat('en-PH', { month: 'long', year: 'numeric' }).format(date);
  }

  function selectedAttendanceDateForMonth() {
    const month = activeAttendanceMonth();
    const selected = String(window.LSOAttendanceSelectedDate || '');
    return selected.slice(0, 7) === month ? selected.slice(0, 10) : `${month}-01`;
  }

  function normalizeAttendanceGroup(value) {
    return ATTENDANCE_GROUPS.includes(value) ? value : 'Official Members';
  }

  function activeAttendanceGroup() {
    const selected = normalizeAttendanceGroup(window.LSOAttendanceGroup);
    if (window.LSORoleAccess?.canUseAttendanceGroup && !window.LSORoleAccess.canUseAttendanceGroup(selected)) {
      const fallback = window.LSORoleAccess.defaultAttendanceGroup?.() || 'Trainee Members';
      window.LSOAttendanceGroup = fallback;
      return normalizeAttendanceGroup(fallback);
    }
    return selected;
  }

  function canUseAttendanceGroup(group = activeAttendanceGroup()) {
    return window.LSORoleAccess?.canUseAttendanceGroup?.(group) ?? true;
  }

  function normalizeAttendanceRosterMode(value) {
    return ATTENDANCE_ROSTER_MODES.includes(value) ? value : 'Current';
  }

  function activeAttendanceRosterMode() {
    return normalizeAttendanceRosterMode(window.LSOAttendanceRosterMode);
  }

  function attendanceGroupShortLabel(group = activeAttendanceGroup()) {
    return ({
      'Official Members': 'Official Members',
      'Trainee Members': 'Trainees',
      'Probationary Members': 'Probationary Members'
    })[normalizeAttendanceGroup(group)];
  }

  function attendanceRosterModeLabel(mode = activeAttendanceRosterMode()) {
    return normalizeAttendanceRosterMode(mode) === 'Archive' ? 'Attendance Archive' : 'Current Roster';
  }


  function eventAttendanceGroup(event) {
    const explicit = String(event?.attendanceGroup || '').trim();
    if (ATTENDANCE_GROUPS.includes(explicit)) return explicit;
    const explicitList = Array.isArray(event?.attendanceGroups) ? event.attendanceGroups.filter((item) => ATTENDANCE_GROUPS.includes(item)) : [];
    if (explicitList.length) return explicitList[0];
    // Legacy compatibility: preserve an older event in a stage calendar when
    // attendance records already identify that stage. Unscoped events otherwise
    // remain in the Official Members calendar only.
    const storedGroups = [...new Set(attendance
      .filter((record) => sameId(record.eventId, event?.id) && ATTENDANCE_GROUPS.includes(record.attendanceGroup))
      .map((record) => record.attendanceGroup))];
    if (storedGroups.length === 1) return storedGroups[0];
    return 'Official Members';
  }

  function eventBelongsToAttendanceGroup(event, group = activeAttendanceGroup()) {
    const explicitList = Array.isArray(event?.attendanceGroups) ? event.attendanceGroups.filter((item) => ATTENDANCE_GROUPS.includes(item)) : [];
    if (explicitList.length) return explicitList.includes(normalizeAttendanceGroup(group));
    return eventAttendanceGroup(event) === normalizeAttendanceGroup(group);
  }

  function currentMemberAttendanceGroup(member) {
    if (!member) return 'Official Members';
    const period = normalize(member.periodGroup);
    const stage = normalize(member.membershipStage);

    // The calculated periodGroup is authoritative. membershipStage is only a
    // fallback for older records that do not yet have a periodGroup value.
    if (period === 'trainee period') return 'Trainee Members';
    if (period === 'probationary period') return 'Probationary Members';
    if (period === 'membership period') return 'Official Members';
    if (stage === 'trainee') return 'Trainee Members';
    if (stage === 'probationary') return 'Probationary Members';
    if (stage === 'regular member') return 'Official Members';

    // Fallback for older/imported profiles whose calculated period label is missing.
    const referenceDate = today();
    const membershipStart = String(member.regularMemberDate || '').slice(0, 10);
    const probationaryStart = String(member.probationaryStartDate || '').slice(0, 10);
    if (membershipStart && referenceDate >= membershipStart) return 'Official Members';
    if (!member.probationarySkipped && probationaryStart && referenceDate >= probationaryStart) return 'Probationary Members';
    return 'Trainee Members';
  }

  function memberIsCurrentlyActive(member) {
    const status = normalize(member?.memberStatus);
    // Older/imported records sometimes have no status. Treat them as active unless
    // they are explicitly marked Nonactive.
    // LOA members remain part of the current roster and are shown as
    // read-only Excused entries. Only explicitly inactive members are omitted.
    return status !== 'nonactive';
  }

  function memberAttendanceGroupOnDate(member, dateValue) {
    if (!member) return '';
    const date = String(dateValue || today()).slice(0, 10);
    const traineeStart = String(member.traineeStartDate || member.dateRegistered || '').slice(0, 10);
    const probationaryStart = String(member.probationaryStartDate || '').slice(0, 10);
    const membershipStart = String(member.regularMemberDate || '').slice(0, 10);
    const skipped = Boolean(member.probationarySkipped);
    const currentGroup = currentMemberAttendanceGroup(member);
    if (membershipStart && date >= membershipStart) return 'Official Members';
    if (!membershipStart && currentGroup === 'Official Members') return 'Official Members';
    if (!skipped && probationaryStart && date >= probationaryStart) return 'Probationary Members';
    if (!probationaryStart && currentGroup === 'Probationary Members') return 'Probationary Members';
    if (!traineeStart || date >= traineeStart) return 'Trainee Members';
    return currentMemberAttendanceGroup(member);
  }

  function memberHasAttendanceGroupHistory(member, group = activeAttendanceGroup()) {
    const normalizedGroup = normalizeAttendanceGroup(group);
    const currentGroup = currentMemberAttendanceGroup(member);
    if (normalizedGroup === 'Trainee Members') {
      return currentGroup !== 'Trainee Members' && Boolean(member?.traineeStartDate || member?.dateRegistered);
    }
    if (normalizedGroup === 'Probationary Members') {
      return currentGroup === 'Official Members' && Boolean(member?.probationaryStartDate || member?.probationarySkipped);
    }
    return currentGroup === 'Official Members' && !memberIsCurrentlyActive(member);
  }

  function memberMatchesAttendanceRosterMode(member, group = activeAttendanceGroup(), mode = activeAttendanceRosterMode()) {
    if (!member) return false;
    const normalizedGroup = normalizeAttendanceGroup(group);
    if (normalizeAttendanceRosterMode(mode) === 'Current') {
      return memberIsCurrentlyActive(member) && currentMemberAttendanceGroup(member) === normalizedGroup;
    }
    return memberHasAttendanceGroupHistory(member, normalizedGroup);
  }

  function attendanceRecordGroup(record, event, member) {
    if (ATTENDANCE_GROUPS.includes(record?.attendanceGroup)) return record.attendanceGroup;
    return memberAttendanceGroupOnDate(member, event?.date);
  }

  function memberEligibleForAttendanceEvent(member, event) {
    if (!memberMatchesAttendanceRosterMode(member) || !event) return false;

    // Current rosters must always show every person who is currently assigned to
    // the selected membership group. The event date must not hide their name.
    // The saved attendanceGroup field keeps Official, Trainee, and Probationary
    // attendance completely separate even when they use the same event.
    if (activeAttendanceRosterMode() === 'Current') return true;

    // Archive mode remains historical: show a former-stage member when the event
    // occurred during that stage or when a stored record already exists.
    const hasStoredRecord = attendance.some((record) =>
      sameId(record.eventId, event.id) &&
      sameId(record.memberId, member.id) &&
      attendanceRecordGroup(record, event, member) === activeAttendanceGroup() &&
      String(record.rosterModeAtEdit || 'Current') === String(activeAttendanceRosterMode())
    );
    return hasStoredRecord || memberAttendanceGroupOnDate(member, event.date) === activeAttendanceGroup();
  }

  function membersForEventAttendanceGroup(event) {
    if (!event) return [];
    return getMembers()
      .filter((member) => memberEligibleForAttendanceEvent(member, event))
      .sort((a, b) => String(a.fullName).localeCompare(String(b.fullName)));
  }

  function eventsForActiveSemester() {
    const semester = activeAttendanceSemester();
    const month = activeAttendanceMonth();
    const group = activeAttendanceGroup();
    return events.filter((event) =>
      normalizeSemester(event.semester) === semester &&
      eventBelongsToAttendanceGroup(event, group) &&
      String(event.date || '').slice(0, 7) === month
    );
  }

  function sortedEvents() {
    const now = today();
    return [...eventsForActiveSemester()].sort((a, b) => {
      const aUpcoming = a.date >= now ? 0 : 1;
      const bUpcoming = b.date >= now ? 0 : 1;
      if (aUpcoming !== bUpcoming) return aUpcoming - bUpcoming;
      return aUpcoming === 0 ? String(a.date).localeCompare(String(b.date)) : String(b.date).localeCompare(String(a.date));
    });
  }

  function eventMeta(event) {
    const times = [timeLabel(event.startTime), timeLabel(event.endTime)].filter(Boolean).join('–');
    return [eventAttendanceGroup(event), normalizeSemester(event.semester), dateLabel(event.date, true), times, event.venue].filter(Boolean).join(' • ');
  }

  function renderEventList() {
    const list = el('eventList');
    if (!list) return;
    const search = normalize(el('eventSearch')?.value);
    const semesterEvents = sortedEvents();
    const monthLabel = attendanceMonthLabel();
    const filtered = semesterEvents.filter((event) => !search || normalize([event.title, event.type, event.date, event.venue, event.semester].join(' ')).includes(search));
    if (el('eventListMonthLabel')) el('eventListMonthLabel').textContent = monthLabel;
    if (el('eventListHeading')) el('eventListHeading').textContent = `${monthLabel} Activities`;
    el('eventCountLabel').textContent = `${semesterEvents.length} activit${semesterEvents.length === 1 ? 'y' : 'ies'} in ${monthLabel}`;
    list.innerHTML = filtered.length ? filtered.map((event) => {
      const rosterMembers = membersForEventAttendanceGroup(event);
      const memberMap = new Map(rosterMembers.map((member) => [String(member.id), member]));
      const records = attendance.filter((item) => {
        const member = memberMap.get(String(item.memberId));
        return sameId(item.eventId, event.id) && item.status && member &&
          attendanceRecordGroup(item, event, member) === activeAttendanceGroup() &&
          String(item.rosterModeAtEdit || 'Current') === String(activeAttendanceRosterMode());
      });
      const present = records.filter((item) => item.status === 'Present' || item.status === 'Late').length;
      const workflowState = window.LSOAttendanceGovernance?.workflowState?.(event, activeAttendanceGroup(), activeAttendanceRosterMode()) || 'Draft';
      const recordLabel = `${records.length ? `${present}/${records.length} attended` : `${rosterMembers.length} ${attendanceGroupShortLabel().toLowerCase()} in roster`} • ${workflowState}`;
      return `<button class="event-card ${sameId(selectedEventId, event.id) ? 'active' : ''}" data-event-id="${safeText(event.id)}">
        <span class="event-date-box"><strong>${safeText(String(event.date || '').slice(8, 10) || '—')}</strong><small>${safeText(new Date(`${event.date}T00:00:00`).toLocaleDateString('en-PH', { month: 'short' }))}</small></span>
        <span class="event-copy"><strong>${safeText(event.title)}</strong><small>${safeText(eventMeta(event))}</small><em>${safeText(recordLabel)}</em></span>
      </button>`;
    }).join('') : `<div class="empty-state compact-empty month-empty-state"><div class="empty-icon">♫</div><h4>No activities in ${safeText(monthLabel)}</h4><p>This month has its own workspace. Create a rehearsal, performance, meeting, or other activity for the selected month.</p></div>`;
  }

  function openEventModal(event = null) {
    el('eventForm').reset();
    formMessage('eventFormMessage');
    el('editingEventId').value = event?.id || '';
    el('eventModalTitle').textContent = event ? 'Edit Event' : 'Create Event';
    el('eventTitle').value = event?.title || '';
    el('eventType').value = event?.type || 'Rehearsal';
    if (el('eventSemester')) el('eventSemester').value = normalizeSemester(event?.semester || activeAttendanceSemester());
    if (el('eventAttendanceGroup')) el('eventAttendanceGroup').value = normalizeAttendanceGroup(event ? eventAttendanceGroup(event) : activeAttendanceGroup());
    el('eventDate').value = event?.date || selectedAttendanceDateForMonth();
    el('eventStartTime').value = event?.startTime || '';
    el('eventEndTime').value = event?.endTime || '';
    el('eventVenue').value = event?.venue || '';
    el('eventNotes').value = event?.notes || '';
    showModal('eventModal');
    setTimeout(() => el('eventTitle').focus(), 30);
  }

  function saveEvent(eventObject) {
    const index = events.findIndex((item) => sameId(item.id, eventObject.id));
    const existing = index >= 0 ? events[index] : null;
    if (index >= 0) events[index] = eventObject;
    else events.push(eventObject);
    const saved = saveArray(EVENTS_KEY, events);
    if (saved === false) {
      // Roll back the in-memory change so a rejected write never shows up as a
      // created/edited activity that the next shared-database poll would drop.
      if (index >= 0 && existing) events[index] = existing;
      else if (index < 0) events.pop();
      return false;
    }
    selectedEventId = eventObject.id;
    renderAttendance();
    return true;
  }

  function handleEventSubmit(event) {
    event.preventDefault();
    if (!canManageEvents()) { toast('Your role cannot create or edit activities.', true); return; }
    const id = el('editingEventId').value || uid('event');
    const existing = events.find((item) => sameId(item.id, id));
    const record = {
      ...(existing || {}),
      id,
      title: el('eventTitle').value.trim(),
      type: el('eventType').value,
      semester: normalizeSemester(el('eventSemester')?.value || activeAttendanceSemester()),
      attendanceGroup: normalizeAttendanceGroup(el('eventAttendanceGroup')?.value || activeAttendanceGroup()),
      attendanceGroups: [normalizeAttendanceGroup(el('eventAttendanceGroup')?.value || activeAttendanceGroup())],
      date: el('eventDate').value,
      startTime: el('eventStartTime').value,
      endTime: el('eventEndTime').value,
      venue: el('eventVenue').value.trim(),
      notes: el('eventNotes').value.trim(),
      createdAt: existing?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    if (!record.title || !record.date || !ATTENDANCE_SEMESTERS.includes(record.semester) || !ATTENDANCE_GROUPS.includes(record.attendanceGroup)) {
      formMessage('eventFormMessage', 'Event Title, Attendance Calendar, Semester, and Date are required.');
      return;
    }
    if (!canUseAttendanceGroup(record.attendanceGroup)) {
      formMessage('eventFormMessage', 'Your account is not permitted to create activities in this attendance calendar.');
      return;
    }
    const targetMonthState = window.LSOAttendanceGovernance?.getMonthState?.(
      String(record.date || '').slice(0, 7), record.semester, record.attendanceGroup, 'Current'
    );
    if (targetMonthState && ['In Review', 'Finalized'].includes(targetMonthState.state)) {
      formMessage('eventFormMessage', targetMonthState.state === 'In Review'
        ? 'This attendance month is in Review. Return it for corrections before creating or editing an activity.'
        : 'This attendance month is finalized. Reopen it before creating or editing an activity.');
      return;
    }
    if (record.startTime && record.endTime && record.endTime <= record.startTime) {
      formMessage('eventFormMessage', 'End Time must be later than Start Time.');
      return;
    }
    if (saveEvent(record) === false) {
      formMessage('eventFormMessage', 'This activity could not be saved. No changes were stored — try again or ask an Administrator to check this role’s data access.');
      return;
    }
    hideModal('eventModal');
    logActivity(existing ? 'Updated event' : 'Created event', 'Attendance', `${record.title} • ${record.attendanceGroup} • ${record.date}`);
    toast(existing ? 'Event updated.' : 'Event created.');
  }

  function getAttendanceEntry(eventId, memberId) {
    const event = events.find((item) => sameId(item.id, eventId));
    const member = getMembers().find((item) => sameId(item.id, memberId));
    return attendance.find((entry) =>
      sameId(entry.eventId, eventId) &&
      sameId(entry.memberId, memberId) &&
      attendanceRecordGroup(entry, event, member) === activeAttendanceGroup() &&
      String(entry.rosterModeAtEdit || 'Current') === String(activeAttendanceRosterMode())
    ) || null;
  }

  function attendanceStats(eventId) {
    const event = events.find((item) => sameId(item.id, eventId));
    const members = membersForEventAttendanceGroup(event);
    const memberMap = new Map(members.map((member) => [String(member.id), member]));
    const records = attendance.filter((entry) => {
      const member = memberMap.get(String(entry.memberId));
      return sameId(entry.eventId, eventId) && entry.status && member &&
        attendanceRecordGroup(entry, event, member) === activeAttendanceGroup() &&
        String(entry.rosterModeAtEdit || 'Current') === String(activeAttendanceRosterMode());
    });
    const count = (status) => records.filter((entry) => entry.status === status).length;
    return {
      total: records.length,
      present: count('Present'),
      late: count('Late'),
      excused: count('Excused'),
      absent: count('Absent'),
      notRequired: count('Not Required')
    };
  }

  // ---------------------------------------------------------------------------
  // V83 — Attendance roster input protection
  //
  // The roster is rendered by replacing the whole #attendanceRosterBody HTML.
  // Every background refresh — the shared-database poll, another officer saving
  // from another device, the attendance governance reconciliation, and this
  // device's own save round-trip — used to rebuild it straight from stored
  // records, so anything the officer had typed but not yet saved was destroyed.
  // The roster appeared to "refresh by itself every second", Save replied
  // "No attendance changes to save", and attendance could not be recorded.
  //
  // These helpers keep the LIVE DOM authoritative for unsaved edits:
  //   1. capture the delta between the screen and the last render (the draft);
  //   2. re-apply that delta on top of whatever the refresh produced;
  //   3. skip the DOM write entirely when the stored roster did not change;
  //   4. never rebuild while the officer is editing, and never rebuild more
  //      often than the refresh floor — a hard stop for refresh storms.
  // ---------------------------------------------------------------------------
  const ROSTER_REFRESH_FLOOR_MS = 2200;
  const ROSTER_BACKOFF_LIMIT = 4;
  const ATTENDANCE_RELEVANT_KEYS = new Set([
    EVENTS_KEY, ATTENDANCE_KEY, MEMBERS_KEY, SETTINGS_KEY, MONTHLY_REPORTS_KEY
  ]);
  let rosterPristine = new Map();  // memberId -> { status, remarks } exactly as last rendered
  let rosterDraft = new Map();     // memberId -> { status, remarks } unsaved officer edits
  let rosterLastHtml = '';
  let rosterLastBuildAt = 0;
  let rosterRendering = false;
  let rosterRefreshTimer = 0;
  let rosterRefreshPending = false;
  let rosterRefreshBurst = 0;
  let rosterFocus = null;
  let rosterScopeKey = '';
  let rosterDraftIndicatorCount = 0;

  function rosterRowValues(body) {
    const values = new Map();
    qsa('[data-attendance-member]', body).forEach((row) => {
      const status = row.querySelector('.attendance-status');
      const remarks = row.querySelector('.attendance-remarks');
      values.set(String(row.dataset.attendanceMember), {
        status: status ? String(status.value || '') : '',
        remarks: remarks ? String(remarks.value || '') : ''
      });
    });
    return values;
  }

  // Snapshot what the officer has changed since the last render, plus the field
  // that currently has focus, so a rebuild can put both back.
  function captureRosterDraft() {
    const body = el('attendanceRosterBody');
    if (!body || !selectedEventId) { rosterDraft = new Map(); return; }
    const live = rosterRowValues(body);
    const draft = new Map();
    live.forEach((value, memberId) => {
      const pristine = rosterPristine.get(memberId) || { status: '', remarks: '' };
      if (value.status !== pristine.status || value.remarks !== pristine.remarks) draft.set(memberId, value);
    });
    rosterDraft = draft;
    const active = document.activeElement;
    if (active && body.contains(active)) {
      const row = active.closest('[data-attendance-member]');
      if (row) {
        rosterFocus = {
          memberId: String(row.dataset.attendanceMember),
          field: active.classList.contains('attendance-remarks') ? 'remarks' : 'status',
          start: typeof active.selectionStart === 'number' ? active.selectionStart : null,
          end: typeof active.selectionEnd === 'number' ? active.selectionEnd : null
        };
      }
    }
  }

  function applyRosterDraft(body) {
    let restored = 0;
    rosterDraft.forEach((value, memberId) => {
      const row = body.querySelector(`[data-attendance-member="${memberId.replace(/"/g, '\\"')}"]`);
      if (!row) return;
      const status = row.querySelector('.attendance-status');
      const remarks = row.querySelector('.attendance-remarks');
      if (status && !status.disabled && status.value !== value.status) status.value = value.status;
      if (remarks && !remarks.readOnly && remarks.value !== value.remarks) remarks.value = value.remarks;
      row.classList.add('attendance-row-draft');
      restored += 1;
    });
    if (rosterFocus) {
      const row = body.querySelector(`[data-attendance-member="${rosterFocus.memberId.replace(/"/g, '\\"')}"]`);
      const field = row?.querySelector(rosterFocus.field === 'remarks' ? '.attendance-remarks' : '.attendance-status');
      const active = document.activeElement;
      const focusLost = !active || active === document.body || active === document.documentElement;
      if (field && focusLost) {
        field.focus({ preventScroll: true });
        if (rosterFocus.start !== null && typeof field.setSelectionRange === 'function') {
          try { field.setSelectionRange(rosterFocus.start, rosterFocus.end ?? rosterFocus.start); } catch { /* non-text control */ }
        }
      }
      rosterFocus = null;
    }
    return restored;
  }

  // Owns its own element: #attendanceRecordingState is owned by the attendance
  // governance module and is rewritten on every governance render.
  function updateRosterDraftIndicator() {
    const count = rosterDraft.size;
    if (count === rosterDraftIndicatorCount) return;
    rosterDraftIndicatorCount = count;
    let indicator = el('attendanceDraftIndicator');
    const anchor = el('attendanceRecordingState');
    if (!indicator) {
      if (!anchor) return;
      indicator = document.createElement('div');
      indicator.id = 'attendanceDraftIndicator';
      indicator.className = 'attendance-draft-indicator';
      indicator.setAttribute('aria-live', 'polite');
      anchor.parentNode.insertBefore(indicator, anchor.nextSibling);
    }
    if (!count) {
      indicator.hidden = true;
      indicator.textContent = '';
      return;
    }
    indicator.hidden = false;
    indicator.innerHTML = `<strong>${count} unsaved change${count === 1 ? '' : 's'}</strong><span>Kept on screen while the shared database refreshes. Select Save Attendance to store them.</span>`;
  }

  function rosterIsBeingEdited() {
    if (rosterDraft.size) return true;
    const body = el('attendanceRosterBody');
    const active = document.activeElement;
    if (!body || !active || !body.contains(active)) return false;
    return Boolean(active.classList?.contains('attendance-status') || active.classList?.contains('attendance-remarks'));
  }

  function scheduleRosterCatchUp(delay = ROSTER_REFRESH_FLOOR_MS) {
    clearTimeout(rosterRefreshTimer);
    rosterRefreshTimer = window.setTimeout(() => {
      rosterRefreshTimer = 0;
      if (!rosterRefreshPending) return;
      refreshAttendanceFromBackground({ force: true });
    }, Math.max(400, delay));
  }

  // Background refreshes (shared-database events) must never interrupt data
  // entry. They are filtered by key, deferred while the roster is being edited,
  // and throttled so a refresh storm cannot rebuild the roster every second.
  function refreshAttendanceFromBackground(options = {}) {
    if (activeViewId() !== 'attendanceView') return;
    if (document.hidden) { rosterRefreshPending = true; return; }
    const keys = options.keys instanceof Set ? [...options.keys] : Array.isArray(options.keys) ? options.keys : [];
    if (keys.length && !keys.some((key) => ATTENDANCE_RELEVANT_KEYS.has(key))) return;
    const now = Date.now();
    // A refresh storm (many devices saving at once) must not rebuild the roster
    // several times per second: after a few queued refreshes the floor widens.
    if (rosterRefreshPending && now - rosterLastBuildAt > 3000) rosterRefreshBurst += 1;
    const floor = rosterRefreshBurst >= ROSTER_BACKOFF_LIMIT ? ROSTER_REFRESH_FLOOR_MS * 3 : ROSTER_REFRESH_FLOOR_MS;
    const wait = Math.max(0, floor - (now - rosterLastBuildAt));
    const editing = rosterIsBeingEdited();
    if (!options.force && (wait > 0 || editing)) {
      rosterRefreshPending = true;
      scheduleRosterCatchUp(editing ? ROSTER_REFRESH_FLOOR_MS : wait);
      return;
    }
    clearTimeout(rosterRefreshTimer);
    rosterRefreshTimer = 0;
    rosterRefreshPending = false;
    rosterRefreshBurst = 0;
    rosterLastBuildAt = now;
    renderAttendance();
  }

  function renderAttendanceRoster() {
    const body = el('attendanceRosterBody');
    if (!body || !selectedEventId) return;
    // Only capture the in-progress draft for rebuilds that were NOT triggered by
    // renderAttendanceRoster itself (applyRosterDraft re-enters this guard).
    if (!rosterRendering) captureRosterDraft();
    const search = normalize(el('attendanceMemberSearch')?.value);
    const selectedEvent = events.find((item) => sameId(item.id, selectedEventId));
    const members = membersForEventAttendanceGroup(selectedEvent)
      .filter((member) => !search || normalize([member.fullName, member.membershipId, member.orchestraSection, member.primaryInstrument, member.periodGroup].join(' ')).includes(search));

    const nextHtml = members.length ? members.map((member) => {
      const entry = getAttendanceEntry(selectedEventId, member.id) || {};
      const onLeave = Boolean(window.LSOAttendanceGovernance?.isMemberOnLeaveForDate?.(member, selectedEvent?.date));
      const visibleStatus = onLeave ? 'Excused' : (entry.status || '');
      const visibleRemarks = onLeave
        ? (entry.remarks || 'Approved LOA — excluded from attendance ratings and absence tracking.')
        : (entry.remarks || '');
      return `<tr data-attendance-member="${safeText(member.id)}" data-loa-excused="${onLeave ? 'true' : 'false'}" class="${onLeave ? 'attendance-loa-row' : ''}">
        <td><div class="member-cell"><div class="member-avatar">${safeText(String(member.fullName || 'M').split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase())}</div><div><strong>${safeText(member.fullName)}</strong><small>${safeText(member.membershipId)} • ${safeText(member.primaryInstrument || 'No instrument')}${onLeave ? ' • Approved LOA' : ''}</small></div></div></td>
        <td><span class="badge ${onLeave ? 'badge-gold' : activeAttendanceRosterMode() === 'Archive' ? 'badge-gray' : 'badge-blue'}">${safeText(onLeave ? 'LOA • Excused' : activeAttendanceRosterMode() === 'Archive' ? `${attendanceGroupShortLabel()} Archive` : (member.periodGroup || member.membershipStage || '—'))}</span></td>
        <td>${safeText(member.orchestraSection || '—')}</td>
        <td><select class="attendance-status" aria-label="Attendance status for ${safeText(member.fullName)}" ${onLeave ? 'disabled aria-disabled="true" title="Approved LOA is automatically Excused."' : ''}>
          <option value="" ${!visibleStatus ? 'selected' : ''}>Not marked</option>
          ${['Present', 'Late', 'Excused', 'Absent', 'Not Required'].map((status) => `<option ${visibleStatus === status ? 'selected' : ''}>${status}</option>`).join('')}
        </select></td>
        <td><input class="attendance-remarks" value="${safeText(visibleRemarks)}" placeholder="Optional note" ${onLeave ? 'readonly aria-readonly="true" title="Approved LOA is automatically excluded from the rating."' : ''}/></td>
      </tr>`;
    }).join('') : `<tr><td colspan="5"><div class="empty-state compact-empty"><h4>No ${safeText(attendanceRosterModeLabel())} ${safeText(attendanceGroupShortLabel())} found</h4><p>${activeAttendanceRosterMode() === 'Archive' ? 'Completed-stage records for this event will appear here.' : 'Only members currently assigned to this stage appear here.'}</p></div></td></tr>`;

    // V83: a different activity, attendance group, or roster mode renders a
    // different roster, so drafts of the previous scope must not be carried over.
    const scopeKey = `${String(selectedEventId)}::${activeAttendanceGroup()}::${activeAttendanceRosterMode()}`;
    if (scopeKey !== rosterScopeKey) {
      rosterScopeKey = scopeKey;
      rosterDraft = new Map();
      rosterPristine = new Map();
      rosterFocus = null;
      rosterLastHtml = '';
    }

    // V83: when the stored roster renders exactly the same HTML, leave the DOM
    // untouched. That removes all refresh churn — no flicker, no lost input,
    // no lost focus — while a real change still renders immediately.
    if (nextHtml === rosterLastHtml && body.childElementCount) {
      updateRosterDraftIndicator();
      return;
    }
    rosterRendering = true;
    try {
      body.innerHTML = nextHtml;
    } finally {
      rosterRendering = false;
    }
    rosterLastHtml = nextHtml;
    // Capture pristine values from the freshly rendered (stored) DOM BEFORE the
    // unsaved draft is restored. Pristine must always describe what the shared
    // database holds: if it were captured after applyRosterDraft, the restored
    // draft values would become the new baseline, the next capture would treat
    // the officer's unsaved marks as already saved, and the draft map would be
    // wiped — losing the marks on the following rebuild.
    const renderedPristine = rosterRowValues(body);
    applyRosterDraft(body);
    rosterPristine = renderedPristine;
    updateRosterDraftIndicator();
  }

  function renderAttendanceSummary() {
    const container = el('attendanceSummary');
    if (!container || !selectedEventId) return;
    const stats = attendanceStats(selectedEventId);
    const items = [
      ['Present', stats.present], ['Late', stats.late], ['Excused', stats.excused], ['Absent', stats.absent], ['Recorded', stats.total]
    ];
    container.innerHTML = items.map(([label, value]) => `<div><span>${safeText(label)}</span><strong>${safeText(value)}</strong></div>`).join('');
  }

  function renderAttendanceWorkspace() {
    const monthEvents = sortedEvents();
    const event = monthEvents.find((item) => sameId(item.id, selectedEventId));
    el('attendancePlaceholder').classList.toggle('hidden', Boolean(event));
    el('attendanceWorkspace').classList.toggle('hidden', !event);
    if (!event) {
      const monthLabel = attendanceMonthLabel();
      if (el('attendancePlaceholderTitle')) {
        el('attendancePlaceholderTitle').textContent = monthEvents.length
          ? `Choose an activity in ${monthLabel}`
          : `${monthLabel} is ready for new activities`;
      }
      if (el('attendancePlaceholderText')) {
        el('attendancePlaceholderText').textContent = monthEvents.length
          ? 'Select an activity from this month to record or review attendance.'
          : 'Activities from other months remain safely stored and are not mixed into this month.';
      }
      // V83: no activity is on screen, so there is nothing left to keep unsaved.
      if (rosterDraft.size) { rosterDraft = new Map(); rosterFocus = null; }
      updateRosterDraftIndicator();
      return;
    }
    el('attendanceEventType').textContent = event.type || 'Activity';
    el('attendanceEventTitle').textContent = event.title;
    el('attendanceEventMeta').textContent = `${attendanceRosterModeLabel()} • ${activeAttendanceGroup()} • ${eventMeta(event)}${event.notes ? ` • ${event.notes}` : ''}`;
    if (el('attendanceRosterGroupLabel')) el('attendanceRosterGroupLabel').textContent = `${attendanceRosterModeLabel()}: ${attendanceGroupShortLabel()}`;
    renderAttendanceSummary();
    renderAttendanceRoster();
  }

  function renderAttendance() {
    const semesterEvents = sortedEvents();
    if (selectedEventId && !semesterEvents.some((event) => sameId(event.id, selectedEventId))) selectedEventId = semesterEvents[0]?.id || null;
    renderEventList();
    renderAttendanceWorkspace();
  }

  function saveAttendanceRoster() {
    if (!canSaveDraftAttendance()) { toast('Your role cannot save attendance drafts.', true); return; }
    if (!canUseAttendanceGroup()) { toast(window.LSORoleAccess?.deniedMessage?.('attendanceGroup') || 'This attendance group is not available for your role.', true); return; }
    if (!selectedEventId) return;
    const workflowEvent = events.find((item) => sameId(item.id, selectedEventId));
    if (window.LSOAttendanceGovernance?.isFinalized?.(workflowEvent, activeAttendanceGroup(), activeAttendanceRosterMode())) {
      toast('This attendance roster is finalized. Unlock it before making corrections.', true);
      return;
    }
    if (window.LSOAttendanceGovernance?.isVerified?.(workflowEvent, activeAttendanceGroup(), activeAttendanceRosterMode())) {
      toast('This attendance roster is Verified and locked. Unverify it before making corrections.', true);
      return;
    }
    const rows = qsa('[data-attendance-member]', el('attendanceRosterBody'));
    const now = new Date().toISOString();
    const attendanceBeforeSave = attendance.slice();
    let changed = false;
    rows.forEach((row) => {
      const memberId = row.dataset.attendanceMember;
      const onLeave = row.dataset.loaExcused === 'true';
      const status = onLeave ? 'Excused' : row.querySelector('.attendance-status').value;
      const remarks = onLeave
        ? (row.querySelector('.attendance-remarks').value.trim() || 'Approved LOA — excluded from attendance ratings and absence tracking.')
        : row.querySelector('.attendance-remarks').value.trim();
      const selectedEvent = events.find((item) => sameId(item.id, selectedEventId));
      const member = getMembers().find((item) => sameId(item.id, memberId));
      const index = attendance.findIndex((entry) =>
        String(entry.eventId) === String(selectedEventId) &&
        String(entry.memberId) === String(memberId) &&
        attendanceRecordGroup(entry, selectedEvent, member) === activeAttendanceGroup() &&
        String(entry.rosterModeAtEdit || 'Current') === String(activeAttendanceRosterMode())
      );
      if (!status && !remarks) {
        if (index >= 0) {
          attendance.splice(index, 1);
          changed = true;
        }
        return;
      }
      const existingRecord = index >= 0 ? attendance[index] : {};
      const same = index >= 0 &&
        String(existingRecord.status || '') === String(status || '') &&
        String(existingRecord.remarks || '') === String(remarks || '') &&
        String(existingRecord.attendanceGroup || activeAttendanceGroup()) === String(activeAttendanceGroup()) &&
        String(existingRecord.rosterModeAtEdit || 'Current') === String(activeAttendanceRosterMode()) &&
        Boolean(existingRecord.loaAutoExcused) === Boolean(onLeave);
      if (same) return;
      const record = {
        ...existingRecord,
        eventId: selectedEventId,
        memberId,
        status,
        remarks,
        attendanceGroup: activeAttendanceGroup(),
        rosterModeAtEdit: activeAttendanceRosterMode(),
        loaAutoExcused: onLeave,
        createdAt: existingRecord.createdAt || now,
        updatedAt: now,
        updatedBy: currentAccount()?.displayName || currentAccount()?.username || 'Administrator'
      };
      if (index >= 0) attendance[index] = record;
      else attendance.push(record);
      changed = true;
    });
    if (!changed) {
      toast('No attendance changes to save.');
      return;
    }
    // V83: the rows that were just written are no longer unsaved edits. Clear the
    // draft before re-rendering so the roster shows the stored values and the
    // "unsaved changes" indicator resets — but only AFTER the write succeeded.
    // A rejected write must keep the draft and skip the success path, otherwise
    // the officer sees "Attendance saved." while the next shared-database poll
    // silently reverts every mark.
    const saved = saveArray(ATTENDANCE_KEY, attendance, 'attendance-user-save');
    if (saved === false) {
      // Keep memory mirroring storage; the on-screen draft (still intact) keeps
      // the officer's marks visible as unsaved edits.
      attendance = attendanceBeforeSave;
      return;
    }
    rosterDraft = new Map();
    rosterFocus = null;
    const event = events.find((item) => sameId(item.id, selectedEventId));
    logActivity('Saved attendance', 'Attendance', `${event?.title || 'Event'} • ${attendanceRosterModeLabel()} • ${attendanceGroupShortLabel()} • ${rows.length} roster rows`);
    renderAttendance();
    renderAlerts();
    toast('Attendance saved.');
  }

  function deleteSelectedEvent() {
    if (!canDeleteEvents()) { toast('Only the Administrator can delete activities.', true); return; }
    const event = events.find((item) => sameId(item.id, selectedEventId));
    if (!event) return;
    if (!window.confirm(`Delete “${event.title}” and all of its attendance records?`)) return;
    events = events.filter((item) => !sameId(item.id, event.id));
    attendance = attendance.filter((entry) => !sameId(entry.eventId, event.id));
    saveArray(EVENTS_KEY, events);
    saveArray(ATTENDANCE_KEY, attendance);
    logActivity('Deleted event', 'Attendance', `${event.title} • ${event.date}`);
    selectedEventId = sortedEvents()[0]?.id || null;
    renderAttendance();
    renderAlerts();
    toast('Event and attendance records deleted.');
  }

  function getMemberAttendance(memberId) {
    const member = getMembers().find((item) => sameId(item.id, memberId));
    if (!member) return { sessions: 0, attended: 0, rate: null };
    const targetGroup = currentMemberAttendanceGroup(member);
    const eventMap = new Map(events.map((event) => [String(event.id), event]));
    const records = attendance.filter((entry) => {
      const event = eventMap.get(String(entry.eventId));
      return sameId(entry.memberId, memberId) && event && attendanceRecordGroup(entry, event, member) === targetGroup;
    });
    const counted = records.filter((entry) => ['Present', 'Late', 'Absent'].includes(entry.status));
    const attended = counted.filter((entry) => ['Present', 'Late'].includes(entry.status)).length;
    return {
      sessions: counted.length,
      attended,
      rate: counted.length ? Math.round((attended / counted.length) * 100) : null
    };
  }

  // Instrument inventory
  function instrumentStatus(item) {
    if (item.manualStatus) return item.manualStatus;
    if (['Needs Repair', 'Unserviceable'].includes(item.condition)) return 'Maintenance';
    return item.assignedMemberId ? 'Issued' : 'Available';
  }

  function instrumentIsOverdue(item) {
    return instrumentStatus(item) === 'Issued' && item.expectedReturn && item.expectedReturn < today();
  }

  function memberName(memberId) {
    return getMembers().find((member) => member.id === memberId)?.fullName || '';
  }

  function renderInstrumentMemberOptions(selected = '') {
    const select = el('instrumentAssignedMember');
    if (!select) return;
    const members = getMembers().sort((a, b) => String(a.fullName).localeCompare(String(b.fullName)));
    select.innerHTML = '<option value="">Unassigned / Available</option>' + members.map((member) => `<option value="${safeText(member.id)}" ${member.id === selected ? 'selected' : ''}>${safeText(member.fullName)} — ${safeText(member.membershipId)}</option>`).join('');
  }

  function renderInventoryMetrics() {
    const container = el('inventoryMetrics');
    if (!container) return;
    const count = (status) => instruments.filter((item) => instrumentStatus(item) === status).length;
    const overdue = instruments.filter(instrumentIsOverdue).length;
    const data = [
      ['Total Assets', instruments.length], ['Available', count('Available')], ['Issued', count('Issued')], ['Maintenance', count('Maintenance')], ['Overdue Returns', overdue]
    ];
    container.innerHTML = data.map(([label, value]) => `<div class="inventory-metric"><span>${safeText(label)}</span><strong>${safeText(value)}</strong></div>`).join('');
  }

  function renderInstruments() {
    renderInventoryMetrics();
    const body = el('instrumentTableBody');
    if (!body) return;
    const search = normalize(el('instrumentSearch')?.value);
    const status = el('instrumentStatusFilter')?.value || '';
    const condition = el('instrumentConditionFilter')?.value || '';
    const category = el('instrumentCategoryFilter')?.value || '';
    const filtered = [...instruments].filter((item) => {
      const itemStatus = instrumentStatus(item);
      const haystack = normalize([item.assetCode, item.name, item.brand, item.model, item.serialNumber, memberName(item.assignedMemberId)].join(' '));
      return (!search || haystack.includes(search)) && (!status || itemStatus === status) && (!condition || item.condition === condition) && (!category || item.category === category);
    }).sort((a, b) => String(a.assetCode).localeCompare(String(b.assetCode)));

    el('instrumentCountLabel').textContent = `${instruments.length} instrument${instruments.length === 1 ? '' : 's'} • ${filtered.length} shown`;
    el('instrumentEmpty').classList.toggle('hidden', Boolean(filtered.length));
    body.innerHTML = filtered.map((item) => {
      const statusValue = instrumentStatus(item);
      const overdue = instrumentIsOverdue(item);
      const statusClass = statusValue === 'Available' ? 'badge-green' : statusValue === 'Issued' ? 'badge-blue' : statusValue === 'Maintenance' ? 'badge-red' : 'badge-gray';
      return `<tr>
        <td><strong>${safeText(item.assetCode)}</strong><small class="table-subtext">${safeText(item.serialNumber || 'No serial number')}</small></td>
        <td><strong>${safeText(item.name)}</strong><small class="table-subtext">${safeText([item.brand, item.model].filter(Boolean).join(' ') || 'No brand/model')}</small></td>
        <td>${safeText(item.category || '—')}</td>
        <td><span class="badge ${['Needs Repair', 'Unserviceable'].includes(item.condition) ? 'badge-red' : item.condition === 'Fair' ? 'badge-gold' : 'badge-green'}">${safeText(item.condition || '—')}</span></td>
        <td>${safeText(memberName(item.assignedMemberId) || 'Unassigned')}</td>
        <td class="${overdue ? 'overdue-text' : ''}">${safeText(item.expectedReturn ? dateLabel(item.expectedReturn, true) : '—')}${overdue ? '<small class="table-subtext">Overdue</small>' : ''}</td>
        <td><span class="badge ${statusClass}">${safeText(statusValue)}</span></td>
        <td><div class="table-actions"><button class="small-button" data-instrument-action="edit" data-id="${safeText(item.id)}">Edit</button><button class="small-button danger" data-instrument-action="delete" data-id="${safeText(item.id)}">Delete</button></div></td>
      </tr>`;
    }).join('');
  }

  function openInstrumentModal(item = null) {
    el('instrumentForm').reset();
    formMessage('instrumentFormMessage');
    el('editingInstrumentId').value = item?.id || '';
    el('instrumentModalTitle').textContent = item ? 'Edit Instrument' : 'Add Instrument';
    el('instrumentAssetCode').value = item?.assetCode || '';
    el('instrumentName').value = item?.name || '';
    el('instrumentCategory').value = item?.category || '';
    el('instrumentCondition').value = item?.condition || 'Excellent';
    el('instrumentBrand').value = item?.brand || '';
    el('instrumentModel').value = item?.model || '';
    el('instrumentSerialNumber').value = item?.serialNumber || '';
    renderInstrumentMemberOptions(item?.assignedMemberId || '');
    el('instrumentDateIssued').value = item?.dateIssued || '';
    el('instrumentExpectedReturn').value = item?.expectedReturn || '';
    el('instrumentManualStatus').value = item?.manualStatus || '';
    el('instrumentLocation').value = item?.location || '';
    el('instrumentNotes').value = item?.notes || '';
    showModal('instrumentModal');
    setTimeout(() => el('instrumentAssetCode').focus(), 30);
  }

  function handleInstrumentSubmit(event) {
    event.preventDefault();
    if (!isAdmin()) { toast('Administrator access is required to modify inventory.', true); return; }
    const id = el('editingInstrumentId').value || uid('instrument');
    const existing = instruments.find((item) => item.id === id);
    const record = {
      id,
      assetCode: el('instrumentAssetCode').value.trim(),
      name: el('instrumentName').value.trim(),
      category: el('instrumentCategory').value,
      condition: el('instrumentCondition').value,
      brand: el('instrumentBrand').value.trim(),
      model: el('instrumentModel').value.trim(),
      serialNumber: el('instrumentSerialNumber').value.trim(),
      assignedMemberId: el('instrumentAssignedMember').value,
      dateIssued: el('instrumentDateIssued').value,
      expectedReturn: el('instrumentExpectedReturn').value,
      manualStatus: el('instrumentManualStatus').value,
      location: el('instrumentLocation').value.trim(),
      notes: el('instrumentNotes').value.trim(),
      createdAt: existing?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    if (!record.assetCode || !record.name || !record.category || !record.condition) {
      formMessage('instrumentFormMessage', 'Asset Code, Instrument Name, Category, and Condition are required.');
      return;
    }
    const duplicateAsset = instruments.find((item) => item.id !== id && normalize(item.assetCode) === normalize(record.assetCode));
    if (duplicateAsset) {
      formMessage('instrumentFormMessage', `Asset Code already belongs to ${duplicateAsset.name}.`);
      return;
    }
    if (record.serialNumber) {
      const duplicateSerial = instruments.find((item) => item.id !== id && normalize(item.serialNumber) === normalize(record.serialNumber));
      if (duplicateSerial) {
        formMessage('instrumentFormMessage', `Serial Number already belongs to ${duplicateSerial.name}.`);
        return;
      }
    }
    if (!record.assignedMemberId) {
      record.dateIssued = '';
      record.expectedReturn = '';
    } else if (!record.dateIssued) {
      record.dateIssued = today();
    }
    const index = instruments.findIndex((item) => item.id === id);
    if (index >= 0) instruments[index] = record;
    else instruments.push(record);
    saveArray(INSTRUMENTS_KEY, instruments);
    hideModal('instrumentModal');
    logActivity(existing ? 'Updated instrument' : 'Added instrument', 'Inventory', `${record.assetCode} • ${record.name}${record.assignedMemberId ? ` • assigned to ${memberName(record.assignedMemberId)}` : ''}`);
    renderInstruments();
    renderAlerts();
    toast(existing ? 'Instrument record updated.' : 'Instrument added to inventory.');
  }

  function deleteInstrument(id) {
    if (!isAdmin()) { toast('Administrator access is required to delete inventory records.', true); return; }
    const item = instruments.find((instrument) => instrument.id === id);
    if (!item) return;
    if (!isAdmin()) {
      toast('Administrator access is required to delete an instrument record.', true);
      return;
    }
    if (!window.confirm(`Delete ${item.assetCode} — ${item.name}?`)) return;
    instruments = instruments.filter((instrument) => instrument.id !== id);
    saveArray(INSTRUMENTS_KEY, instruments);
    logActivity('Deleted instrument', 'Inventory', `${item.assetCode} • ${item.name}`);
    renderInstruments();
    renderAlerts();
    toast('Instrument record deleted.');
  }

  function exportInstrumentCsv() {
    const headers = ['Asset Code', 'Instrument', 'Category', 'Condition', 'Brand', 'Model', 'Serial Number', 'Status', 'Assigned Member', 'Date Issued', 'Expected Return', 'Storage Location', 'Notes'];
    const rows = instruments.map((item) => [
      item.assetCode, item.name, item.category, item.condition, item.brand, item.model, item.serialNumber, instrumentStatus(item), memberName(item.assignedMemberId), item.dateIssued, item.expectedReturn, item.location, item.notes
    ]);
    const csv = [headers, ...rows].map((row) => row.map(csvEscape).join(',')).join('\r\n');
    downloadBlob(`LSO_Instrument_Inventory_${today()}.csv`, new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }));
    logActivity('Exported instrument inventory', 'Inventory', `${instruments.length} records`);
    toast('Instrument inventory exported.');
  }

  // Alerts and system-wide action center
  function nextTransition(member) {
    const current = today();
    const candidates = [
      ['Probationary', member.probationaryStartDate],
      ['Membership Period', member.regularMemberDate]
    ].filter(([, date]) => date && date > current).sort((a, b) => a[1].localeCompare(b[1]));
    return candidates[0] || null;
  }

  function actionItem(item = {}) {
    return {
      id: item.id || uid('action'),
      type: item.type || 'system',
      module: item.module || 'System',
      stage: item.stage || 'review',
      severity: ['high', 'medium', 'low'].includes(item.severity) ? item.severity : 'medium',
      title: item.title || 'Work item',
      detail: item.detail || '',
      memberId: item.memberId || '',
      eventId: item.eventId || '',
      viewId: item.viewId || '',
      targetId: item.targetId || '',
      routeType: item.routeType || '',
      punchType: item.punchType || '',
      attendanceGroup: item.attendanceGroup || '',
      semester: item.semester || '',
      month: item.month || '',
      actionLabel: item.actionLabel || 'Open'
    };
  }

  function buildAlerts() {
    const settings = loadSettings();
    const alertDays = Number(settings.alertDays) || 30;
    const attendanceThreshold = Number(settings.attendanceThreshold) || 75;
    const members = getMembers();
    const alerts = [];

    members.forEach((member) => {
      const transition = nextTransition(member);
      if (transition) {
        const days = daysBetween(today(), transition[1]);
        if (days !== null && days >= 0 && days <= alertDays) {
          alerts.push(actionItem({
            id: `transition:${member.id}:${transition[1]}`, type: 'transition', module: 'Membership', stage: 'monitor',
            severity: days <= 7 ? 'high' : 'low', title: `${member.fullName} moves to ${transition[0]}`,
            detail: `${dateLabel(transition[1], true)} • ${days === 0 ? 'Today' : `${days} day${days === 1 ? '' : 's'} remaining`}`,
            memberId: member.id, actionLabel: 'Open Member'
          }));
        }
      }
      if (member.reviewStatus === 'Overdue') {
        alerts.push(actionItem({ id: `profile-overdue:${member.id}`, type: 'profile', module: 'Members', stage: 'review', severity: 'high', title: `${member.fullName} has an overdue profile review`, detail: `Last reviewed: ${dateLabel(member.lastProfileReview, true)}`, memberId: member.id, actionLabel: 'Review Profile' }));
      } else if (member.reviewStatus === 'For Review' || Number(member.recordQuality || 0) < 80) {
        alerts.push(actionItem({ id: `profile-review:${member.id}`, type: 'profile', module: 'Members', stage: 'review', severity: 'medium', title: `${member.fullName} needs a record review`, detail: `${member.recordQuality || 0}% complete • ${member.reviewStatus || 'For Review'}`, memberId: member.id, actionLabel: 'Review Profile' }));
      }
      const attendanceGroup = currentMemberAttendanceGroup(member);
      if (canUseAttendanceGroup(attendanceGroup)) {
        const attendanceInfo = getMemberAttendance(member.id);
        if (attendanceInfo.sessions >= 3 && attendanceInfo.rate < attendanceThreshold) {
          alerts.push(actionItem({ id: `attendance-rate:${member.id}`, type: 'attendance', module: 'Attendance', stage: 'review', severity: 'high', title: `${member.fullName} has low attendance`, detail: `${attendanceInfo.rate}% across ${attendanceInfo.sessions} counted activities`, memberId: member.id, viewId: 'attendanceView', targetId: member.id, routeType: 'attendance-member', actionLabel: 'Open Attendance' }));
        }
        const attendanceSignals = window.LSOAttendanceGovernance?.memberSignals?.(member.id, attendanceThreshold);
        if (attendanceSignals?.absenceStreak >= 2) {
          alerts.push(actionItem({ id: `attendance-absence:${member.id}`, type: 'attendance', module: 'Attendance', stage: 'review', severity: 'high', title: `${member.fullName} has consecutive absences`, detail: `${attendanceSignals.absenceStreak} consecutive counted absences in the current attendance group`, memberId: member.id, viewId: 'attendanceView', targetId: member.id, routeType: 'attendance-member', actionLabel: 'Open Attendance' }));
        }
        if (attendanceSignals?.lateCount >= 3) {
          alerts.push(actionItem({ id: `attendance-late:${member.id}`, type: 'attendance', module: 'Attendance', stage: 'review', severity: 'medium', title: `${member.fullName} has repeated lateness`, detail: `${attendanceSignals.lateCount} Late records in the selected semester`, memberId: member.id, viewId: 'attendanceView', targetId: member.id, routeType: 'attendance-member', actionLabel: 'Open Attendance' }));
        }
      }
    });

    (window.LSOAttendanceGovernance?.buildAlerts?.() || []).forEach((alert) => {
      const monthWorkflow = alert.action === 'attendance-month-review';
      const targetId = monthWorkflow ? `${alert.semester || ''}::${alert.attendanceGroup || ''}::${alert.month || ''}` : (alert.targetId || '');
      alerts.push(actionItem({
        ...alert,
        id: `attendance-workflow:${alert.eventId || targetId || alert.title}`,
        module: 'Attendance', stage: monthWorkflow ? 'review' : 'complete',
        viewId: 'attendanceView', targetId,
        routeType: monthWorkflow ? 'attendance-month-workflow' : (alert.routeType || ''),
        actionLabel: monthWorkflow ? 'Open Monthly Review' : 'Open Attendance'
      }));
    });

    if (isAdmin()) {
      (window.LSOAuth?.loadAccounts?.() || []).filter((account) => !account.isDefault && account.approvalStatus === 'Pending').forEach((account) => {
        alerts.push(actionItem({ id: `account:${account.id}`, type: 'account', module: 'Accounts', stage: 'review', severity: 'high', title: `${account.displayName || account.username} is awaiting account approval`, detail: `@${account.username} • Choose a role${account.role === 'Trainee/Probationary' ? ' and linked member' : ''}, then approve.`, viewId: 'accountsView', targetId: account.id, actionLabel: 'Review Account' }));
      });
    }

    const duty = window.LSODutyHours?.getData?.() || loadDutyHours();
    if (can('reviewDutyPunches')) {
      (duty.entries || []).forEach((entry) => {
        const dutyMember = members.find((member) => member.id === entry.memberId);
        const dutyName = dutyMember?.fullName || entry.submittedByUsername || 'Duty Hours member';
        if (entry.timeInApprovalStatus === 'Pending') alerts.push(actionItem({ id: `duty-in:${entry.id}`, type: 'duty', module: 'Duty Hours', stage: 'review', severity: 'high', title: `${dutyName} submitted Time In`, detail: `${entry.date || 'No date'} • Review the exact Time In punch.`, viewId: 'dutyHoursView', targetId: entry.id, routeType: 'duty-punch', punchType: 'TimeIn', actionLabel: 'Review Time In' }));
        if (entry.timeOutApprovalStatus === 'Pending') alerts.push(actionItem({ id: `duty-out:${entry.id}`, type: 'duty', module: 'Duty Hours', stage: 'review', severity: 'high', title: `${dutyName} submitted Time Out`, detail: `${entry.date || 'No date'} • Review the exact Time Out punch.`, viewId: 'dutyHoursView', targetId: entry.id, routeType: 'duty-punch', punchType: 'TimeOut', actionLabel: 'Review Time Out' }));
      });
    }

    if (can('editMonthlyReport')) {
      const reports = loadMonthlyReports().reports || {};
      Object.values(reports).forEach((report) => {
        if (report?.month && report.workflowStatus !== 'Finalized') alerts.push(actionItem({ id: `monthly:${report.month}`, type: 'report', module: 'Monthly Report', stage: 'complete', severity: 'medium', title: `${report.month} Monthly Report remains Draft`, detail: 'Complete the required filing information and finalize it when verified.', viewId: 'monthlyReportView', targetId: report.month, actionLabel: 'Continue Report' }));
      });
    }

    if (isAdmin()) {
      const enterprise = window.LSOEnterprise?.getNotifications?.() || [];
      enterprise.filter((notice) => notice.actionType === 'system-health').forEach((notice) => alerts.push(actionItem({ id: notice.id, type: 'system', module: 'System Administration', stage: 'verify', severity: notice.severity || 'high', title: notice.title, detail: notice.detail, viewId: 'systemHealthView', targetId: 'diagnostics', actionLabel: 'Open Diagnostics' })));
    }

    const unique = new Map();
    alerts.forEach((alert) => { if (!unique.has(alert.id)) unique.set(alert.id, alert); });
    const severityOrder = { high: 0, medium: 1, low: 2 };
    const stageOrder = { review: 0, complete: 1, verify: 2, monitor: 3 };
    return [...unique.values()].sort((a, b) => (stageOrder[a.stage] ?? 9) - (stageOrder[b.stage] ?? 9) || severityOrder[a.severity] - severityOrder[b.severity] || a.title.localeCompare(b.title));
  }

  function alertIcon(type) {
    return ({ transition: '→', profile: 'ID', attendance: '%', account: 'AC', duty: 'DH', report: 'PDF', system: '!' })[type] || '•';
  }

  function clearNotificationTargetHighlight() {
    document.querySelectorAll('.notification-target-highlight').forEach((node) => node.classList.remove('notification-target-highlight'));
  }

  function highlightNotificationTarget(node) {
    if (!node) return false;
    clearNotificationTargetHighlight();
    node.classList.add('notification-target-highlight');
    node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
    window.setTimeout(() => node.classList.remove('notification-target-highlight'), 4200);
    return true;
  }

  function latestAttendanceContext(memberId) {
    const member = getMembers().find((item) => sameId(item.id, memberId));
    if (!member) return null;
    const eventMap = new Map(events.map((event) => [String(event.id), event]));
    const targetGroup = currentMemberAttendanceGroup(member);
    const records = attendance
      .filter((entry) => {
        const event = eventMap.get(String(entry.eventId));
        return sameId(entry.memberId, memberId) && event && attendanceRecordGroup(entry, event, member) === targetGroup;
      })
      .map((entry) => ({ entry, event: eventMap.get(String(entry.eventId)) }))
      .sort((a, b) => String(b.event?.date || '').localeCompare(String(a.event?.date || '')));
    const latest = records[0] || null;
    const group = normalizeAttendanceGroup(targetGroup);
    return {
      member,
      group,
      semester: normalizeSemester(latest?.event?.semester || activeAttendanceSemester()),
      month: normalizeAttendanceMonth(String(latest?.event?.date || activeAttendanceMonth()).slice(0, 7)),
      eventId: latest?.event?.id || ''
    };
  }

  function openAttendanceMember(memberId) {
    const context = latestAttendanceContext(memberId);
    if (!context) {
      toast('The attendance member record could not be found.', true);
      return false;
    }
    if (!canUseAttendanceGroup(context.group)) {
      toast(window.LSORoleAccess?.deniedMessage?.('attendanceGroup') || 'This attendance calendar is not assigned to your role.', true);
      return false;
    }

    window.LSOAttendanceSemester = context.semester;
    window.LSOAttendanceMonth = context.month;
    window.LSOAttendanceGroup = context.group;
    window.LSOAttendanceRosterMode = 'Current';
    selectedEventId = context.eventId || null;
    setView('attendanceView');
    renderAttendance();

    const selectMember = (attempt = 0) => {
      window.LSOAttendanceGovernance?.render?.();
      const select = el('attendanceIndividualSelect');
      const optionExists = select && [...select.options].some((option) => option.value === memberId);
      if (!optionExists && attempt < 4) {
        window.setTimeout(() => selectMember(attempt + 1), 80);
        return;
      }
      if (!optionExists) {
        toast(`${context.member.fullName || 'This member'} is not available in the selected attendance calendar.`, true);
        el('attendanceGroupToggle')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        return;
      }
      select.value = memberId;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      window.LSOAttendanceGovernance?.render?.();
      window.setTimeout(() => {
        const target = el('individualAttendanceSummary')?.closest('.panel') || el('attendanceIndividualSelect')?.closest('.panel') || el('attendanceIndividualSelect');
        highlightNotificationTarget(target);
        try { select.focus({ preventScroll: true }); } catch { select.focus(); }
      }, 40);
    };
    window.setTimeout(() => selectMember(), 60);
    return true;
  }

  async function openDutyRecord(entryId, punchType = '') {
    if (!entryId) return false;
    const dutyData = window.LSODutyHours?.getData?.() || { entries: [] };
    const entry = (dutyData.entries || []).find((item) => item.id === entryId);
    if (entry?.semester) window.LSODutyHours?.setSemester?.(entry.semester);
    setView('dutyHoursView');
    try { await window.LSODutyHours?.refreshFromServer?.(); } catch { /* cached data remains available */ }
    window.LSODutyHours?.refresh?.();

    window.setTimeout(() => {
      const escapedEntry = window.CSS?.escape ? CSS.escape(entryId) : String(entryId).replace(/["\\]/g, '\\$&');
      const exactReview = punchType ? document.querySelector(`[data-review-entry-card="${escapedEntry}-${punchType}"]`) : null;
      const anyReview = document.querySelector(`[data-review-entry-card^="${escapedEntry}-"]`);
      const session = document.querySelector(`[data-duty-session-id="${escapedEntry}"]`);
      const target = exactReview || anyReview || session || el('dutyApprovalPanel') || el('dutySelfServicePanel');
      highlightNotificationTarget(target);
      const action = target?.querySelector?.('button:not([disabled]), select:not([disabled]), input:not([disabled])');
      if (action?.focus) { try { action.focus({ preventScroll: true }); } catch { action.focus(); } }
      if (!exactReview && punchType && can('reviewDutyPunches')) {
        toast('This punch is no longer pending. Its current Duty Hours record is shown instead.');
      }
    }, 120);
    return true;
  }

  function alertAction(alert) {
    if (alert.routeType === 'attendance-member' && alert.memberId) return `<button class="small-button" data-alert-attendance-member="${safeText(alert.memberId)}">${safeText(alert.actionLabel)}</button>`;
    if (alert.routeType === 'attendance-month-workflow' && alert.targetId) return `<button class="small-button" data-alert-attendance-month="${safeText(alert.targetId)}">${safeText(alert.actionLabel)}</button>`;
    if (alert.routeType === 'duty-punch' && alert.targetId) return `<button class="small-button" data-alert-duty-entry="${safeText(alert.targetId)}" data-alert-duty-punch="${safeText(alert.punchType)}">${safeText(alert.actionLabel)}</button>`;
    if (alert.eventId) return `<button class="small-button" data-alert-event="${safeText(alert.eventId)}">${safeText(alert.actionLabel)}</button>`;
    if (alert.memberId) return `<button class="small-button" data-alert-member="${safeText(alert.memberId)}">${safeText(alert.actionLabel)}</button>`;
    if (alert.viewId) return `<button class="small-button" data-alert-view="${safeText(alert.viewId)}" data-alert-target="${safeText(alert.targetId)}">${safeText(alert.actionLabel)}</button>`;
    return '';
  }

  function renderDashboardAlerts() {
    const container = el('dashboardAlertPreview');
    if (!container) return;
    const alerts = buildAlerts();
    container.innerHTML = alerts.length ? alerts.slice(0, 4).map((alert) => `<div class="alert-preview-item severity-${safeText(alert.severity)}"><span>${safeText(alertIcon(alert.type))}</span><div><strong>${safeText(alert.title)}</strong><small>${safeText(alert.module)} • ${safeText(alert.detail)}</small></div></div>`).join('') : '<div class="all-clear-card"><strong>All clear</strong><span>No urgent automated actions were found.</span></div>';
  }

  function actionCenterFilteredItems(items) {
    const search = normalize(actionCenterState.search);
    return items.filter((item) => {
      if (actionCenterState.module && item.module !== actionCenterState.module) return false;
      if (actionCenterState.priority && item.severity !== actionCenterState.priority) return false;
      if (search && !normalize(`${item.title} ${item.detail} ${item.module}`).includes(search)) return false;
      return true;
    });
  }

  function renderActionWorkflow(items) {
    const target = el('actionWorkflowMap');
    if (!target) return;
    const stages = [
      ['review', '1', 'Review', 'Approvals and records'],
      ['complete', '2', 'Complete', 'Finish and finalize'],
      ['verify', '3', 'Verify', 'Health and error checks'],
      ['monitor', '4', 'Monitor', 'Upcoming follow-up']
    ];
    target.innerHTML = stages.map(([key, number, label, note], index) => `<div class="action-workflow-step ${items.some((item) => item.stage === key) ? 'has-items' : 'is-clear'}"><span>${number}</span><div><strong>${label}</strong><small>${note}</small></div><b>${items.filter((item) => item.stage === key).length}</b>${index < stages.length - 1 ? '<i aria-hidden="true">→</i>' : ''}</div>`).join('');
  }

  function populateActionCenterModules(items) {
    const select = el('actionCenterModuleFilter');
    if (!select) return;
    const value = actionCenterState.module;
    const modules = [...new Set(items.map((item) => item.module))].sort();
    select.innerHTML = '<option value="">All modules</option>' + modules.map((module) => `<option value="${safeText(module)}">${safeText(module)}</option>`).join('');
    select.value = modules.includes(value) ? value : '';
    actionCenterState.module = select.value;
  }

  function renderAlerts() {
    const summary = el('alertSummaryGrid');
    const sections = el('alertSections');
    if (!summary || !sections) { renderDashboardAlerts(); return; }
    const allItems = buildAlerts();
    populateActionCenterModules(allItems);
    renderActionWorkflow(allItems);
    const items = actionCenterFilteredItems(allItems);
    const counts = [
      ['Open Work', items.length, 'All visible items'],
      ['Urgent', items.filter((item) => item.severity === 'high').length, 'Needs immediate review'],
      ['Awaiting Review', items.filter((item) => item.stage === 'review').length, 'Approvals and records'],
      ['To Complete', items.filter((item) => item.stage === 'complete').length, 'Drafts and finalization']
    ];
    summary.innerHTML = counts.map(([label, value, note]) => `<div class="alert-summary-card"><span>${safeText(label)}</span><strong>${value}</strong><small>${safeText(note)}</small></div>`).join('');

    const stages = [
      ['review', 'Review & Approvals', 'Check requests and records before taking action.'],
      ['complete', 'Complete & Finalize', 'Finish drafts and lock verified work.'],
      ['verify', 'Verify & Maintain', 'Confirm system health and resolve technical records.'],
      ['monitor', 'Upcoming & Follow-up', 'Prepare for scheduled transitions and future work.']
    ];
    sections.innerHTML = stages.map(([key, label, description]) => {
      const stageItems = items.filter((item) => item.stage === key);
      return `<article class="panel alert-section-card action-stage-${key}"><div class="panel-header"><div><p class="eyebrow">Workflow Stage</p><h3>${safeText(label)}</h3><p class="panel-subtitle">${safeText(description)}</p></div><span class="period-count badge ${stageItems.some((item) => item.severity === 'high') ? 'badge-red' : stageItems.length ? 'badge-gold' : 'badge-green'}">${stageItems.length} item${stageItems.length === 1 ? '' : 's'}</span></div><div class="alert-list">${stageItems.length ? stageItems.map((alert) => `<div class="alert-row severity-${safeText(alert.severity)}"><span class="alert-row-icon">${safeText(alertIcon(alert.type))}</span><div><span class="action-module-label">${safeText(alert.module)}</span><strong>${safeText(alert.title)}</strong><small>${safeText(alert.detail)}</small></div>${alertAction(alert)}</div>`).join('') : '<div class="all-clear-row">No work items in this stage.</div>'}</div></article>`;
    }).join('');
    if (el('actionCenterUpdated')) el('actionCenterUpdated').textContent = `Updated ${new Intl.DateTimeFormat('en-PH', { hour: 'numeric', minute: '2-digit' }).format(new Date())}`;
    renderDashboardAlerts();
  }

  // Accounts, roles, and administrator approval
  function accountApprovalStatus(account) {
    if (account?.isDefault) return 'Approved';
    return ['Pending', 'Approved', 'Rejected'].includes(account?.approvalStatus) ? account.approvalStatus : 'Approved';
  }

  function availableAccountRoles() {
    const configured = Object.values(window.LSOSystemCore?.ROLES || {});
    return configured.length ? configured : ['Administrator', 'Staff Account', 'Membership', 'General Secretary', 'Trainee/Probationary'];
  }

  function normalizeAccountRole(role) {
    return availableAccountRoles().includes(role) ? role : 'Staff Account';
  }

  function returnAccountToPending(account) {
    if (!account || account.isDefault) return;
    account.approvalStatus = 'Pending';
    account.approvedAt = '';
    account.approvedBy = '';
    account.rejectedAt = '';
    account.rejectedBy = '';
  }

  /* A Trainee/Probationary account may still carry a member link whose record
     no longer exists in the shared member directory (a directory replaced by a
     restore, or written by an older client). public.lso_save_accounts()
     validates EVERY Trainee/Probationary row in the payload, so ONE stale link
     aborts the whole save — the Administrator then sees "The selected linked
     member record could not be found." while editing an unrelated account, and
     no role change is saved. Clear orphaned links before saving; because the
     link changed, the database returns that account to Pending, which is the
     correct review path. */
  function sanitizeStaleMemberLinks(accounts) {
    const directory = window.LSOApp?.getMembers?.() || window.LSOOperations?.getMembers?.() || [];
    if (!directory.length) return [];
    const known = new Set(directory.map((member) => String(member.id)));
    const cleared = [];
    accounts.forEach((account) => {
      if (!account || account.isDefault) return;
      const linked = String(account.memberId || '');
      if (account.role !== 'Trainee/Probationary' || !linked || known.has(linked)) return;
      account.memberId = '';
      if (accountApprovalStatus(account) === 'Approved') returnAccountToPending(account);
      cleared.push(account);
    });
    return cleared;
  }

  function noteClearedStaleLinks(cleared) {
    if (!cleared || !cleared.length) return;
    const names = cleared.map((account) => `@${account.username}`).join(', ');
    toast(`${names} ${cleared.length === 1 ? 'was' : 'were'} returned to Pending because the linked member record no longer exists in Members. Review and re-link before approving.`, true);
  }

  function setAccountRowBusy(accountId, busy) {
    const row = [...document.querySelectorAll('[data-account-row]')]
      .find((node) => node.dataset.accountRow === accountId);
    if (!row) return;
    row.classList.toggle('account-row-busy', Boolean(busy));
    row.querySelectorAll('button, select').forEach((control) => {
      if (!control.dataset.originalDisabled) control.dataset.originalDisabled = control.disabled ? 'true' : 'false';
      control.disabled = Boolean(busy) || control.dataset.originalDisabled === 'true';
    });
  }

  function accountRowSelection(accountId, fallbackAccount = null) {
    const roleSelect = [...document.querySelectorAll('.account-role-select')]
      .find((node) => node.dataset.accountId === accountId);
    const memberSelect = [...document.querySelectorAll('.account-member-select')]
      .find((node) => node.dataset.accountId === accountId);
    const role = normalizeAccountRole(roleSelect?.value || fallbackAccount?.role);
    return {
      role,
      memberId: role === 'Trainee/Probationary'
        ? String(memberSelect?.value || fallbackAccount?.memberId || '')
        : ''
    };
  }

  function renderAccounts() {
    const body = el('accountsTableBody');
    if (!body) return;
    if (!isAdmin()) {
      body.innerHTML = '<tr><td colspan="8"><div class="empty-state"><h4>Administrator access required</h4><p>This page is available only to the administrator account.</p></div></td></tr>';
      return;
    }
    const accounts = window.LSOAuth?.loadAccounts?.() || [];
    const active = currentAccount();
    const order = { Pending: 0, Approved: 1, Rejected: 2 };
    const sorted = [...accounts].sort((a, b) => {
      const statusDifference = (order[accountApprovalStatus(a)] ?? 9) - (order[accountApprovalStatus(b)] ?? 9);
      return statusDifference || String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
    body.innerHTML = sorted.map((account) => {
      const approval = accountApprovalStatus(account);
      const protectedAccount = Boolean(account.isDefault) || account.username === active?.username;
      const accessLabel = approval === 'Pending' ? 'Pending approval' : approval === 'Rejected' ? 'Rejected' : account.disabled ? 'Disabled' : 'Active';
      const accessBadge = approval === 'Pending' ? 'badge-gold' : (approval === 'Rejected' || account.disabled) ? 'badge-red' : 'badge-green';
      const requestedDate = account.requestedAt || account.createdAt;
      const approvalNote = account.isDefault
        ? '<small class="table-subtext">Default administrator</small>'
        : approval === 'Pending'
          ? '<small class="table-subtext warning-text">Administrator must choose the role before approval</small>'
          : approval === 'Rejected'
            ? '<small class="table-subtext">Access not approved</small>'
            : account.approvedBy
              ? `<small class="table-subtext">Approved by @${safeText(account.approvedBy)}</small>`
              : '';
      const approvalActions = approval === 'Pending'
        ? `<button class="small-button approve" data-account-action="approve" data-id="${safeText(account.id)}">Approve Selected Role</button><button class="small-button danger" data-account-action="reject" data-id="${safeText(account.id)}">Reject</button>`
        : approval === 'Rejected'
          ? `<button class="small-button approve" data-account-action="approve" data-id="${safeText(account.id)}">Approve Selected Role</button>`
          : `<button class="small-button" data-account-action="toggle" data-id="${safeText(account.id)}" ${protectedAccount ? 'disabled' : ''}>${account.disabled ? 'Enable' : 'Disable'}</button>`;
      const eligibleMembers = (window.LSOApp?.getMembers?.() || [])
        .filter((member) => ['Trainee Period', 'Probationary Period'].includes(member.periodGroup) || member.id === account.memberId)
        .sort((a, b) => String(a.fullName || '').localeCompare(String(b.fullName || '')));
      const memberOptions = ['<option value="">Select linked member…</option>', ...eligibleMembers.map((member) => `<option value="${safeText(member.id)}" ${member.id === account.memberId ? 'selected' : ''}>${safeText(member.fullName)} — ${safeText(member.periodGroup || member.membershipStage || 'No period')}</option>`)].join('');
      const roleInstruction = approval === 'Pending'
        ? '<small class="table-subtext account-approval-instruction">Choose or change this before clicking Approve.</small>'
        : '<small class="table-subtext">Changing an approved role requires approval again.</small>';
      const memberInstruction = account.role === 'Trainee/Probationary'
        ? account.memberId
          ? '<small class="table-subtext">This account will use only this member’s Duty Hours.</small>'
          : '<small class="table-subtext warning-text">Required before approval</small>'
        : '<small class="table-subtext">Required only for Trainee/Probationary.</small>';
      const roleOptions = availableAccountRoles().map((roleName) => `<option ${account.role === roleName ? 'selected' : ''}>${safeText(roleName)}</option>`).join('');
      return `<tr data-account-row="${safeText(account.id)}">
        <td><strong>${safeText(account.displayName || account.username)}</strong>${approvalNote}</td>
        <td><strong>@${safeText(account.username)}</strong><small class="table-subtext">${safeText(account.email || 'No optional email')}</small></td>
        <td><select class="account-role-select account-approval-select" data-account-id="${safeText(account.id)}" aria-label="${approval === 'Pending' ? 'Role to approve' : 'Account role'}" ${account.isDefault ? 'disabled' : ''}>${roleOptions}</select>${roleInstruction}</td>
        <td><select class="account-member-select" data-account-id="${safeText(account.id)}" ${account.isDefault || account.role !== 'Trainee/Probationary' ? 'disabled' : ''}>${memberOptions}</select>${memberInstruction}</td>
        <td>${safeText(dateLabel(String(requestedDate || '').slice(0, 10), true))}</td>
        <td><span class="badge ${accessBadge}">${safeText(accessLabel)}</span></td>
        <td>${account.approvedAt ? safeText(dateLabel(String(account.approvedAt).slice(0, 10), true)) : '—'}</td>
        <td><div class="table-actions">${approvalActions}<button class="small-button danger" data-account-action="delete" data-id="${safeText(account.id)}" ${protectedAccount ? 'disabled' : ''}>Delete</button></div></td>
      </tr>`;
    }).join('');
  }

  async function refreshAccountsWorkspace({ announce = false } = {}) {
    if (!isAdmin()) return;
    const button = el('refreshAccountsButton');
    const status = el('accountsRefreshStatus');
    if (button) { button.disabled = true; button.textContent = 'Refreshing…'; }
    if (status) status.textContent = 'Checking the shared account list…';
    try {
      await window.LSOAuth?.refreshAccounts?.({ forceNotify: true, throwOnError: true });
      renderAccounts();
      const count = (window.LSOAuth?.loadAccounts?.() || []).length;
      if (status) status.textContent = `${count} account${count === 1 ? '' : 's'} • Updated ${new Intl.DateTimeFormat('en-PH', { hour: 'numeric', minute: '2-digit' }).format(new Date())}`;
      if (announce) toast('Account list refreshed.');
    } catch (error) {
      if (status) status.textContent = 'Refresh failed — existing account data remains visible';
      if (announce) toast(error.message || 'Accounts could not be refreshed.', true);
    } finally {
      if (button) { button.disabled = false; button.textContent = 'Refresh Accounts'; }
    }
  }

  async function saveAccountRole(accountId, role) {
    if (!isAdmin()) return;
    const accounts = window.LSOAuth?.loadAccounts?.() || [];
    const clearedStale = sanitizeStaleMemberLinks(accounts);
    const account = accounts.find((item) => item.id === accountId);
    if (!account || account.isDefault) return;
    const previousRole = normalizeAccountRole(account.role);
    const nextRole = normalizeAccountRole(role);
    if (previousRole === nextRole) {
      renderAccounts();
      return;
    }
    const wasApproved = accountApprovalStatus(account) === 'Approved';
    account.role = nextRole;
    if (nextRole !== 'Trainee/Probationary') account.memberId = '';
    if (wasApproved) returnAccountToPending(account);
    setAccountRowBusy(accountId, true);
    const saved = await window.LSOAuth.saveAccounts(accounts);
    if (!saved) {
      renderAccounts();
      return;
    }
    logActivity('Changed account role', 'Accounts', `${account.username} → ${account.role}${wasApproved ? ' • returned to Pending' : ''}`);
    renderAccounts();
    noteClearedStaleLinks(clearedStale);
    if (wasApproved) {
      toast(`@${account.username} was returned to Pending. Review the new role and approve the account again.`);
    } else if (account.role === 'Trainee/Probationary') {
      toast('Trainee/Probationary selected. Link the correct current member, then approve the account.');
    } else {
      toast('Role selection saved. The Administrator may still change it before approval.');
    }
  }

  async function saveAccountMemberLink(accountId, memberId) {
    if (!isAdmin()) return;
    const accounts = window.LSOAuth?.loadAccounts?.() || [];
    const clearedStale = sanitizeStaleMemberLinks(accounts);
    const account = accounts.find((item) => item.id === accountId);
    if (!account || account.isDefault || account.role !== 'Trainee/Probationary') return;
    const previousMemberId = String(account.memberId || '');
    const member = (window.LSOApp?.getMembers?.() || []).find((item) => item.id === memberId);
    if (memberId && (!member || !['Trainee Period', 'Probationary Period'].includes(member.periodGroup))) {
      toast('Link only a member who is currently in the Trainee or Probationary Period.', true);
      renderAccounts();
      return;
    }
    const wasApproved = accountApprovalStatus(account) === 'Approved';
    account.memberId = memberId || '';
    if (wasApproved && previousMemberId !== account.memberId) returnAccountToPending(account);
    setAccountRowBusy(accountId, true);
    const saved = await window.LSOAuth.saveAccounts(accounts);
    if (!saved) {
      renderAccounts();
      return;
    }
    logActivity('Linked duty-hours account', 'Accounts', `${account.username} → ${member?.fullName || 'No member linked'}${wasApproved ? ' • returned to Pending' : ''}`);
    renderAccounts();
    noteClearedStaleLinks(clearedStale);
    if (wasApproved && previousMemberId !== account.memberId) {
      toast(`@${account.username} was returned to Pending because its linked member changed. Approve it again after review.`);
    } else {
      toast(member ? `@${account.username} is linked to ${member.fullName}.` : 'Member link removed. Select a member before approval.');
    }
  }

  async function accountAction(action, accountId) {
    if (!isAdmin()) return;
    const accounts = window.LSOAuth?.loadAccounts?.() || [];
    const clearedStale = sanitizeStaleMemberLinks(accounts);
    const index = accounts.findIndex((item) => item.id === accountId);
    const account = accounts[index];
    if (!account || account.isDefault || account.username === currentAccount()?.username) return;

    if (action === 'approve') {
      const selection = accountRowSelection(accountId, account);
      const eligibleMembers = window.LSOApp?.getMembers?.() || [];
      const linkedMember = eligibleMembers.find((item) => item.id === selection.memberId);
      const linkedPeriod = linkedMember
        ? window.LSODutyHours?.memberPeriodOnDate?.(linkedMember, new Date().toISOString().slice(0, 10)) || linkedMember.periodGroup
        : '';
      if (selection.role === 'Trainee/Probationary' && (!linkedMember || !['Trainee Period', 'Probationary Period'].includes(linkedPeriod))) {
        toast('Before approval, select the correct current Trainee or Probationary member for this account.', true);
        return;
      }
      if (selection.role === 'Trainee/Probationary') {
        const duplicateLink = accounts.find((item) => item.id !== account.id
          && item.role === 'Trainee/Probationary'
          && item.approvalStatus === 'Approved'
          && !item.disabled
          && item.memberId === selection.memberId);
        if (duplicateLink) {
          toast(`This member is already linked to the approved account @${duplicateLink.username}.`, true);
          return;
        }
      }
      account.role = selection.role;
      account.memberId = selection.role === 'Trainee/Probationary' ? selection.memberId : '';
      account.approvalStatus = 'Approved';
      account.approvedAt = new Date().toISOString();
      account.approvedBy = currentAccount()?.username || 'Administrator';
      account.rejectedAt = '';
      account.rejectedBy = '';
      account.disabled = false;
      setAccountRowBusy(accountId, true);
      const saved = await window.LSOAuth.saveAccounts(accounts);
      if (!saved) {
        renderAccounts();
        return;
      }
      logActivity('Approved account registration', 'Accounts', `${account.username} • ${account.role}${linkedMember ? ` • ${linkedMember.fullName}` : ''}`);
      renderAccounts();
      noteClearedStaleLinks(clearedStale);
      toast(account.role === 'Trainee/Probationary'
        ? `@${account.username} is approved. Only Duty Hours will be visible, and submissions will require Administrator or Membership approval.`
        : `@${account.username} is approved as ${account.role}. Access is limited to that role's assigned modules.`);
      return;
    }

    if (action === 'reject') {
      account.approvalStatus = 'Rejected';
      account.rejectedAt = new Date().toISOString();
      account.rejectedBy = currentAccount()?.username || 'Administrator';
      account.approvedAt = '';
      account.approvedBy = '';
      removeAccountSessionIfNeeded(account.username);
      setAccountRowBusy(accountId, true);
      const saved = await window.LSOAuth.saveAccounts(accounts);
      if (!saved) {
        renderAccounts();
        return;
      }
      logActivity('Rejected account registration', 'Accounts', account.username);
      renderAccounts();
      noteClearedStaleLinks(clearedStale);
      toast(`@${account.username} was rejected.`);
      return;
    }

    if (action === 'toggle' && accountApprovalStatus(account) === 'Approved') {
      account.disabled = !account.disabled;
      setAccountRowBusy(accountId, true);
      const saved = await window.LSOAuth.saveAccounts(accounts);
      if (!saved) {
        renderAccounts();
        return;
      }
      logActivity(account.disabled ? 'Disabled account' : 'Enabled account', 'Accounts', account.username);
      renderAccounts();
      noteClearedStaleLinks(clearedStale);
      toast(`Account ${account.disabled ? 'disabled' : 'enabled'}.`);
      return;
    }

    if (action === 'delete' && window.confirm(`Permanently delete the shared account @${account.username}? Member records will not be deleted.`)) {
      const deleted = await window.LSOAuth.deleteAccount(account.id);
      if (!deleted) return;
      logActivity('Deleted account', 'Accounts', account.username);
      renderAccounts();
      toast('Account deleted.');
    }
  }

  function removeAccountSessionIfNeeded(username) {
    // Session storage is isolated per browser tab. Rejected or reassigned users
    // are also invalidated by the database and must authenticate again.
    if (currentAccount()?.username === username) window.LSOAuth?.signOut?.();
  }

  // ---------------------------------------------------------------------------
  // V97 — an Administrator's unsaved settings must survive background sync.
  //
  // BUG THIS FIXES: the Data & Recovery view re-renders itself whenever the
  // shared database reports a change (see scheduleCloudRefresh -> refreshView).
  // renderSettings() then rewrote every input from stored values, so a value the
  // Administrator had just typed — for example "Default Trainee Duty Hours: 100"
  // — was silently replaced by the OLD stored value BEFORE "Save Settings" read
  // it. The button still said "saved", but the old number was what got written,
  // so "Apply Default Requirements" then applied the wrong figure.
  //
  // Fields the Administrator has touched are now remembered and are never
  // overwritten by a background re-render. The memory is cleared only when the
  // settings are actually saved.
  // ---------------------------------------------------------------------------
  const SETTINGS_INPUT_IDS = [
    'settingTraineeDays', 'settingProbationaryDays', 'settingRegular1Days',
    'settingAlertDays', 'settingAttendanceThreshold',
    'settingDefaultTraineeDutyHours', 'settingDefaultProbationaryDutyHours',
    'settingDutyCompletionAlert'
  ];
  const editedSettingFields = new Set();

  function markSettingEdited(id) {
    if (SETTINGS_INPUT_IDS.includes(id)) editedSettingFields.add(id);
  }

  function clearEditedSettingFields() {
    editedSettingFields.clear();
  }

  function settingFieldIsProtected(id) {
    return editedSettingFields.has(id);
  }

  // V97: system-enterprise-v2.js renders the same three Duty Hours boxes with
  // its own copy of this logic. Both now consult this single guard so they can
  // never overwrite a value the Administrator is in the middle of typing.
  window.LSOSettingsEditGuard = {
    isEdited: (id) => editedSettingFields.has(id),
    markEdited: (id) => markSettingEdited(id),
    clear: () => clearEditedSettingFields()
  };

  function renderSettings() {
    const settings = loadSettings();
    // V97: never overwrite a field the Administrator is still editing.
    const put = (id, value) => {
      if (settingFieldIsProtected(id)) return;
      const node = el(id);
      if (node) node.value = value;
    };
    put('settingTraineeDays', settings.traineeDays || '');
    put('settingProbationaryDays', settings.probationaryDays || '');
    put('settingRegular1Days', '');
    put('settingAlertDays', settings.alertDays || 30);
    put('settingAttendanceThreshold', settings.attendanceThreshold || 75);
    // V97: show exactly what is saved, and leave the box EMPTY when nothing has
    // been configured. The old `|| 30` made an unconfigured system claim 30 hours
    // and then apply 30 hours, which is what made the settings look wrong.
    const dutyHours = (minutes) => {
      if (minutes === undefined || minutes === null || minutes === '') return '';
      const n = Number(minutes);
      if (!Number.isFinite(n) || n <= 0) return '';
      return Math.round((n / 60) * 100) / 100;
    };
    put('settingDefaultTraineeDutyHours', dutyHours(settings.defaultTraineeDutyMinutes));
    put('settingDefaultProbationaryDutyHours', dutyHours(settings.defaultProbationaryDutyMinutes));
    const traineeBox = el('settingDefaultTraineeDutyHours');
    if (traineeBox) traineeBox.placeholder = 'Not configured';
    const probationaryBox = el('settingDefaultProbationaryDutyHours');
    if (probationaryBox) probationaryBox.placeholder = 'Not configured';
    put('settingDutyCompletionAlert', Math.min(100, Math.max(1, Number(settings.dutyCompletionAlertPercent) || 80)));
    updateTimelineHelp();
  }

  function handleSaveSettings() {
    if (!isAdmin()) { toast('Administrator access is required to change system settings.', true); return; }
    const numberOrBlank = (id) => {
      const value = el(id).value;
      return value === '' ? '' : Math.max(1, Number(value) || 1);
    };
    const existing = loadSettings();
    const hoursToMinutes = (id, fallbackMinutes) => {
      const node = el(id);
      if (!node) return Number(existing[fallbackMinutes]) || 0;
      const hours = Math.max(0, Number(node.value) || 0);
      return Math.round(hours * 60);
    };
    const settings = {
      ...existing,
      traineeDays: numberOrBlank('settingTraineeDays'),
      probationaryDays: numberOrBlank('settingProbationaryDays'),
      regular1Days: '',
      alertDays: Math.min(365, Math.max(1, Number(el('settingAlertDays').value) || 30)),
      attendanceThreshold: Math.min(100, Math.max(1, Number(el('settingAttendanceThreshold').value) || 75)),
      defaultTraineeDutyMinutes: hoursToMinutes('settingDefaultTraineeDutyHours', 'defaultTraineeDutyMinutes'),
      defaultProbationaryDutyMinutes: hoursToMinutes('settingDefaultProbationaryDutyHours', 'defaultProbationaryDutyMinutes'),
      dutyCompletionAlertPercent: Math.min(100, Math.max(1, Number(el('settingDutyCompletionAlert')?.value) || Number(existing.dutyCompletionAlertPercent) || 80)),
      // V97: remember the previous default so "Apply Default Requirements" can
      // tell a member who still carries the OLD default apart from a requirement
      // an Administrator typed by hand. Only the former is updated.
      __lsoPreviousTraineeDutyMinutes: Number.isFinite(Number(existing.defaultTraineeDutyMinutes))
        ? Number(existing.defaultTraineeDutyMinutes)
        : null,
      __lsoPreviousProbationaryDutyMinutes: Number.isFinite(Number(existing.defaultProbationaryDutyMinutes))
        ? Number(existing.defaultProbationaryDutyMinutes)
        : null
    };
    saveSettings(settings);
    // V97: the Administrator's edits are now safely stored, so the fields may
    // follow the database again.
    clearEditedSettingFields();
    logActivity('Updated system settings', 'Settings', `Alerts: ${settings.alertDays} days • Attendance threshold: ${settings.attendanceThreshold}% • Duty defaults: ${Math.round(settings.defaultTraineeDutyMinutes / 60)}h Trainee / ${Math.round(settings.defaultProbationaryDutyMinutes / 60)}h Probationary`);
    updateTimelineHelp();
    renderAlerts();
    window.dispatchEvent(new CustomEvent('lso:settings-changed', { detail: settings }));
    // V97: confirm the ACTUAL saved numbers, so a wrong value can never be
    // accepted silently again.
    toast(`Settings saved. Default Duty Hours: ${Math.round(settings.defaultTraineeDutyMinutes / 60)}h Trainee / ${Math.round(settings.defaultProbationaryDutyMinutes / 60)}h Probationary.`);
  }

  function timelineConfigured(settings = loadSettings()) {
    return [settings.traineeDays, settings.probationaryDays].every((value) => Number(value) > 0);
  }

  function updateTimelineHelp() {
    const node = el('timelineDefaultsHelp');
    if (!node) return;
    const settings = loadSettings();
    node.textContent = timelineConfigured(settings)
      ? `Configured: ${settings.traineeDays} trainee days and ${settings.probationaryDays} probationary days.`
      : 'Configure the Trainee and Probationary durations in Data & Recovery before using automatic date calculation.';
  }

  function applyTimelineDefaults(showMessage = true) {
    const settings = loadSettings();
    if (!timelineConfigured(settings)) {
      if (showMessage) toast('Configure the Trainee and Probationary durations in Data & Recovery first.', true);
      return false;
    }
    const start = el('traineeStartDate')?.value;
    if (!start) {
      if (showMessage) toast('Enter the Trainee Start Date first.', true);
      return false;
    }
    const skipped = Boolean(el('probationarySkipped')?.checked);
    const probationary = addDays(start, Number(settings.traineeDays));
    const regular1 = skipped ? probationary : addDays(probationary, Number(settings.probationaryDays));
    el('probationaryStartDate').disabled = skipped;
    el('probationaryStartDate').value = skipped ? '' : probationary;
    el('regularMemberDate').value = regular1;
    if (el('regularPeriod2StartDate')) el('regularPeriod2StartDate').value = '';
    ['probationaryStartDate', 'regularMemberDate'].forEach((id) => el(id).dispatchEvent(new Event('change', { bubbles: true })));
    if (showMessage) toast(skipped ? 'Direct Trainee-to-Membership dates calculated. Probationary duty remains archived.' : 'Recruitment timeline dates calculated.');
    return true;
  }

  // Complete backup and audit log
  function completeBackup() {
    const backup = {
      schemaVersion: 4,
      application: 'Lasallian Symphony Orchestra Management System',
      exportedAt: new Date().toISOString(),
      members: getMembers(),
      events,
      attendance,
      dutyHours: loadDutyHours(),
      monthlyReports: loadMonthlyReports(),
      instruments,
      settings: loadSettings(),
      activityLog: loadArray(ACTIVITY_KEY)
    };
    downloadBlob(`LSO_Complete_Backup_${today()}.json`, new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
    logActivity('Downloaded complete backup', 'Data & Recovery', `${backup.members.length} members • ${events.length} events`);
    try { localStorage.setItem('lso_last_portable_backup_v73', backup.exportedAt); } catch { /* no-op */ }
    window.dispatchEvent(new CustomEvent('lso:portable-backup-created', { detail: { exportedAt: backup.exportedAt } }));
    window.LSOEnterprise?.renderRecoveryWorkspaceStatus?.();
    toast('Complete system backup downloaded.');
  }

  function restoreCompleteBackup(file) {
    if (!isAdmin()) {
      toast('Administrator access is required to restore a complete backup.', true);
      el('restoreCompleteSystem').value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const backup = JSON.parse(String(reader.result || ''));
        if (!backup || !Array.isArray(backup.members) || !Array.isArray(backup.events) || !Array.isArray(backup.attendance) || !Array.isArray(backup.instruments)) {
          throw new Error('The selected file is not a valid complete LSO backup.');
        }
        if (!window.confirm(`Restore ${backup.members.length} members and ${backup.events.length} events? Current system data will be replaced.`)) return;
        window.LSOStorage.setItem(MEMBERS_KEY, JSON.stringify(backup.members));
        events = backup.events;
        attendance = backup.attendance;
        instruments = backup.instruments;
        saveArray(EVENTS_KEY, events);
        saveArray(ATTENDANCE_KEY, attendance);
        window.LSOStorage.setItem(DUTY_HOURS_KEY, JSON.stringify(backup.dutyHours && typeof backup.dutyHours === 'object' ? backup.dutyHours : { version: 1, commitments: {}, entries: [] }));
        window.dispatchEvent(new CustomEvent('lso:duty-hours-changed'));
        window.LSOStorage.setItem(MONTHLY_REPORTS_KEY, JSON.stringify(backup.monthlyReports && typeof backup.monthlyReports === 'object' ? backup.monthlyReports : { version: 1, reports: {}, civilStatusByMember: {}, traineeFiles: {} }));
        window.dispatchEvent(new CustomEvent('lso:monthly-report-changed'));
        saveArray(INSTRUMENTS_KEY, instruments);
        saveSettings(backup.settings || DEFAULT_SETTINGS);
        saveArray(ACTIVITY_KEY, Array.isArray(backup.activityLog) ? backup.activityLog : []);
        selectedEventId = sortedEvents()[0]?.id || null;
        window.LSOApp?.refresh?.();
        logActivity('Restored complete backup', 'Data', `${backup.members.length} members • ${backup.events.length} events`);
        refreshAll();
        toast('Complete system backup restored.');
      } catch (error) {
        toast(error.message || 'Unable to restore the complete backup.', true);
      } finally {
        el('restoreCompleteSystem').value = '';
      }
    };
    reader.onerror = () => toast('Unable to read the backup file.', true);
    reader.readAsText(file);
  }

  function renderActivityLog() {
    const container = el('activityList');
    if (!container) return;
    const log = loadArray(ACTIVITY_KEY).slice(0, 30);
    container.innerHTML = log.length ? log.map((item) => `<div class="activity-item"><span class="activity-dot"></span><div><strong>${safeText(item.action)}</strong><p>${safeText(item.details || item.category)}</p><small>${safeText(item.account)} • ${safeText(new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(item.timestamp)))}</small></div></div>`).join('') : '<div class="all-clear-row">No recorded activity yet.</div>';
  }

  function clearActivityLog() {
    if (!isAdmin()) return;
    if (!window.confirm('Clear the shared activity log for all devices? This does not delete member or attendance records.')) return;
    saveArray(ACTIVITY_KEY, []);
    renderActivityLog();
    toast('Activity log cleared.');
  }

  function refreshView(viewId) {
    if (viewId === 'attendanceView') renderAttendance();
    if (viewId === 'dutyHoursView') window.LSODutyHours?.refresh?.();
    if (viewId === 'monthlyReportView') window.LSOMonthlyReport?.refresh?.();
    if (viewId === 'instrumentsView') renderInstruments();
    if (viewId === 'accountsView') renderAccounts();
    if (viewId === 'dataView') {
      renderSettings();
      renderActivityLog();
    }
  }

  function activeViewId() {
    return document.querySelector('.view.active:not(.hidden)')?.id || '';
  }

  function refreshAll(options = {}) {
    events = loadArray(EVENTS_KEY);
    attendance = loadArray(ATTENDANCE_KEY);
    instruments = loadArray(INSTRUMENTS_KEY);
    const active = activeViewId();
    const force = Boolean(options.force);
    if (force || active === 'attendanceView') renderAttendance();
    if (force || active === 'instrumentsView') { renderInstruments(); renderInstrumentMemberOptions(); }
    if (force || active === 'dataView') { renderSettings(); renderActivityLog(); }
    if (!active) {
      // Keep startup light. Hidden data-heavy modules render when opened.
      renderSettings();
    }
  }

  let cloudRefreshTimer = 0;
  const cloudRefreshKeys = new Set();

  function scheduleCloudRefresh(detail = {}) {
    const keys = Array.isArray(detail.keys) ? detail.keys : [detail.key].filter(Boolean);
    keys.forEach((key) => cloudRefreshKeys.add(key));
    clearTimeout(cloudRefreshTimer);
    cloudRefreshTimer = window.setTimeout(() => {
      const changed = new Set(cloudRefreshKeys);
      cloudRefreshKeys.clear();
      if (!changed.size || changed.has(EVENTS_KEY)) events = loadArray(EVENTS_KEY);
      if (!changed.size || changed.has(ATTENDANCE_KEY)) attendance = loadArray(ATTENDANCE_KEY);
      if (!changed.size || changed.has(INSTRUMENTS_KEY)) instruments = loadArray(INSTRUMENTS_KEY);
      const active = activeViewId();
      if (!active) return;
      // V83: the attendance roster is the only view that holds unsaved officer
      // input, so it is refreshed through the protected, throttled path. Every
      // other view can re-render immediately.
      if (active === 'attendanceView') { refreshAttendanceFromBackground({ keys: changed }); return; }
      refreshView(active);
    }, 140);
  }

  function wireEvents() {
    qsa('.nav-item').forEach((button) => button.addEventListener('click', () => setTimeout(() => refreshView(button.dataset.view), 0)));
    qsa('[data-management-jump]').forEach((button) => button.addEventListener('click', () => setView(button.dataset.managementJump)));

    el('addEventButton').addEventListener('click', () => openEventModal());
    el('closeEventModal').addEventListener('click', () => hideModal('eventModal'));
    el('cancelEventForm').addEventListener('click', () => hideModal('eventModal'));
    el('eventModal').addEventListener('click', (event) => { if (event.target === el('eventModal')) hideModal('eventModal'); });
    el('eventForm').addEventListener('submit', handleEventSubmit);
    el('eventSearch').addEventListener('input', renderEventList);
    el('eventList').addEventListener('click', (event) => {
      const button = event.target.closest('[data-event-id]');
      if (!button) return;
      const selected = events.find((item) => sameId(item.id, button.dataset.eventId));
      selectedEventId = selected?.id ?? button.dataset.eventId;
      renderAttendance();
    });
    el('editEventButton').addEventListener('click', () => openEventModal(events.find((event) => sameId(event.id, selectedEventId))));
    el('deleteEventButton').addEventListener('click', deleteSelectedEvent);
    el('attendanceMemberSearch').addEventListener('input', renderAttendanceRoster);
    el('markAllPresent').addEventListener('click', () => {
      qsa('.attendance-status', el('attendanceRosterBody')).forEach((select) => { if (!select.disabled) select.value = 'Present'; });
      // V83: "Mark All Present" is an unsaved edit until Save Attendance is used.
      captureRosterDraft();
      updateRosterDraftIndicator();
    });
    el('saveAttendanceButton').addEventListener('click', saveAttendanceRoster);

    // V83 — keep the unsaved-edit snapshot current while the officer works, and
    // release deferred refreshes as soon as the roster loses focus.
    el('attendanceRosterBody').addEventListener('input', (event) => {
      if (event.target.classList?.contains('attendance-remarks')) { captureRosterDraft(); updateRosterDraftIndicator(); }
    });
    el('attendanceRosterBody').addEventListener('change', (event) => {
      if (event.target.classList?.contains('attendance-status')) { captureRosterDraft(); updateRosterDraftIndicator(); }
    });
    el('attendanceRosterBody').addEventListener('focusin', (event) => {
      const row = event.target.closest?.('[data-attendance-member]');
      if (row) rosterFocus = { memberId: String(row.dataset.attendanceMember), field: event.target.classList.contains('attendance-remarks') ? 'remarks' : 'status', start: null, end: null };
    });
    el('attendanceRosterBody').addEventListener('focusout', () => {
      window.setTimeout(() => {
        if (!rosterRefreshPending || rosterIsBeingEdited()) return;
        refreshAttendanceFromBackground({ force: true });
      }, 150);
    });

    el('addInstrumentButton').addEventListener('click', () => openInstrumentModal());
    el('closeInstrumentModal').addEventListener('click', () => hideModal('instrumentModal'));
    el('cancelInstrumentForm').addEventListener('click', () => hideModal('instrumentModal'));
    el('instrumentModal').addEventListener('click', (event) => { if (event.target === el('instrumentModal')) hideModal('instrumentModal'); });
    el('instrumentForm').addEventListener('submit', handleInstrumentSubmit);
    ['instrumentSearch', 'instrumentStatusFilter', 'instrumentConditionFilter', 'instrumentCategoryFilter'].forEach((id) => el(id).addEventListener(id === 'instrumentSearch' ? 'input' : 'change', renderInstruments));
    el('instrumentTableBody').addEventListener('click', (event) => {
      const button = event.target.closest('[data-instrument-action]');
      if (!button) return;
      const item = instruments.find((instrument) => instrument.id === button.dataset.id);
      if (button.dataset.instrumentAction === 'edit' && item) openInstrumentModal(item);
      if (button.dataset.instrumentAction === 'delete') deleteInstrument(button.dataset.id);
    });
    el('exportInstrumentCsv').addEventListener('click', exportInstrumentCsv);


    el('alertSections')?.addEventListener('click', (event) => {
      const attendanceMemberButton = event.target.closest('[data-alert-attendance-member]');
      const attendanceMonthButton = event.target.closest('[data-alert-attendance-month]');
      const dutyPunchButton = event.target.closest('[data-alert-duty-entry]');
      const memberButton = event.target.closest('[data-alert-member]');
      const eventButton = event.target.closest('[data-alert-event]');
      const viewButton = event.target.closest('[data-alert-view]');
      if (attendanceMemberButton) {
        openAttendanceMember(attendanceMemberButton.dataset.alertAttendanceMember);
        return;
      }
      if (attendanceMonthButton) {
        const [semester, group, month] = String(attendanceMonthButton.dataset.alertAttendanceMonth || '').split('::');
        if (semester) window.LSOOperations?.setAttendanceSemester?.(semester);
        if (group) window.LSOOperations?.setAttendanceGroup?.(group);
        if (month) window.LSOOperations?.setAttendanceMonth?.(month);
        window.LSOOperations?.setAttendanceRosterMode?.('Current');
        window.LSOAttendanceWorkspace?.setTab?.('current', { silent: true });
        setView('attendanceView');
        window.setTimeout(() => highlightNotificationTarget(el('attendanceMonthReviewCard') || el('attendancePeriodFinalizationCenter')), 90);
        return;
      }
      if (dutyPunchButton) {
        openDutyRecord(dutyPunchButton.dataset.alertDutyEntry, dutyPunchButton.dataset.alertDutyPunch || '');
        return;
      }
      if (memberButton) {
        window.LSOApp?.openRecord?.(memberButton.dataset.alertMember);
        return;
      }
      if (eventButton) {
        selectedEventId = eventButton.dataset.alertEvent;
        setView('attendanceView');
        renderAttendance();
        window.setTimeout(() => highlightNotificationTarget(el('attendanceWorkspace')), 60);
        return;
      }
      if (viewButton) {
        const viewId = viewButton.dataset.alertView;
        const targetId = viewButton.dataset.alertTarget || '';
        setView(viewId);
        if (viewId === 'accountsView') setTimeout(() => {
          refreshAccountsWorkspace();
          document.querySelector(`[data-account-row="${window.CSS?.escape ? CSS.escape(targetId) : targetId}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }, 60);
        if (viewId === 'dutyHoursView') setTimeout(() => el('dutyApprovalPanel')?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 80);
        if (viewId === 'monthlyReportView' && /^\d{4}-\d{2}$/.test(targetId)) setTimeout(() => {
          if (el('monthlyReportMonth')) { el('monthlyReportMonth').value = targetId; el('monthlyReportMonth').dispatchEvent(new Event('change', { bubbles: true })); }
        }, 60);
        if (viewId === 'systemHealthView') setTimeout(() => document.querySelector('[data-health-panel="diagnostics"]')?.click(), 50);
      }
    });

    el('accountsTableBody').addEventListener('change', (event) => {
      const roleSelect = event.target.closest('.account-role-select');
      const memberSelect = event.target.closest('.account-member-select');
      if (roleSelect) saveAccountRole(roleSelect.dataset.accountId, roleSelect.value);
      if (memberSelect) saveAccountMemberLink(memberSelect.dataset.accountId, memberSelect.value);
    });
    el('accountsTableBody').addEventListener('click', (event) => {
      const button = event.target.closest('[data-account-action]');
      if (button) accountAction(button.dataset.accountAction, button.dataset.id);
    });
    el('refreshAccountsButton')?.addEventListener('click', () => refreshAccountsWorkspace({ announce: true }));
    qsa('[data-view="accountsView"]').forEach((button) => button.addEventListener('click', () => setTimeout(() => refreshAccountsWorkspace(), 40)));

    el('applyTimelineDefaults').addEventListener('click', () => applyTimelineDefaults(true));
    el('traineeStartDate').addEventListener('change', () => {
      const hasOtherDates = el('probationaryStartDate').value || el('regularMemberDate').value;
      if (!hasOtherDates && timelineConfigured()) applyTimelineDefaults(false);
    });
    el('saveSystemSettings').addEventListener('click', handleSaveSettings);
    // V97: remember which settings the Administrator has touched, so a background
    // sync can never overwrite them before "Save Settings" is pressed.
    // Delegated on the document, because the three Duty Hours boxes
    // (Default Trainee / Default Probationary / Completion Alert) are injected
    // into this panel LATER by system-enterprise-v2.js and do not exist yet.
    if (!document.__lsoSettingEditWired) {
      document.__lsoSettingEditWired = true;
      const noteSettingEdit = (event) => {
        const target = event.target;
        if (!target || !target.id) return;
        if (SETTINGS_INPUT_IDS.includes(target.id)) markSettingEdited(target.id);
      };
      document.addEventListener('input', noteSettingEdit, true);
      document.addEventListener('change', noteSettingEdit, true);
    }
    el('backupCompleteSystem').addEventListener('click', completeBackup);
    el('restoreCompleteSystem').addEventListener('change', (event) => { if (event.target.files[0]) restoreCompleteBackup(event.target.files[0]); });
    el('clearActivityLog').addEventListener('click', clearActivityLog);

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (!el('eventModal').classList.contains('hidden')) hideModal('eventModal');
      if (!el('instrumentModal').classList.contains('hidden')) hideModal('instrumentModal');
    });

    window.addEventListener('lso:members-changed', () => {
      const active = activeViewId();
      // V83: never rebuild the roster directly — the protected path keeps the
      // officer's unsaved marks and defers while a field is being edited.
      if (active === 'attendanceView') refreshAttendanceFromBackground({ keys: [MEMBERS_KEY] });
      if (active === 'instrumentsView') { renderInstrumentMemberOptions(); renderInstruments(); }
    });
    window.addEventListener('lso:accounts-changed', () => { renderAccounts(); renderAlerts(); });
    ['lso:duty-hours-changed', 'lso:monthly-report-changed', 'lso:system-health-changed', 'lso:system-errors-changed'].forEach((eventName) => {
      window.addEventListener(eventName, () => { renderDashboardAlerts(); window.LSODashboardNotifications?.renderNotifications?.(); });
    });
    window.addEventListener('lso:cloud-state-changed', (event) => {
      scheduleCloudRefresh(event.detail || {});
    });
    // V83: a deferred attendance refresh must still run once the tab is visible
    // again, otherwise the roster would keep showing records from before the tab
    // was hidden.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || !rosterRefreshPending) return;
      window.setTimeout(() => {
        if (rosterRefreshPending && !rosterIsBeingEdited()) refreshAttendanceFromBackground({ force: true });
      }, 250);
    });
    window.addEventListener('lso:attendance-semester-changed', () => {
      selectedEventId = null;
      if (el('eventSearch')) el('eventSearch').value = '';
      renderAttendance();
    });

    window.addEventListener('lso:attendance-month-changed', (event) => {
      window.LSOAttendanceMonth = normalizeAttendanceMonth(event.detail?.month || window.LSOAttendanceMonth);
      selectedEventId = null;
      if (el('eventSearch')) el('eventSearch').value = '';
      if (el('attendanceMemberSearch')) el('attendanceMemberSearch').value = '';
      renderAttendance();
    });

    window.addEventListener('lso:attendance-group-changed', () => {
      selectedEventId = null;
      if (el('eventSearch')) el('eventSearch').value = '';
      if (el('attendanceMemberSearch')) el('attendanceMemberSearch').value = '';
      renderAttendance();
    });

    window.addEventListener('lso:attendance-roster-mode-changed', () => {
      renderAttendance();
    });

    window.addEventListener('lso:auth-changed', () => {
      setTimeout(() => {
        document.querySelectorAll('.admin-only').forEach((node) => node.classList.toggle('hidden', !isAdmin()));
        if (!canUseAttendanceGroup(window.LSOAttendanceGroup)) {
          window.LSOAttendanceGroup = window.LSORoleAccess?.defaultAttendanceGroup?.() || 'Trainee Members';
          window.dispatchEvent(new CustomEvent('lso:attendance-group-changed', { detail: { group: window.LSOAttendanceGroup, source: 'role-access' } }));
        }
        renderAccounts();
        window.LSOPermissions?.apply?.();
      }, 0);
    });
  }

  window.LSOOperations = {
    logActivity,
    refreshAll,
    getEvents: () => events.map((event) => ({ ...event })),
    getAttendance: () => attendance.map((entry) => ({ ...entry })),
    getSelectedEventId: () => selectedEventId,
    setSelectedEventId: (eventId) => {
      const event = events.find((item) => sameId(item.id, eventId));
      if (!event) return false;
      selectedEventId = event.id;
      renderAttendance();
      return true;
    },
    getAttendanceRosterMembers: (eventId = selectedEventId) => {
      const event = events.find((item) => sameId(item.id, eventId));
      return membersForEventAttendanceGroup(event).map((member) => ({ ...member }));
    },
    replaceAttendance: (nextAttendance, options = {}) => {
      if (!canSaveDraftAttendance() || !Array.isArray(nextAttendance)) return false;
      const serializedCurrent = JSON.stringify(attendance);
      const serializedNext = JSON.stringify(nextAttendance);
      if (serializedCurrent === serializedNext) return true;
      const previous = attendance;
      attendance = nextAttendance.map((entry) => ({ ...entry }));
      if (saveArray(ATTENDANCE_KEY, attendance, options.source || 'attendance-user-save') === false) {
        attendance = previous;
        return false;
      }
      // V83: this entry point is also used by background reconciliation, so use
      // the throttled, input-preserving refresh instead of a direct rebuild.
      if (activeViewId() === 'attendanceView') refreshAttendanceFromBackground({ keys: [ATTENDANCE_KEY] });
      renderAlerts();
      return true;
    },
    updateEventRecord: (nextEvent) => {
      if (!canManageEvents() || !nextEvent?.id) return false;
      const index = events.findIndex((event) => sameId(event.id, nextEvent.id));
      if (index < 0) return false;
      events[index] = { ...nextEvent };
      saveArray(EVENTS_KEY, events);
      renderAttendance();
      renderAlerts();
      return true;
    },
    getAttendanceSemester: activeAttendanceSemester,
    getAttendanceMonth: activeAttendanceMonth,
    getEventAttendanceGroup: eventAttendanceGroup,
    eventBelongsToAttendanceGroup,
    setAttendanceMonth: (month) => {
      const nextMonth = normalizeAttendanceMonth(month);
      if (nextMonth === activeAttendanceMonth()) return false;
      window.LSOAttendanceMonth = nextMonth;
      window.dispatchEvent(new CustomEvent('lso:attendance-month-changed', { detail: { month: nextMonth, label: attendanceMonthLabel(nextMonth) } }));
      return true;
    },
    setAttendanceSemester: (semester) => {
      window.LSOAttendanceSemester = normalizeSemester(semester);
      window.dispatchEvent(new CustomEvent('lso:attendance-semester-changed', { detail: { semester: window.LSOAttendanceSemester } }));
    },
    getAttendanceGroup: activeAttendanceGroup,
    setAttendanceGroup: (group) => {
      window.LSOAttendanceGroup = normalizeAttendanceGroup(group);
      window.dispatchEvent(new CustomEvent('lso:attendance-group-changed', { detail: { group: window.LSOAttendanceGroup } }));
    },
    getAttendanceRosterMode: activeAttendanceRosterMode,
    setAttendanceRosterMode: (mode) => {
      window.LSOAttendanceRosterMode = normalizeAttendanceRosterMode(mode);
      window.dispatchEvent(new CustomEvent('lso:attendance-roster-mode-changed', { detail: { mode: window.LSOAttendanceRosterMode } }));
    },
    getInstruments: () => instruments.map((item) => ({ ...item })),
    openAttendanceMember,
    openDutyRecord,
    buildAlerts
  };

  wireEvents();
  refreshAll({ force: false });
})();
