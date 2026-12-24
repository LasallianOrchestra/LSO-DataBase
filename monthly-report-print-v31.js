(() => {
  'use strict';

  const STORAGE_KEY = 'lso_monthly_reports_v1';
  const ACTIVITY_KEY = 'lso_activity_log_v2';
  const TRAINER_COUNT = 1;
  const CIVIL_OPTIONS = ['', 'Single', 'Married', 'Widowed', 'Separated', 'Other'];
  // V110 — Table 3 (Summary of Members on Leave): Purpose of Filing LOA is now a
  // dropdown. Choosing OTHER reveals a free-text box. Any wording already saved
  // on an existing row is kept and shown in that box, so nothing is lost.
  const LOA_PURPOSE_OPTIONS = ['', 'ACADEMIC', 'OTHER'];
  // V110 — LOA Until is now a dropdown of the two semesters. A previously
  // typed value is kept as its own extra option so no saved data is replaced.
  const LOA_UNTIL_OPTIONS = ['', '1st Semester', '2nd Semester'];
  const el = (id) => document.getElementById(id);
  const qsa = (selector, root = document) => [...root.querySelectorAll(selector)];

  let state = loadState();
  let activeReportKey = currentMonthKey();
  let activeTab = 'setup';
  // V110 — Report Archive calendar view state (presentation only, never saved
  // into the report data).
  let archiveCalendarMonth = '';      // 'YYYY-MM' shown in the calendar
  let archiveSelectedDate = '';       // 'YYYY-MM-DD' the user clicked
  // V111 — TRUE when the Administrator picked the month themselves (arrows,
  // month/year pickers, "This month"). The calendar must then show exactly
  // that month even if it holds no archived report. Without this flag every
  // empty month bounced straight back, which froze the calendar in place.
  let archiveMonthUserChosen = false;
  let archiveSelectedId = '';         // archive entry currently opened
  // V110 — SAVE DRAFT must never wipe what the user typed. These track which of
  // the setup fields the user actually edited themselves, so an input that was
  // simply never filled in on screen can never blank out a value that is
  // already stored.
  const monthlyEditedFields = new Set();      // the user has typed in this box at some point
  const monthlyDirtyFields = new Set();       // typed in, not yet safely stored
  const monthlyClearedByUser = new Set();     // the user deliberately emptied this box

  let previewUrl = '';
  let saveTimer = null;
  let lastLocalSaveAt = 0;
  let pendingRemoteRefresh = false;
  let deferredRefreshTimer = null;
  let pdfContext = null;

  function uid(prefix = 'row') {
    return window.crypto?.randomUUID ? window.crypto.randomUUID() : `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function safeText(value) {
    return String(value ?? '').replace(/[&<>'"]/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[character]));
  }

  function normalize(value) {
    return String(value ?? '').trim().toLowerCase();
  }

  function currentMonthKey() {
    const now = new Date();
    const offset = now.getTimezoneOffset();
    return new Date(now.getTime() - offset * 60_000).toISOString().slice(0, 7);
  }

  function today() {
    if (window.LSOApp?.getToday) return window.LSOApp.getToday();
    const now = new Date();
    const offset = now.getTimezoneOffset();
    return new Date(now.getTime() - offset * 60_000).toISOString().slice(0, 10);
  }

  function dateLabel(value, options = {}) {
    if (!value) return '—';
    const date = new Date(String(value).length === 10 ? `${value}T00:00:00` : value);
    if (Number.isNaN(date.getTime())) return String(value);
    return new Intl.DateTimeFormat('en-PH', options.short
      ? { month: 'short', day: 'numeric', year: 'numeric' }
      : { month: 'long', day: 'numeric', year: 'numeric' }).format(date);
  }

  function monthLabel(value) {
    if (!/^\d{4}-\d{2}$/.test(String(value || ''))) return 'Selected Month';
    const [year, month] = value.split('-').map(Number);
    return new Intl.DateTimeFormat('en-PH', { month: 'long', year: 'numeric' }).format(new Date(year, month - 1, 1));
  }

  function normalizeState(raw) {
    const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
      version: 1,
      reports: value.reports && typeof value.reports === 'object' && !Array.isArray(value.reports) ? value.reports : {},
      civilStatusByMember: value.civilStatusByMember && typeof value.civilStatusByMember === 'object' && !Array.isArray(value.civilStatusByMember) ? value.civilStatusByMember : {},
      traineeFiles: value.traineeFiles && typeof value.traineeFiles === 'object' && !Array.isArray(value.traineeFiles) ? value.traineeFiles : {},
      archives: Array.isArray(value.archives) ? value.archives : []
    };
  }

  function loadState() {
    try {
      return normalizeState(JSON.parse(window.LSOStorage?.getItem(STORAGE_KEY) || '{}'));
    } catch {
      return normalizeState({});
    }
  }

  // ---------------------------------------------------------------------------
  // V97 — Monthly Reports belong to ONE semester.
  //
  // Reports were stored under the month alone (state.reports['2026-12']), with
  // the semester kept only as a field inside the report. So entering the 2nd
  // Semester still showed the 1st Semester's report for the same month — data
  // appearing in a semester where it was never entered.
  //
  // The fix scopes the report LOOKUP to the active global semester:
  //   * a report saved in another semester is NOT shown here;
  //   * it is NOT deleted, moved or rewritten — it stays exactly where it is
  //     and comes back unchanged when you return to that semester;
  //   * new reports are filed under their own semester-scoped key, so two
  //     semesters can hold the same month without ever overlapping.
  // ---------------------------------------------------------------------------
  function globalSemesterScope() {
    try {
      const active = window.LSOSemester && window.LSOSemester.getActive ? window.LSOSemester.getActive() : null;
      if (!active) return null;
      const label = active.label || (Number(active.semester) === 2 ? 'Second Semester' : 'First Semester');
      return { semester: label, academicYear: active.academic_year || active.academicYear || '' };
    } catch (e) {
      return null;
    }
  }

  function semesterScopeSuffix() {
    const scope = globalSemesterScope();
    if (!scope || !scope.academicYear) return '';
    return `|${scope.academicYear}|${scope.semester}`;
  }

  function scopedReportKey(monthKey) {
    return `${monthKey}${semesterScopeSuffix()}`;
  }

  // True when a stored report really belongs to the semester being viewed.
  function reportBelongsToActiveSemester(report) {
    const scope = globalSemesterScope();
    if (!scope || !scope.academicYear) return true; // no global semester known — do not hide anything
    if (!report || typeof report !== 'object') return false;
    const sameSemester = String(report.semester || '') === String(scope.semester);
    const storedYear = String(report.academicYear || '');
    const sameYear = !storedYear || storedYear === String(scope.academicYear);
    return sameSemester && sameYear;
  }

  function blankReport(key) {
    const now = new Date();
    const currentYear = now.getFullYear();
    // V97: a new report takes its semester and academic year from Semester
    // Management, not from today's date, so it is filed in the semester the
    // Administrator is actually working in.
    const scope = globalSemesterScope();
    const fallbackSemester = now.getMonth() >= 6 ? 'First Semester' : 'Second Semester';
    const fallbackYear = now.getMonth() >= 6 ? `${currentYear}-${currentYear + 1}` : `${currentYear - 1}-${currentYear}`;
    return {
      key,
      month: String(key).split('|')[0],
      asOfDate: today(),
      semester: scope ? scope.semester : fallbackSemester,
      academicYear: scope && scope.academicYear ? scope.academicYear : fallbackYear,
      preparedBy: '',
      preparedTitle: 'EVP for Membership',
      notedBy: '',
      notedTitle: 'President',
      workflowStatus: 'Draft',
      revision: 0,
      finalizedAt: '',
      finalizedBy: '',
      reopenedAt: '',
      reopenedBy: '',
      workflowHistory: [],
      loaRows: [],
      ojtRows: [],
      quittedRows: [],
      traineeRows: [],
      traineeExcludedMemberIds: [],
      traineeRowsInitialized: true,
      remainingMode: 'automatic',
      manualRemainingRows: [],
      updatedAt: new Date().toISOString()
    };
  }

  function currentReport() {
    if (pdfContext?.report) return pdfContext.report;

    // V97: resolve the report for THIS semester only. See the note above
    // globalSemesterScope(). A report filed under a different semester is never
    // shown here, and is never modified or removed.
    const scopedKey = scopedReportKey(activeReportKey);
    let report = state.reports[scopedKey];

    if (!report) {
      const legacy = state.reports[activeReportKey];
      // Accept the older month-only record ONLY when it really belongs to the
      // semester now open. Otherwise leave it untouched and start a clean report.
      if (legacy && reportBelongsToActiveSemester(legacy)) {
        report = legacy;
      } else {
        report = blankReport(activeReportKey);
      }
      state.reports[scopedKey] = report;
    }

    if (!report) { report = blankReport(activeReportKey); state.reports[scopedKey] = report; }
    report.workflowStatus = report.workflowStatus === 'Finalized' ? 'Finalized' : 'Draft';
    report.revision = Math.max(0, Number(report.revision) || 0);
    report.workflowHistory = Array.isArray(report.workflowHistory) ? report.workflowHistory : [];
    report.loaRows = Array.isArray(report.loaRows) ? report.loaRows : [];
    report.ojtRows = Array.isArray(report.ojtRows) ? report.ojtRows : [];
    report.quittedRows = Array.isArray(report.quittedRows) ? report.quittedRows : [];
    report.manualRemainingRows = Array.isArray(report.manualRemainingRows) ? report.manualRemainingRows : [];
    report.traineeExcludedMemberIds = Array.isArray(report.traineeExcludedMemberIds) ? report.traineeExcludedMemberIds : [];
    if (!Array.isArray(report.traineeRows)) {
      const legacy = activeReportKey === currentMonthKey() ? state.traineeFiles?.[semesterKey(report)] : null;
      report.traineeRows = Array.isArray(legacy?.rows)
        ? legacy.rows.map((row) => ({
          id: row.id || uid('trainee-row'),
          memberId: row.memberId || '',
          name: row.name || '',
          course: row.course || '',
          year: row.year || '',
          date: row.date || ''
        }))
        : [];
      report.traineeRowsInitialized = true;
      if (report.traineeRows.length) report.legacyTraineeRowsImportedAt = new Date().toISOString();
    }
    return report;
  }

  function canModify() {
    if (window.LSOPermissions?.canModify) return window.LSOPermissions.canModify();
    return window.LSORoleAccess?.can?.('editMonthlyReport') ?? (window.LSOAuth?.getActiveAccount?.() || window.LSOCurrentAccount)?.role === 'Administrator';
  }

  function status(message, stateName = '') {
    const target = el('monthlyReportStatus');
    if (!target) return;
    target.textContent = message;
    target.dataset.state = stateName;
  }

  function toast(message, error = false) {
    if (window.LSOApp?.showToast) window.LSOApp.showToast(message, error);
    else if (error) window.alert(message);
  }

  function saveState({ quiet = false, allowFinalized = false } = {}) {
    if (!canModify()) {
      if (!quiet) toast('Only an Administrator or Membership account can modify the Overall Monthly Report.', true);
      return false;
    }
    if (currentReport().workflowStatus === 'Finalized' && !allowFinalized) {
      if (!quiet) toast('This Monthly Report is finalized and locked. An Administrator must reopen it before changes can be saved.', true);
      return false;
    }
    currentReport().updatedAt = new Date().toISOString();
    lastLocalSaveAt = Date.now();
    const saved = window.LSOStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    if (saved === false) {
      if (!quiet) status('The draft could not be saved. Check your access and connection.', 'error');
      return false;
    }
    window.dispatchEvent(new CustomEvent('lso:monthly-report-changed', { detail: { key: activeReportKey, source: 'local-editor' } }));
    // V110 — everything on screen is now safely stored, so the boxes are no
    // longer "in the middle of being typed".
    monthlyDirtyFields.clear();
    if (!quiet) status('Draft saved. You can continue typing.', 'saved');
    return true;
  }

  function queueSave() {
    if (!canModify()) return;
    clearTimeout(saveTimer);
    status('Autosaving draft…', 'working');
    saveTimer = setTimeout(() => saveState({ quiet: false }), 500);
  }

  function monthlyEditorFocused() {
    const active = document.activeElement;
    return Boolean(active && active.closest?.('#monthlyReportView') && active.matches?.('input, textarea, select'));
  }

  function applyDeferredSharedRefresh() {
    clearTimeout(deferredRefreshTimer);
    deferredRefreshTimer = setTimeout(() => {
      if (monthlyEditorFocused()) return;
      if (!pendingRemoteRefresh) return;
      pendingRemoteRefresh = false;
      state = loadState();
      renderAll();
      status('Shared draft refreshed.', 'saved');
    }, 120);
  }

  function logActivity(action, details = '') {
    try {
      const current = JSON.parse(window.LSOStorage.getItem(ACTIVITY_KEY) || '[]');
      const list = Array.isArray(current) ? current : [];
      const account = window.LSOAuth?.getActiveAccount?.() || window.LSOCurrentAccount || {};
      list.unshift({
        id: uid('activity'),
        timestamp: new Date().toISOString(),
        action,
        category: 'Monthly Report',
        details,
        account: account.displayName || account.username || 'Administrator',
        username: account.username || '',
        role: account.role || ''
      });
      window.LSOStorage.setItem(ACTIVITY_KEY, JSON.stringify(list.slice(0, 800)));
    } catch {
      // Report generation remains available if the audit log cannot be updated.
    }
  }

  function members() {
    if (Array.isArray(pdfContext?.roster)) return pdfContext.roster;
    if (window.LSOApp?.getMembers) return window.LSOApp.getMembers();
    try {
      const parsed = JSON.parse(window.LSOStorage.getItem('lso_member_database_v1') || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function activeForReport(member) {
    return normalize(member.memberStatus) !== 'nonactive';
  }

  function memberGroup(member) {
    const period = normalize(member.periodGroup);
    const stage = normalize(member.membershipStage);
    if (period.includes('probationary') || stage === 'probationary') return 'Probationary';
    if (period.includes('trainee') || stage === 'trainee') return 'Trainee';
    if (period.includes('membership') || stage.includes('regular')) return 'Official';
    if (member.regularMemberDate) return 'Official';
    if (member.probationaryStartDate) return 'Probationary';
    return 'Trainee';
  }

  function isOfficer(member) {
    const value = normalize(`${member.organizationPosition || ''} ${member.organizationRole || ''}`);
    return value.includes('executive board') || value.includes('officer') || value.includes('president') || value.includes('secretary') || value.includes('treasurer');
  }

  function rankFor(member) {
    const group = memberGroup(member);
    if (group === 'Trainee') return 'TRAINEE';
    if (group === 'Probationary') return 'PROBATIONARY MEMBER';
    return isOfficer(member) ? 'OFFICER' : 'MEMBER';
  }

  function reportRoster() {
    const priority = { Official: 0, Trainee: 1, Probationary: 2 };
    return members()
      .filter(activeForReport)
      .filter((member) => ['Official', 'Trainee', 'Probationary'].includes(memberGroup(member)))
      .sort((a, b) => {
        const group = priority[memberGroup(a)] - priority[memberGroup(b)];
        if (group) return group;
        if (memberGroup(a) === 'Official') {
          const rank = Number(isOfficer(b)) - Number(isOfficer(a));
          if (rank) return rank;
        }
        return String(a.fullName || '').localeCompare(String(b.fullName || ''));
      });
  }

  function comparativeCounts() {
    const roster = reportRoster();
    const official = roster.filter((member) => memberGroup(member) === 'Official');
    const currentTrainees = roster.filter((member) => memberGroup(member) === 'Trainee').length;
    const currentProbationary = roster.filter((member) => memberGroup(member) === 'Probationary').length;
    const result = {
      officer: official.filter(isOfficer).length,
      member: official.filter((member) => !isOfficer(member)).length,
      trainer: TRAINER_COUNT,
      trainee: currentTrainees + currentProbationary,
      currentTrainees,
      currentProbationary
    };
    result.total = result.officer + result.member + result.trainer + result.trainee;
    return result;
  }

  function semesterKey(report = currentReport()) {
    return `${report.semester || 'Semester'}|${report.academicYear || 'Academic Year'}`;
  }

  function traineeRows(report = currentReport()) {
    report.traineeRows = Array.isArray(report.traineeRows) ? report.traineeRows : [];
    return report.traineeRows;
  }

  function editableTraineeRowFromMember(member) {
    return {
      id: uid('trainee-row'),
      memberId: member.id || '',
      name: member.fullName || '',
      course: member.course || member.college || '',
      year: member.yearLevel || '',
      date: ''
    };
  }

  function currentTraineeProbationaryRoster() {
    return reportRoster().filter((member) => ['Trainee', 'Probationary'].includes(memberGroup(member)));
  }

  function syncCurrentTrainees() {
    if (!canModify()) return toast('Administrator or Membership access is required to update Table 5.', true);
    const rows = traineeRows();
    const existingKeys = new Set(rows.map((row) => row.memberId || normalize(row.name)).filter(Boolean));
    const excludedIds = new Set(currentReport().traineeExcludedMemberIds || []);
    let added = 0;
    currentTraineeProbationaryRoster().forEach((member) => {
      const key = member.id || normalize(member.fullName);
      if (!key || existingKeys.has(key) || (member.id && excludedIds.has(member.id))) return;
      rows.push(editableTraineeRowFromMember(member));
      existingKeys.add(key);
      added += 1;
    });
    saveState({ quiet: true });
    renderAll();
    logActivity('Synced editable Table 5 roster', `${monthLabel(activeReportKey)} • ${added} new record${added === 1 ? '' : 's'}`);
    toast(added
      ? `${added} current Trainee/Probationary record${added === 1 ? '' : 's'} added. Enter each Original Entry Date manually.`
      : 'Table 5 already contains the current Trainee/Probationary roster.');
  }

  function genderKey(member) {
    const sex = normalize(member.sex || member.gender);
    if (sex.startsWith('m')) return 'Male';
    if (sex.startsWith('f')) return 'Female';
    return 'Unspecified';
  }

  function yearKey(member) {
    const value = normalize(member.yearLevel).replace(/[^0-9]/g, '');
    if (value.startsWith('1')) return 'First Year';
    if (value.startsWith('2')) return 'Second Year';
    if (value.startsWith('3')) return 'Third Year';
    if (value.startsWith('4')) return 'Fourth Year';
    if (value.startsWith('5')) return 'Fifth Year';
    return 'Unspecified';
  }

  function civilStatus(member) {
    const civilMap = pdfContext?.civilStatusByMember || state.civilStatusByMember;
    return civilMap?.[member.id] || member.civilStatus || '';
  }

  function memberById(id) {
    return members().find((member) => String(member.id) === String(id)) || null;
  }

  function selectedMemberOptions(selected = '') {
    return ['<option value="">Select member</option>', ...reportRoster().map((member) => `<option value="${safeText(member.id)}" ${String(member.id) === String(selected) ? 'selected' : ''}>${safeText(member.fullName)} — ${safeText(memberGroup(member))}</option>`)].join('');
  }

  function reportField(id, key) {
    const input = el(id);
    if (!input) return;
    input.value = currentReport()[key] || '';
  }

  function renderReportFields() {
    reportField('monthlyReportMonth', 'month');
    // V110 — never stomp on a box the user is still typing in. A refresh from
    // the cloud, a member change or a re-open of the view used to throw away
    // whatever had just been typed before the half-second autosave landed.
    Object.keys(REPORT_FIELD_MAP).forEach((id) => {
      if (monthlyDirtyFields.has(id) && monthlyEditorFocused()) return;
      reportField(id, REPORT_FIELD_MAP[id]);
      monthlyDirtyFields.delete(id);
      monthlyEditedFields.delete(id);
      monthlyClearedByUser.delete(id);
    });
  }

  function percent(count, total) {
    return total ? `${((Number(count) / total) * 100).toFixed(2)}%` : '0.00%';
  }

  function renderSummary() {
    const counts = comparativeCounts();
    const target = el('monthlyReportSummaryGrid');
    if (target) {
      const cards = [
        ['Officers', counts.officer, 'Official Executive Board'],
        ['Members', counts.member, 'Official non-officers'],
        ['Trainer', counts.trainer, 'Fixed count: 1'],
        ['Trainee Classification', counts.trainee, `${counts.currentTrainees} Trainee + ${counts.currentProbationary} Probationary`],
        ['Total Complement', counts.total, 'Includes one Trainer', true]
      ];
      target.innerHTML = cards.map(([label, value, note, highlight]) => `<article class="monthly-summary-card${highlight ? ' highlight' : ''}"><span>${safeText(label)}</span><strong>${safeText(value)}</strong><small>${safeText(note)}</small></article>`).join('');
    }

    const body = el('monthlyComparativeBody');
    if (body) {
      const rows = [
        ['OFFICER', counts.officer],
        ['MEMBER/S', counts.member],
        ['TRAINER', counts.trainer],
        ['TRAINEE', counts.trainee]
      ];
      body.innerHTML = `${rows.map(([label, value]) => `<tr class="${label === 'TRAINER' ? 'monthly-fixed-trainer-row' : ''}"><td><strong>${label}</strong>${label === 'TRAINER' ? '<small class="monthly-fixed-note">Fixed at 1</small>' : ''}</td><td>${value}</td><td>${percent(value, counts.total)}</td></tr>`).join('')}<tr><td><strong>TOTAL</strong></td><td><strong>${counts.total}</strong></td><td><strong>100.00%</strong></td></tr>`;
    }

    const roster = reportRoster();
    const gender = { Male: 0, Female: 0, Unspecified: 0 };
    const years = { 'First Year': 0, 'Second Year': 0, 'Third Year': 0, 'Fourth Year': 0, 'Fifth Year': 0, Unspecified: 0 };
    roster.forEach((member) => { gender[genderKey(member)] += 1; years[yearKey(member)] += 1; });
    const genderBody = el('monthlyGenderSummaryBody');
    if (genderBody) genderBody.innerHTML = Object.entries(gender).map(([label, value]) => `<tr><td>${safeText(label.toUpperCase())}</td><td>${value}</td></tr>`).join('') + `<tr><td><strong>TOTAL</strong></td><td><strong>${roster.length}</strong></td></tr>`;
    const yearBody = el('monthlyYearSummaryBody');
    if (yearBody) yearBody.innerHTML = Object.entries(years).map(([label, value]) => `<tr><td>${safeText(label.toUpperCase())}</td><td>${value}</td></tr>`).join('') + `<tr><td><strong>TOTAL</strong></td><td><strong>${roster.length}</strong></td></tr>`;
  }

  function rankClass(rank) {
    if (rank === 'OFFICER') return 'monthly-rank-officer';
    if (rank === 'TRAINEE') return 'monthly-rank-trainee';
    if (rank === 'PROBATIONARY MEMBER') return 'monthly-rank-probationary';
    return 'monthly-rank-member';
  }

  function renderManpowerRoster() {
    const body = el('monthlyManpowerBody');
    const count = el('monthlyManpowerCount');
    if (!body) return;
    const query = normalize(el('monthlyManpowerSearch')?.value);
    const all = reportRoster();
    if (count) count.textContent = all.length;
    const filtered = all.filter((member) => !query || normalize([member.fullName, member.membershipId, member.studentNumber, member.course, member.yearLevel, memberGroup(member)].join(' ')).includes(query));
    let lastGroup = '';
    let visibleNumber = 0;
    const rows = [];
    all.forEach((member, index) => { member.__monthlyNumber = index + 1; });
    filtered.forEach((member) => {
      const group = memberGroup(member);
      if (group !== lastGroup) {
        rows.push(`<tr class="monthly-record-group-row"><td colspan="7">${safeText(group === 'Official' ? 'Official Members' : `${group} Members`)}</td></tr>`);
        lastGroup = group;
      }
      visibleNumber += 1;
      const rank = rankFor(member);
      const civil = civilStatus(member);
      rows.push(`<tr>
        <td>${member.__monthlyNumber}</td>
        <td><strong>${safeText(member.fullName || 'Unnamed')}</strong><small>${safeText(member.membershipId || member.studentNumber || '')}</small></td>
        <td><span class="monthly-rank-badge ${rankClass(rank)}">${safeText(rank)}</span></td>
        <td>${safeText(member.yearLevel || '—')}</td>
        <td>${safeText(member.course || member.college || '—')}</td>
        <td><select data-monthly-edit data-monthly-civil-member="${safeText(member.id)}" aria-label="Civil status for ${safeText(member.fullName)}">${CIVIL_OPTIONS.map((option) => `<option value="${safeText(option)}" ${option === civil ? 'selected' : ''}>${safeText(option || 'Select')}</option>`).join('')}</select></td>
        <td>${safeText((member.sex || member.gender || '—').toString().slice(0, 1).toUpperCase())}</td>
      </tr>`);
    });
    body.innerHTML = rows.length ? rows.join('') : '<tr><td colspan="7" class="monthly-empty-row">No matching member records.</td></tr>';
  }

  function loaRows() {
    return currentReport().loaRows;
  }

  function ojtRows() {
    return currentReport().ojtRows;
  }

  function syncLoaRows() {
    if (!canModify()) return toast('Administrator or Membership access is required to sync Leave records.', true);
    const existing = new Set(loaRows().map((row) => row.memberId).filter(Boolean));
    let added = 0;
    members().filter((member) => normalize(member.memberStatus) === 'loa').forEach((member) => {
      if (existing.has(member.id)) return;
      loaRows().push({ id: uid('loa'), memberId: member.id, name: member.fullName || '', course: member.course || '', year: member.yearLevel || '', purpose: '', until: '' });
      existing.add(member.id);
      added += 1;
    });
    saveState({ quiet: true });
    renderLoa();
    toast(added ? `${added} Leave record${added === 1 ? '' : 's'} added from member profiles.` : 'Leave table is already synchronized with member records.');
  }

  // V110 — helpers that keep previously saved wording intact.
  function loaPurposeParts(row) {
    const saved = String(row?.purpose || '').trim();
    if (!saved) return { choice: '', other: '' };
    if (saved.toUpperCase() === 'ACADEMIC') return { choice: 'ACADEMIC', other: '' };
    if (saved.toUpperCase() === 'OTHER') return { choice: 'OTHER', other: '' };
    // anything else that was typed before is preserved and shown under OTHER
    return { choice: 'OTHER', other: saved };
  }

  function loaUntilChoice(row) {
    const saved = String(row?.until || '').trim();
    if (!saved) return { choice: '', legacy: '' };
    const match = LOA_UNTIL_OPTIONS.find((option) => option && option.toLowerCase() === saved.toLowerCase());
    if (match) return { choice: match, legacy: '' };
    return { choice: saved, legacy: saved };   // keep the old wording as its own option
  }

  function renderLoa() {
    const body = el('monthlyLoaBody');
    const count = el('monthlyLoaCount');
    if (!body) return;
    if (count) count.textContent = loaRows().length;
    body.innerHTML = loaRows().length ? loaRows().map((row) => {
      const member = memberById(row.memberId);
      const purpose = loaPurposeParts(row);
      const until = loaUntilChoice(row);
      const purposeOptions = LOA_PURPOSE_OPTIONS.map((option) =>
        `<option value="${safeText(option)}" ${option === purpose.choice ? 'selected' : ''}>${safeText(option || 'Select purpose')}</option>`).join('');
      const untilOptions = LOA_UNTIL_OPTIONS.map((option) =>
        `<option value="${safeText(option)}" ${option === until.choice ? 'selected' : ''}>${safeText(option || 'Select semester')}</option>`).join('')
        + (until.legacy ? `<option value="${safeText(until.legacy)}" selected>${safeText(until.legacy)} (saved)</option>` : '');
      return `<tr data-monthly-loa-row="${safeText(row.id)}">
        <td><select data-monthly-edit data-monthly-loa-field="memberId">${selectedMemberOptions(row.memberId)}</select></td>
        <td>${safeText(member?.course || row.course || '—')}</td>
        <td>${safeText(member?.yearLevel || row.year || '—')}</td>
        <td class="monthly-loa-purpose-cell">
          <select data-monthly-edit data-monthly-loa-field="purposeChoice" aria-label="Purpose of filing LOA">${purposeOptions}</select>
          <input class="monthly-loa-purpose-other ${purpose.choice === 'OTHER' ? '' : 'hidden'}" data-monthly-edit data-monthly-loa-field="purposeOther" value="${safeText(purpose.other)}" placeholder="Please specify the purpose" aria-label="Specify the purpose of filing LOA"/>
        </td>
        <td><select data-monthly-edit data-monthly-loa-field="until" aria-label="LOA until">${untilOptions}</select></td>
        <td><button class="monthly-row-delete" data-monthly-write data-monthly-delete-loa="${safeText(row.id)}" type="button" aria-label="Delete Leave row">×</button></td>
      </tr>`;
    }).join('') : '<tr><td colspan="6" class="monthly-empty-row">No Members on Leave recorded for this report.</td></tr>';
  }

  function renderOjt() {
    const body = el('monthlyOjtBody');
    const count = el('monthlyOjtCount');
    if (!body) return;
    if (count) count.textContent = ojtRows().length;
    body.innerHTML = ojtRows().length ? ojtRows().map((row) => {
      const member = memberById(row.memberId);
      return `<tr data-monthly-ojt-row="${safeText(row.id)}">
        <td><select data-monthly-edit data-monthly-ojt-field="memberId">${selectedMemberOptions(row.memberId)}</select></td>
        <td>${safeText(member?.course || row.course || '—')}</td>
        <td>${safeText(member?.yearLevel || row.year || '—')}</td>
        <td><input data-monthly-edit data-monthly-ojt-field="until" value="${safeText(row.until || '')}" placeholder="OJT until"/></td>
        <td><button class="monthly-row-delete" data-monthly-write data-monthly-delete-ojt="${safeText(row.id)}" type="button" aria-label="Delete OJT row">×</button></td>
      </tr>`;
    }).join('') : '<tr><td colspan="5" class="monthly-empty-row">No OJT records entered.</td></tr>';
  }

  // V111 — Table 5 "Original Entry Date" Add to All.
  // The date typed in the box is copied into every BLANK Original Entry Date in
  // this report. A date already entered on a row is never replaced, and every row
  // can still be corrected by hand afterwards and saved with its own date.
  function fillBlankEntryDates() {
    if (!canModify()) return toast('Administrator or Membership access is required to update the Original Entry Date.', true);
    const box = el('monthlyEntryDateFillValue');
    const value = String(box?.value || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      toast('Choose an Original Entry Date first, then select Add to All.', true);
      box?.focus();
      return;
    }
    const rows = traineeRows();
    if (!rows.length) {
      toast('There are no Table 5 records yet. Use Sync Current Roster or + Add Record first.', true);
      return;
    }
    let updated = 0;
    let kept = 0;
    rows.forEach((row) => {
      if (String(row.date || '').trim()) { kept += 1; return; }   // never overwrite a date already entered
      row.date = value;
      updated += 1;
    });
    saveState({ quiet: true });
    renderTraineeFile();
    if (!updated) {
      toast(`Nothing was blank — ${kept} record${kept === 1 ? ' already has' : 's already have'} an Original Entry Date. Existing dates were not changed.`);
      return;
    }
    toast(`${updated} blank Original Entry Date${updated === 1 ? '' : 's'} set to ${dateLabel(value, { short: true })}. You can still correct any row by hand.`);
  }

  function renderTraineeFile() {
    const rows = traineeRows();
    const body = el('monthlyTraineeFileBody');
    const count = el('monthlyTraineeFileCount');
    const statusNode = el('monthlyTraineeFileStatus');
    if (count) count.textContent = rows.length;
    if (statusNode) {
      const missingDates = rows.filter((row) => !row.date).length;
      statusNode.innerHTML = rows.length
        ? `<strong>Editable monthly filing: ${safeText(monthLabel(activeReportKey))}</strong><small>${safeText(rows.length)} record${rows.length === 1 ? '' : 's'} in this report. ${missingDates ? `${safeText(missingDates)} Original Entry Date${missingDates === 1 ? '' : 's'} still need to be entered.` : 'All Original Entry Dates are complete.'}</small>`
        : `<strong>No Table 5 records for ${safeText(monthLabel(activeReportKey))}</strong><small>Use “Sync Current Roster” or “+ Add Record.” Names are not permanent and may be edited or removed.</small>`;
    }
    const datalist = el('monthlyCurrentTraineeNames');
    if (datalist) datalist.innerHTML = currentTraineeProbationaryRoster()
      .map((member) => `<option value="${safeText(member.fullName || '')}">${safeText(memberGroup(member))}</option>`)
      .join('');
    if (!body) return;
    body.innerHTML = rows.length ? rows.map((row) => `<tr data-monthly-trainee-row="${safeText(row.id)}">
      <td><input data-monthly-edit data-monthly-trainee-field="name" list="monthlyCurrentTraineeNames" value="${safeText(row.name || '')}" placeholder="Trainee or Probationary name"/></td>
      <td><input data-monthly-edit data-monthly-trainee-field="course" value="${safeText(row.course || '')}" placeholder="Course"/></td>
      <td><input data-monthly-edit data-monthly-trainee-field="year" value="${safeText(row.year || '')}" placeholder="Year"/></td>
      <td><input class="monthly-original-entry-date" data-monthly-edit data-monthly-trainee-field="date" type="date" value="${safeText(row.date || '')}" aria-label="Original Entry Date for ${safeText(row.name || 'record')}"/></td>
      <td><button class="monthly-row-delete" data-monthly-write data-monthly-delete-trainee="${safeText(row.id)}" type="button" aria-label="Remove ${safeText(row.name || 'Table 5 record')}">×</button></td>
    </tr>`).join('') : '<tr><td colspan="5" class="monthly-empty-row">No editable Trainee/Probationary records entered for this monthly report.</td></tr>';
  }

  function quittedRows() {
    return currentReport().quittedRows;
  }

  function renderQuitted() {
    const body = el('monthlyQuittedBody');
    const count = el('monthlyQuittedCount');
    if (!body) return;
    if (count) count.textContent = quittedRows().length;
    const snapshotNames = traineeRows().map((row) => row.name).filter(Boolean);
    body.innerHTML = quittedRows().length ? quittedRows().map((row) => `<tr data-monthly-quitted-row="${safeText(row.id)}">
      <td><input data-monthly-edit data-monthly-quitted-field="name" list="monthlyTraineeNames" value="${safeText(row.name || '')}" placeholder="Trainee name"/></td>
      <td><textarea data-monthly-edit data-monthly-quitted-field="reason" placeholder="Reason/s">${safeText(row.reason || '')}</textarea></td>
      <td><textarea data-monthly-edit data-monthly-quitted-field="remarks" placeholder="Remarks">${safeText(row.remarks || '')}</textarea></td>
      <td><button class="monthly-row-delete" data-monthly-write data-monthly-delete-quitted="${safeText(row.id)}" type="button" aria-label="Delete Quitted/Removed row">×</button></td>
    </tr>`).join('') : '<tr><td colspan="4" class="monthly-empty-row">No Quitted or Removed Trainees entered.</td></tr>';
    const datalist = el('monthlyTraineeNames');
    if (datalist) datalist.innerHTML = snapshotNames.map((name) => `<option value="${safeText(name)}"></option>`).join('');
  }

  function automaticRemainingRows() {
    const removed = new Set(quittedRows().map((row) => normalize(row.name)).filter(Boolean));
    return traineeRows().filter((row) => !removed.has(normalize(row.name))).map((row) => ({ id: row.id, name: row.name, course: row.course }));
  }

  function effectiveRemainingRows() {
    return currentReport().remainingMode === 'manual' ? currentReport().manualRemainingRows : automaticRemainingRows();
  }

  function renderRemaining() {
    const report = currentReport();
    const mode = el('monthlyRemainingMode');
    if (mode) mode.value = report.remainingMode || 'automatic';
    const rows = effectiveRemainingRows();
    const count = el('monthlyRemainingCount');
    if (count) count.textContent = rows.length;
    const add = el('monthlyAddRemaining');
    add?.classList.toggle('hidden', report.remainingMode !== 'manual');
    const body = el('monthlyRemainingBody');
    if (!body) return;
    body.innerHTML = rows.length ? rows.map((row) => report.remainingMode === 'manual'
      ? `<tr data-monthly-remaining-row="${safeText(row.id)}"><td><input data-monthly-edit data-monthly-remaining-field="name" value="${safeText(row.name || '')}" placeholder="Name"/></td><td><input data-monthly-edit data-monthly-remaining-field="course" value="${safeText(row.course || '')}" placeholder="Course"/></td><td><button class="monthly-row-delete" data-monthly-write data-monthly-delete-remaining="${safeText(row.id)}" type="button" aria-label="Delete Remaining Trainee row">×</button></td></tr>`
      : `<tr><td>${safeText(row.name)}</td><td>${safeText(row.course || '—')}</td><td><span class="badge badge-green">Automatic</span></td></tr>`).join('')
      : '<tr><td colspan="3" class="monthly-empty-row">No Remaining Trainee records.</td></tr>';
  }

  function renderTabs() {
    qsa('[data-monthly-tab]').forEach((button) => button.classList.toggle('active', button.dataset.monthlyTab === activeTab));
    qsa('[data-monthly-panel]').forEach((panel) => panel.classList.toggle('active', panel.dataset.monthlyPanel === activeTab));
  }

  function renderAll() {
    renderReportFields();
    renderSummary();
    renderManpowerRoster();
    renderLoa();
    renderOjt();
    renderTraineeFile();
    renderQuitted();
    renderRemaining();
    renderArchive();
    renderTabs();
    window.LSOPermissions?.apply?.();
  }

  const REPORT_FIELD_MAP = {
    monthlyReportDate: 'asOfDate',
    monthlyReportSemester: 'semester',
    monthlyReportAcademicYear: 'academicYear',
    monthlyReportPreparedBy: 'preparedBy',
    monthlyReportPreparedTitle: 'preparedTitle',
    monthlyReportNotedBy: 'notedBy',
    monthlyReportNotedTitle: 'notedTitle'
  };

  // V110 — FIXED: clicking Save Draft used to write the value of every setup box
  // straight into the report, even when that box was empty on screen. That is how
  // already-saved wording could be erased by a single Save Draft click.
  // A stored value is now only ever replaced when the box actually has something
  // in it, or when the user personally cleared that specific box themselves.
  function updateReportFromFields() {
    const report = currentReport();
    Object.entries(REPORT_FIELD_MAP).forEach(([id, key]) => {
      const input = el(id);
      if (!input) return;
      const typed = String(input.value || '').trim();
      const stored = String(report[key] == null ? '' : report[key]).trim();
      if (typed) { report[key] = typed; return; }
      // The box is empty. Only clear the stored value when the user personally
      // emptied THIS box themselves — an input that is merely blank on screen
      // (re-render, other tab, cloud refresh) must never wipe saved wording.
      if (!stored) { report[key] = typed; return; }
      if (monthlyClearedByUser.has(id)) {
        report[key] = '';
        monthlyClearedByUser.delete(id);
      }
    });
    // Older builds kept approvedBy/approvedTitle. They are left alone now — the
    // user asked that saved information never be deleted behind their back.
    return report;
  }

  function handleMonthChange(value) {
    if (!/^\d{4}-\d{2}$/.test(value)) return;
    activeReportKey = value;
    const report = currentReport();
    report.month = value;
    clearPreview();
    renderAll();
    status(`Viewing ${monthLabel(value)} report draft.`, '');
  }

  function addRow(type) {
    if (!canModify()) return toast('Administrator or Membership access is required to add report rows.', true);
    const report = currentReport();
    if (type === 'loa') report.loaRows.push({ id: uid('loa'), memberId: '', purpose: '', until: '' });
    if (type === 'ojt') report.ojtRows.push({ id: uid('ojt'), memberId: '', until: '' });
    if (type === 'trainee') report.traineeRows.push({ id: uid('trainee-row'), memberId: '', name: '', course: '', year: '', date: '' });
    if (type === 'quitted') report.quittedRows.push({ id: uid('quitted'), name: '', reason: '', remarks: '' });
    if (type === 'remaining') report.manualRemainingRows.push({ id: uid('remaining'), name: '', course: '' });
    saveState({ quiet: true });
    renderAll();
  }

  function removeRow(type, id) {
    if (!canModify()) return toast('Administrator or Membership access is required to delete report rows.', true);
    const report = currentReport();
    const key = ({ loa: 'loaRows', ojt: 'ojtRows', trainee: 'traineeRows', quitted: 'quittedRows', remaining: 'manualRemainingRows' })[type];
    if (type === 'trainee') {
      const removed = report.traineeRows.find((row) => row.id === id);
      if (removed?.memberId && !report.traineeExcludedMemberIds.includes(removed.memberId)) report.traineeExcludedMemberIds.push(removed.memberId);
    }
    report[key] = report[key].filter((row) => row.id !== id);
    saveState({ quiet: true });
    renderAll();
  }

  function updateDynamicRow(target, eventType = 'change') {
    const report = currentReport();
    const containers = [
      ['monthlyLoaRow', 'loaRows', 'monthlyLoaField'],
      ['monthlyOjtRow', 'ojtRows', 'monthlyOjtField'],
      ['monthlyTraineeRow', 'traineeRows', 'monthlyTraineeField'],
      ['monthlyQuittedRow', 'quittedRows', 'monthlyQuittedField'],
      ['monthlyRemainingRow', 'manualRemainingRows', 'monthlyRemainingField']
    ];
    for (const [rowDataset, collection, fieldDataset] of containers) {
      const rowElement = target.closest(`[data-${rowDataset.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}]`);
      const field = target.dataset[fieldDataset];
      if (!rowElement || !field) continue;
      const rowId = rowElement.dataset[rowDataset];
      const row = report[collection].find((item) => item.id === rowId);
      if (!row) return false;
      // V110 — Table 3 Purpose is now a dropdown (ACADEMIC / OTHER) plus a
      // free-text box for OTHER. Both are folded back into the single saved
      // `purpose` value, so the stored shape of the report does not change and
      // wording that was typed before this update is never lost.
      if (field === 'purposeChoice') {
        const choice = String(target.value || '');
        const parts = loaPurposeParts(row);
        if (choice === 'OTHER') {
          row.purpose = parts.other || (String(row.purpose || '').trim().toUpperCase() === 'OTHER' ? 'OTHER' : '');
        } else {
          row.purpose = choice;
        }
        const otherBox = rowElement.querySelector('[data-monthly-loa-field="purposeOther"]');
        if (otherBox) {
          otherBox.classList.toggle('hidden', choice !== 'OTHER');
          if (choice === 'OTHER' && !otherBox.value && parts.other) otherBox.value = parts.other;
          if (choice === 'OTHER' && eventType === 'change') otherBox.focus();
        }
        queueSave();
        return true;
      }
      if (field === 'purposeOther') {
        const text = String(target.value || '').trim();
        row.purpose = text;                    // the free text IS the saved purpose
        queueSave();
        return true;
      }
      row[field] = target.value;
      if (field === 'memberId') {
        const member = memberById(target.value);
        row.name = member?.fullName || '';
        row.course = member?.course || '';
        row.year = member?.yearLevel || '';
      }
      if (collection === 'traineeRows' && field === 'name') {
        const member = currentTraineeProbationaryRoster().find((item) => normalize(item.fullName) === normalize(target.value));
        if (member) {
          row.memberId = member.id || '';
          row.course = member.course || member.college || row.course || '';
          row.year = member.yearLevel || row.year || '';
          report.traineeExcludedMemberIds = report.traineeExcludedMemberIds.filter((id) => id !== member.id);
        } else row.memberId = '';
      }
      queueSave();
      if (field === 'memberId') renderAll();
      if (collection === 'traineeRows' && eventType === 'change') {
        renderTraineeFile();
        renderQuitted();
        renderRemaining();
      }
      return true;
    }
    return false;
  }

  function fillBlankCivilAsSingle() {
    if (!canModify()) return toast('Administrator or Membership access is required to update Civil Status.', true);
    let updated = 0;
    reportRoster().forEach((member) => {
      if (civilStatus(member)) return;
      state.civilStatusByMember[member.id] = 'Single';
      updated += 1;
    });
    saveState({ quiet: true });
    renderManpowerRoster();
    toast(`${updated} blank Civil Status field${updated === 1 ? '' : 's'} set to Single.`);
  }

  // V110 — Civil Status "Add to All".
  // Whatever the user types in the Civil Status value box is copied into every
  // BLANK Civil Status in this report. Anything already filled in is left
  // exactly as it is, and every row can still be corrected by hand afterwards
  // and saved with a value of its own.
  function fillBlankCivilWithValue() {
    if (!canModify()) return toast('Administrator or Membership access is required to update Civil Status.', true);
    const box = el('monthlyCivilFillValue');
    const value = String(box?.value || '').trim();
    if (!value) {
      toast('Type a Civil Status first (for example: Single), then choose Add to All.', true);
      box?.focus();
      return;
    }
    let updated = 0;
    let kept = 0;
    reportRoster().forEach((member) => {
      if (String(civilStatus(member) || '').trim()) { kept += 1; return; }   // never overwrite an existing value
      state.civilStatusByMember[member.id] = value;
      updated += 1;
    });
    saveState({ quiet: true });
    renderManpowerRoster();
    if (!updated) {
      toast(`Nothing was blank — ${kept} Civil Status entr${kept === 1 ? 'y is' : 'ies are'} already filled in. Existing values were not changed.`);
      return;
    }
    toast(`${updated} blank Civil Status field${updated === 1 ? '' : 's'} set to ${value}. You can still correct any row by hand.`);
  }

  function clearPreview() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = '';
    el('monthlyReportPreviewFrame')?.classList.add('hidden');
    el('monthlyReportPreviewPlaceholder')?.classList.remove('hidden');
  }

  function base64Bytes(value) {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function validateReport() {
    if (!pdfContext) updateReportFromFields();
    const report = currentReport();
    const missing = [];
    if (!report.month) missing.push('Report Month');
    if (!report.asOfDate) missing.push('As-of Date');
    if (!report.semester) missing.push('Semester');
    if (!report.academicYear) missing.push('Academic Year');
    if (!report.preparedBy) missing.push('Prepared By');
    if (!report.notedBy) missing.push('Noted By');
    if (missing.length) throw new Error(`Complete these required fields first: ${missing.join(', ')}.`);
  }

  async function buildPdfBytes() {
    validateReport();
    if (!window.PDFLib?.PDFDocument) throw new Error('The PDF library did not load. Refresh the website and try again.');
    if (!window.LSO_MONTHLY_REPORT_TEMPLATE_BASE64) throw new Error('The default official LSO document template is missing. Upload monthly-report-template-data.js and lso-official-template.pdf to GitHub.');

    const { PDFDocument, StandardFonts, rgb } = window.PDFLib;
    const output = await PDFDocument.create();
    const template = await PDFDocument.load(base64Bytes(window.LSO_MONTHLY_REPORT_TEMPLATE_BASE64));
    const times = await output.embedFont(StandardFonts.TimesRoman);
    const timesBold = await output.embedFont(StandardFonts.TimesRomanBold);
    const timesItalic = await output.embedFont(StandardFonts.TimesRomanItalic);
    const helvetica = await output.embedFont(StandardFonts.Helvetica);
    const helveticaBold = await output.embedFont(StandardFonts.HelveticaBold);

    const colors = {
      ink: rgb(0.09, 0.13, 0.11),
      green: rgb(0.043, 0.239, 0.18),
      emerald: rgb(0.078, 0.424, 0.263),
      officer: rgb(0.91, 0.95, 0.92),
      highlightGreen: rgb(0.91, 0.95, 0.92),
      yellow: rgb(0.043, 0.239, 0.18),
      gold: rgb(0.831, 0.627, 0.09),
      goldSoft: rgb(1, 0.957, 0.80),
      gray: rgb(0.945, 0.965, 0.952),
      white: rgb(1, 1, 1),
      line: rgb(0.16, 0.31, 0.25)
    };
    const PAGE_WIDTH = 612;
    const bounds = { left: 60, right: 552, top: 632, bottom: 82 };
    const report = currentReport();
    const roster = reportRoster();
    const counts = comparativeCounts();

    async function templatePage() {
      const [page] = await output.copyPages(template, [0]);
      output.addPage(page);
      return page;
    }

    function textWidth(font, value, size) {
      return font.widthOfTextAtSize(String(value ?? ''), size);
    }

    function splitLongWord(font, word, size, maxWidth) {
      const pieces = [];
      let current = '';
      [...String(word)].forEach((character) => {
        const candidate = current + character;
        if (current && textWidth(font, candidate, size) > maxWidth) {
          pieces.push(current);
          current = character;
        } else current = candidate;
      });
      if (current) pieces.push(current);
      return pieces;
    }

    function wrap(font, value, size, maxWidth) {
      const text = String(value ?? '').replace(/\s+/g, ' ').trim();
      if (!text) return [''];
      const tokens = text.split(' ').flatMap((word) => textWidth(font, word, size) > maxWidth
        ? splitLongWord(font, word, size, maxWidth)
        : [word]);
      const lines = [];
      let line = '';
      tokens.forEach((word) => {
        const candidate = line ? `${line} ${word}` : word;
        if (line && textWidth(font, candidate, size) > maxWidth) {
          lines.push(line);
          line = word;
        } else line = candidate;
      });
      if (line) lines.push(line);
      return lines;
    }

    function drawCentered(page, text, y, size, font = timesBold, color = colors.ink) {
      const value = String(text ?? '');
      page.drawText(value, {
        x: Math.max(bounds.left, (PAGE_WIDTH - textWidth(font, value, size)) / 2),
        y, size, font, color
      });
    }

    function drawRight(page, text, xRight, y, size, font = times, color = colors.ink) {
      const value = String(text ?? '');
      page.drawText(value, { x: xRight - textWidth(font, value, size), y, size, font, color });
    }

    function organizationTitle(value, fallback) {
      const title = String(value || fallback || '').trim();
      if (!title) return 'Lasallian Symphony Orchestra';
      return /lasallian symphony orchestra/i.test(title) ? title : `${title}, Lasallian Symphony Orchestra`;
    }

    function drawSignatoryBlock(page, x, y, width, label, name, title) {
      const centeredX = (font, value, size) => x + Math.max(0, (width - textWidth(font, value, size)) / 2);
      page.drawText(label, { x: centeredX(timesBold, label, 9.5), y, size: 9.5, font: timesBold, color: colors.green });
      page.drawLine({ start: { x, y: y - 36 }, end: { x: x + width, y: y - 36 }, thickness: 0.9, color: colors.green });
      const displayName = String(name || ' ').trim() || ' ';
      page.drawText(displayName, { x: centeredX(timesBold, displayName, 9), y: y - 51, size: 9, font: timesBold, color: colors.ink });
      const displayTitle = organizationTitle(title, label === 'Prepared By:' ? 'EVP for Membership' : 'President');
      const titleLines = wrap(timesItalic, displayTitle, 8.5, width - 8);
      titleLines.slice(0, 2).forEach((line, index) => page.drawText(line, {
        x: centeredX(timesItalic, line, 8.5), y: y - 72 - index * 11, size: 8.5, font: timesItalic, color: colors.ink
      }));
    }

    function drawCenteredPrepared(page, y) {
      drawCentered(page, 'Prepared By:', y, 9, times);
      page.drawLine({ start: { x: 206, y: y - 40 }, end: { x: 406, y: y - 40 }, thickness: 0.7, color: colors.ink });
      drawCentered(page, report.preparedBy || ' ', y - 55, 9, times);
      drawCentered(page, report.preparedTitle || 'EVP for Membership', y - 72, 8.5, timesBold);
      drawCentered(page, 'Lasallian Symphony Orchestra', y - 87, 8.5, timesBold);
    }

    function rowHeight(columns, row, size = 7.5, padding = 4, minHeight = 20) {
      let maxLines = 1;
      row.forEach((value, index) => {
        const column = columns[index];
        const font = column.font || helvetica;
        const lines = wrap(font, value, size, Math.max(8, column.width - padding * 2));
        maxLines = Math.max(maxLines, lines.length);
      });
      return Math.max(minHeight, maxLines * (size + 2.2) + padding * 2);
    }

    function drawTableHeader(page, columns, x, y, options = {}) {
      const height = options.height || 24;
      const size = options.size || 7.5;
      const fills = options.fills || [];
      const textColors = options.textColors || [];
      let cursor = x;
      columns.forEach((column, index) => {
        const fill = fills[index] || colors.green;
        const headerTextColor = textColors[index] || (fill === colors.white || fill === colors.gray || fill === colors.highlightGreen ? colors.ink : colors.white);
        page.drawRectangle({
          x: cursor, y: y - height, width: column.width, height,
          color: fill,
          borderColor: colors.line, borderWidth: 0.9
        });
        const labelLines = wrap(helveticaBold, column.label, size, column.width - 8).slice(0, 2);
        const lineHeight = size + 1.5;
        const totalHeight = labelLines.length * lineHeight;
        const firstBaseline = y - (height - totalHeight) / 2 - size;
        labelLines.forEach((line, lineIndex) => {
          const tx = cursor + Math.max(4, (column.width - textWidth(helveticaBold, line, size)) / 2);
          page.drawText(line, { x: tx, y: firstBaseline - lineIndex * lineHeight, size, font: helveticaBold, color: headerTextColor });
        });
        cursor += column.width;
      });
      return y - height;
    }

    function drawTableRow(page, columns, row, x, y, options = {}) {
      const size = options.size || 7.5;
      const padding = options.padding ?? 4;
      const height = options.height || rowHeight(columns, row, size, padding, options.minHeight || 20);
      const fills = options.fills || [];
      const fonts = options.fonts || [];
      let cursor = x;
      columns.forEach((column, index) => {
        const font = fonts[index] || (options.bold ? helveticaBold : (column.font || helvetica));
        const baseFill = options.total ? colors.goldSoft : (options.background || (options.stripe ? colors.gray : colors.white));
        const fill = fills[index] || baseFill;
        page.drawRectangle({
          x: cursor, y: y - height, width: column.width, height,
          color: fill, borderColor: colors.line, borderWidth: options.total ? 0.9 : 0.65
        });
        const lines = wrap(font, row[index], size, Math.max(8, column.width - padding * 2));
        const lineHeight = size + 2.1;
        const totalHeight = lines.length * lineHeight;
        const firstBaseline = y - (height - totalHeight) / 2 - size;
        lines.forEach((line, lineIndex) => {
          const align = column.align || (index === 0 ? 'left' : 'center');
          let tx = cursor + padding;
          if (align === 'center') tx = cursor + Math.max(padding, (column.width - textWidth(font, line, size)) / 2);
          if (align === 'right') tx = cursor + column.width - padding - textWidth(font, line, size);
          page.drawText(line, { x: tx, y: firstBaseline - lineIndex * lineHeight, size, font, color: colors.ink });
        });
        cursor += column.width;
      });
      return y - height;
    }

    async function drawPaginatedTable({
      columns, rows, totalRow = null, fontSize = 7.5, emptyRow = null,
      drawHeading, rowStyle, totalLabel = '', headerFills = null,
      continuationHeading = true, bottomReserve = 0
    }) {
      let page = await templatePage();
      let pageIndex = 0;
      let y = drawHeading(page, false);
      y = drawTableHeader(page, columns, bounds.left, y, { fills: headerFills || columns.map(() => colors.yellow) });
      const tableRows = rows.length ? rows : [emptyRow || columns.map((_, index) => index === 0 ? '-' : '-')];

      for (let index = 0; index < tableRows.length; index += 1) {
        const row = tableRows[index];
        const style = rowStyle ? (rowStyle(row, index) || {}) : {};
        const height = rowHeight(columns, row, fontSize, style.padding ?? 4, style.minHeight || 20);
        if (y - height < bounds.bottom + bottomReserve) {
          page = await templatePage();
          pageIndex += 1;
          y = continuationHeading ? drawHeading(page, true) : bounds.top;
          y = drawTableHeader(page, columns, bounds.left, y, { fills: headerFills || columns.map(() => colors.yellow) });
        }
        y = drawTableRow(page, columns, row, bounds.left, y, { size: fontSize, stripe: index % 2 === 1, ...style, height });
      }

      if (totalRow) {
        const totalHeight = rowHeight(columns, totalRow, fontSize, 4, 22);
        if (y - totalHeight < bounds.bottom + bottomReserve) {
          page = await templatePage();
          pageIndex += 1;
          y = continuationHeading ? drawHeading(page, true) : bounds.top;
          y = drawTableHeader(page, columns, bounds.left, y, { fills: headerFills || columns.map(() => colors.yellow) });
        }
        y = drawTableRow(page, columns, totalRow, bounds.left, y, { size: fontSize, total: true, bold: true, height: totalHeight });
      }
      return { page, y, pageCount: pageIndex + 1 };
    }

    function civilAbbreviation(value) {
      const normalized = normalize(value);
      if (normalized === 'single') return 'S';
      if (normalized === 'married') return 'M';
      if (normalized === 'widowed') return 'W';
      if (normalized === 'separated') return 'SEP';
      if (normalized === 'other') return 'O';
      return value ? String(value).slice(0, 3).toUpperCase() : '-';
    }

    function genderAbbreviation(member) {
      const value = genderKey(member);
      if (value === 'Male') return 'M';
      if (value === 'Female') return 'F';
      return '-';
    }

    function yearDisplay(value) {
      const text = String(value || '').trim();
      const digit = text.match(/[1-5]/)?.[0];
      if (!digit) return text ? text.toUpperCase() : '-';
      const suffix = ({ 1: 'ST', 2: 'ND', 3: 'RD', 4: 'TH', 5: 'TH' })[digit];
      return `${digit}${suffix}`;
    }

    function courseDisplay(member, fallback = '') {
      return String(member?.course || fallback || member?.college || '-').toUpperCase();
    }

    // Page 1: Cover page, following the official filing layout.
    {
      const page = await templatePage();
      drawCentered(page, 'De La Salle University - Dasmarinas', 618, 9.5, timesBold);
      drawCentered(page, 'Cultural Arts Office', 601, 9.5, timesBold);
      drawCentered(page, 'Lasallian Symphony Orchestra', 532, 19, timesBold);
      drawCentered(page, 'Report for the Month of', 505, 10, times);
      drawCentered(page, monthLabel(report.month), 486, 10.5, times);
      drawCentered(page, 'Manpower Complement', 390, 11, timesBold);
      drawCentered(page, 'Summary of Manpower Count', 372, 11, timesBold);
      drawCentered(page, `${report.semester} - Academic Year ${report.academicYear}`, 342, 8.5, times);
      drawCenteredPrepared(page, 218);
    }

    // Page 2: Comparative Manpower Complement.
    {
      const page = await templatePage();
      page.drawText('COMPARATIVE MANPOWER COMPLEMENT', { x: bounds.left, y: 622, size: 12.5, font: timesBold, color: colors.ink });
      page.drawText(`As of ${dateLabel(report.asOfDate)}`, { x: bounds.left, y: 592, size: 10, font: times, color: colors.ink });
      const columns = [
        { label: '', width: 166 },
        { label: 'NUMBER', width: 163, align: 'center' },
        { label: 'PERCENT', width: 163, align: 'center' }
      ];
      let y = drawTableHeader(page, columns, bounds.left, 535, { height: 25, size: 8.5, fills: [colors.white, colors.yellow, colors.yellow] });
      const rows = [
        ['OFFICER', counts.officer, percent(counts.officer, counts.total)],
        ['MEMBER/S', counts.member, percent(counts.member, counts.total)],
        ['TRAINER', counts.trainer, percent(counts.trainer, counts.total)],
        ['TRAINEE', counts.trainee, percent(counts.trainee, counts.total)]
      ];
      rows.forEach((row) => {
        y = drawTableRow(page, columns, row, bounds.left, y, {
          size: 8.7, minHeight: 24, fonts: [helveticaBold, helvetica, helvetica],
          fills: [colors.gray, colors.white, colors.white]
        });
      });
      y = drawTableRow(page, columns, ['TOTAL:', counts.total, '100%'], bounds.left, y, { size: 9, minHeight: 25, total: true, bold: true });
      drawSignatoryBlock(page, bounds.left, y - 38, 210, 'Prepared By:', report.preparedBy, report.preparedTitle);
      drawSignatoryBlock(page, bounds.left, y - 168, 210, 'Noted By:', report.notedBy, report.notedTitle);
    }

    // Manpower Complement: continuous numbering across Official, Trainee and Probationary records.
    const manpowerColumns = [
      { label: 'NAME', width: 132 },
      { label: 'RANK', width: 92, align: 'center' },
      { label: 'YEAR', width: 56, align: 'center' },
      { label: 'COURSE', width: 74, align: 'center' },
      { label: 'CIVIL STATUS', width: 80, align: 'center' },
      { label: 'GENDER', width: 58, align: 'center' }
    ];
    const manpowerRows = roster.map((member, index) => [
      `${index + 1}. ${String(member.fullName || '').toUpperCase()}`,
      rankFor(member),
      yearDisplay(member.yearLevel),
      courseDisplay(member),
      civilAbbreviation(civilStatus(member)),
      genderAbbreviation(member)
    ]);
    await drawPaginatedTable({
      columns: manpowerColumns,
      rows: manpowerRows,
      totalRow: [`TOTAL NUMBER OF MEMBERS AND TRAINEES: ${roster.length}`, '', '', '', '', ''],
      fontSize: 7.2,
      continuationHeading: false,
      drawHeading(page, continued) {
        if (continued) return 632;
        drawCentered(page, 'Manpower Complement', 624, 10, timesBold);
        drawCentered(page, `As of ${dateLabel(report.asOfDate)}`, 608, 8.3, times);
        drawCentered(page, 'Lasallian Symphony Orchestra', 592, 8.3, timesItalic);
        return 574;
      },
      rowStyle(row) {
        const rank = String(row[1] || '');
        return {
          minHeight: 26,
          fills: [colors.white, rank === 'OFFICER' ? colors.officer : colors.white, colors.white, colors.white, colors.white, colors.white],
          fonts: [helvetica, helveticaBold, helvetica, helvetica, helvetica, helvetica]
        };
      }
    });

    // Separate signatory filing page, matching the reference report.
    {
      const page = await templatePage();
      drawSignatoryBlock(page, bounds.left, 610, 240, 'Prepared By:', report.preparedBy, report.preparedTitle);
      drawSignatoryBlock(page, bounds.left, 455, 240, 'Noted By:', report.notedBy, report.notedTitle);
    }

    // Summary of Manpower Count: Gender and Year Level.
    {
      const page = await templatePage();
      drawCentered(page, 'SUMMARY OF MANPOWER COUNT', 622, 12.5, timesBold, colors.green);
      page.drawText(`As of ${dateLabel(report.asOfDate)}`, { x: bounds.left, y: 596, size: 8.7, font: times, color: colors.ink });
      page.drawText('Lasallian Symphony Orchestra', { x: bounds.left, y: 581, size: 8.7, font: timesItalic, color: colors.ink });

      const genderCounts = { MALE: 0, FEMALE: 0, UNSPECIFIED: 0 };
      roster.forEach((member) => { genderCounts[genderKey(member).toUpperCase()] += 1; });
      drawCentered(page, 'Table 1. According to Gender', 542, 9.5, timesBold, colors.green);
      const summaryColumns = [{ label: 'GENDER', width: 246 }, { label: monthLabel(report.month).toUpperCase(), width: 246, align: 'center' }];
      let y = drawTableHeader(page, summaryColumns, bounds.left, 526, { height: 23, size: 8.2 });
      const genderRows = [['MALE', genderCounts.MALE], ['FEMALE', genderCounts.FEMALE]];
      if (genderCounts.UNSPECIFIED) genderRows.push(['UNSPECIFIED', genderCounts.UNSPECIFIED]);
      genderRows.forEach((row) => { y = drawTableRow(page, summaryColumns, row, bounds.left, y, { size: 8.3, minHeight: 23, background: colors.gray }); });
      y = drawTableRow(page, summaryColumns, ['TOTAL:', roster.length], bounds.left, y, { size: 8.5, minHeight: 23, total: true, bold: true });

      drawCentered(page, 'Table 2. According to the Year Level', y - 38, 9.5, timesBold, colors.green);
      const yearCounts = { 'FIRST YEAR': 0, 'SECOND YEAR': 0, 'THIRD YEAR': 0, 'FOURTH YEAR': 0, 'FIFTH YEAR': 0, UNSPECIFIED: 0 };
      roster.forEach((member) => { yearCounts[yearKey(member).toUpperCase()] += 1; });
      y = drawTableHeader(page, [{ label: 'YEAR LEVEL', width: 246 }, { label: monthLabel(report.month).toUpperCase(), width: 246, align: 'center' }], bounds.left, y - 54, { height: 23, size: 8.2 });
      const yearRows = ['FIRST YEAR', 'SECOND YEAR', 'THIRD YEAR', 'FOURTH YEAR', 'FIFTH YEAR'].map((label) => [label, yearCounts[label]]);
      if (yearCounts.UNSPECIFIED) yearRows.push(['UNSPECIFIED', yearCounts.UNSPECIFIED]);
      yearRows.forEach((row) => { y = drawTableRow(page, summaryColumns, row, bounds.left, y, { size: 8.3, minHeight: 23, background: colors.gray }); });
      drawTableRow(page, summaryColumns, ['TOTAL:', roster.length], bounds.left, y, { size: 8.5, minHeight: 23, total: true, bold: true });
    }

    // Table 3: Members on Leave.
    const leaveRows = loaRows().map((row, index) => {
      const member = memberById(row.memberId);
      return [
        `${index + 1}. ${String(member?.fullName || row.name || '-').toUpperCase()}`,
        courseDisplay(member, row.course),
        yearDisplay(member?.yearLevel || row.year),
        String(row.purpose || '-').toUpperCase(),
        String(row.until || '-').toUpperCase()
      ];
    });
    await drawPaginatedTable({
      columns: [
        { label: 'NAME', width: 140 }, { label: 'COURSE', width: 72, align: 'center' },
        { label: 'YEAR', width: 58, align: 'center' }, { label: 'PURPOSE OF FILING LOA', width: 137, align: 'center' },
        { label: 'LOA UNTIL', width: 85, align: 'center' }
      ],
      rows: leaveRows,
      emptyRow: ['-', '-', '-', '-', '-'],
      fontSize: 7.2,
      continuationHeading: false,
      drawHeading(page, continued) {
        if (continued) return 632;
        drawCentered(page, 'Table 3. Summary of Members on Leave', 622, 10, timesBold, colors.green);
        return 600;
      },
      rowStyle() {
        return { minHeight: 25, fills: [colors.white, colors.white, colors.white, colors.white, colors.highlightGreen] };
      }
    });

    // Table 4: Members on OJT.
    const ojtPdfRows = ojtRows().map((row, index) => {
      const member = memberById(row.memberId);
      return [
        `${index + 1}. ${String(member?.fullName || row.name || '-').toUpperCase()}`,
        courseDisplay(member, row.course),
        yearDisplay(member?.yearLevel || row.year),
        String(row.until || '-').toUpperCase()
      ];
    });
    await drawPaginatedTable({
      columns: [
        { label: 'NAME', width: 190 }, { label: 'COURSE', width: 105, align: 'center' },
        { label: 'YEAR', width: 82, align: 'center' }, { label: 'OJT UNTIL', width: 115, align: 'center' }
      ],
      rows: ojtPdfRows,
      emptyRow: ['-', '-', '-', '-'],
      fontSize: 7.6,
      continuationHeading: false,
      drawHeading(page, continued) {
        if (continued) return 632;
        drawCentered(page, 'Table 4. Summary of Members on "ON THE JOB TRAINING" (OJT)', 622, 9.6, timesBold, colors.green);
        return 600;
      },
      rowStyle() { return { minHeight: 24 }; }
    });

    // Table 5: Editable Summary of Trainees and Probationary Members.
    const filingDate = dateLabel(report.asOfDate);
    const traineePdfRows = traineeRows().map((row, index) => [
      `${index + 1}. ${String(row.name || '-').toUpperCase()}`,
      String(row.course || '-').toUpperCase(),
      yearDisplay(row.year),
      row.date ? dateLabel(row.date) : '-'
    ]);
    await drawPaginatedTable({
      columns: [
        { label: 'NAME', width: 178 }, { label: 'COURSE', width: 108, align: 'center' },
        { label: 'YEAR', width: 72, align: 'center' }, { label: 'ORIGINAL ENTRY DATE', width: 134, align: 'center' }
      ],
      rows: traineePdfRows,
      totalRow: [`TOTAL: ${traineePdfRows.length}`, '', '', ''],
      emptyRow: ['-', '-', '-', '-'],
      fontSize: 7.2,
      continuationHeading: false,
      drawHeading(page, continued) {
        if (continued) return 632;
        drawCentered(page, 'Table 5. Summary of Trainees / Probationary Members', 622, 9.4, timesBold, colors.green);
        const subtitle = `Monthly filing as of ${filingDate}. Original Entry Dates are entered by the report preparer.`;
        drawCentered(page, subtitle, 601, 7.2, times, colors.ink);
        return 584;
      },
      rowStyle() {
        return { minHeight: 25, fills: [colors.white, colors.white, colors.white, colors.highlightGreen] };
      }
    });

    // Table 6: Quitted/Removed Trainees.
    const quittedPdfRows = quittedRows().map((row, index) => [
      `${index + 1}. ${String(row.name || '-').toUpperCase()}`,
      row.reason || '-',
      row.remarks || '-'
    ]);
    await drawPaginatedTable({
      columns: [
        { label: 'NAME', width: 175 }, { label: 'REASON/S', width: 170, align: 'center' },
        { label: 'REMARKS', width: 147, align: 'center' }
      ],
      rows: quittedPdfRows,
      totalRow: [`TOTAL: ${quittedPdfRows.length}`, '', ''],
      emptyRow: ['-', '-', '-'],
      fontSize: 7.2,
      continuationHeading: false,
      drawHeading(page, continued) {
        if (continued) return 632;
        drawCentered(page, 'Table 6. Summary of Quitted/Removed Trainees', 622, 10, timesBold, colors.green);
        return 600;
      },
      rowStyle() { return { minHeight: 25 }; }
    });

    // Table 7: Remaining Trainees.
    const remaining = effectiveRemainingRows();
    const remainingRows = remaining.map((row, index) => [
      `${index + 1}. ${String(row.name || '-').toUpperCase()}`,
      String(row.course || '-').toUpperCase()
    ]);
    await drawPaginatedTable({
      columns: [{ label: 'NAME', width: 330 }, { label: 'COURSE', width: 162, align: 'center' }],
      rows: remainingRows,
      totalRow: [`TOTAL: ${remainingRows.length}`, ''],
      emptyRow: ['-', '-'],
      fontSize: 7.8,
      continuationHeading: false,
      drawHeading(page, continued) {
        if (continued) return 632;
        drawCentered(page, 'Table 7. Summary of Remaining Trainees', 622, 10, timesBold, colors.green);
        return 600;
      },
      rowStyle() { return { minHeight: 24 }; }
    });
    output.setTitle(`LSO Overall Monthly Report - ${monthLabel(report.month)}`);
    output.setAuthor('Lasallian Symphony Orchestra');
    output.setSubject('Manpower Complement and Summary of Manpower Count');
    output.setCreator('LSO Orchestra Management System');
    return output.save();
  }


  function cloneValue(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function archiveActor() {
    const account = window.LSOAuth?.getActiveAccount?.() || window.LSOCurrentAccount || {};
    return account.displayName || account.username || 'Authorized user';
  }

  function canControlArchive() {
    return window.LSORoleAccess?.can?.('finalizeMonthlyReport') ?? (window.LSOAuth?.getActiveAccount?.() || window.LSOCurrentAccount)?.role === 'Administrator';
  }

  function saveArchiveState(message = '') {
    lastLocalSaveAt = Date.now();
    const saved = window.LSOStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    if (saved === false) return false;
    window.dispatchEvent(new CustomEvent('lso:monthly-report-changed', { detail: { key: activeReportKey, source: 'monthly-archive' } }));
    if (message) status(message, 'saved');
    return true;
  }

  function archiveCurrentReport(source = 'Generated PDF') {
    if (!canModify() && !canControlArchive()) return null;
    if (canModify()) updateReportFromFields();
    const report = cloneValue(currentReport());
    const roster = cloneValue(reportRoster());
    const createdAt = new Date().toISOString();
    const entry = {
      id: uid('monthly-archive'),
      month: report.month || activeReportKey,
      semester: report.semester || '',
      academicYear: report.academicYear || '',
      workflowStatus: report.workflowStatus || 'Draft',
      revision: Math.max(0, Number(report.revision) || 0),
      generatedAt: createdAt,
      generatedBy: archiveActor(),
      source,
      // V110 — remember separately WHEN the report was finalized and WHEN the
      // finalized PDF was downloaded, so the Report Archive calendar can show
      // both. These are new fields added alongside the existing ones.
      finalizedAt: String(source || '').toLowerCase().includes('finaliz') ? createdAt : (report.finalizedAt || ''),
      downloadedAt: String(source || '').toLowerCase().includes('download') ? createdAt : '',
      locked: report.workflowStatus === 'Finalized',
      lockedAt: report.workflowStatus === 'Finalized' ? createdAt : '',
      lockedBy: report.workflowStatus === 'Finalized' ? archiveActor() : '',
      snapshot: {
        report,
        roster,
        civilStatusByMember: cloneValue(state.civilStatusByMember || {}),
        comparativeCounts: cloneValue(comparativeCounts())
      }
    };
    state.archives = Array.isArray(state.archives) ? state.archives : [];
    // V110 — when the same finalized document is later downloaded (or the other
    // way round) stamp the missing time onto the existing matching record too.
    // This only ADDS a timestamp that was never recorded; nothing is replaced.
    const eventTimes = archiveEventTimes(entry);
    state.archives.forEach((existing) => {
      if (existing.month !== entry.month) return;
      if (Number(existing.revision || 0) !== Number(entry.revision || 0)) return;
      if (eventTimes.downloadedAt && !existing.downloadedAt) existing.downloadedAt = eventTimes.downloadedAt;
      if (eventTimes.finalizedAt && !existing.finalizedAt) existing.finalizedAt = eventTimes.finalizedAt;
    });
    state.archives.unshift(entry);
    state.archives = state.archives.slice(0, 180);
    saveArchiveState();
    renderArchive();
    logActivity('Archived Monthly Report output', `${monthLabel(entry.month)} • ${source} • ${entry.locked ? 'Locked final output' : 'Open for cross-checking'}`);
    return entry;
  }

  function backfillFinalizedReportArchives() {
    state.archives = Array.isArray(state.archives) ? state.archives : [];
    let changed = false;
    const previousContext = pdfContext;
    try {
      Object.entries(state.reports || {}).forEach(([key, report]) => {
        if (report?.workflowStatus !== 'Finalized') return;
        const revision = Math.max(1, Number(report.revision) || 1);
        if (state.archives.some((entry) => entry.month === key && Number(entry.revision || 1) === revision && (entry.workflowStatus || entry.snapshot?.report?.workflowStatus) === 'Finalized')) return;
        pdfContext = { report, roster: cloneValue(window.LSOApp?.getMembers?.() || []) };
        const roster = cloneValue(reportRoster());
        pdfContext = { report, roster };
        const generatedAt = report.finalizedAt || report.updatedAt || new Date().toISOString();
        state.archives.push({
          id: uid('monthly-archive-migrated'), month: report.month || key, semester: report.semester || '', academicYear: report.academicYear || '',
          workflowStatus: 'Finalized', revision, generatedAt, generatedBy: report.finalizedBy || 'Administrator', source: 'Existing finalized report',
          locked: true, lockedAt: generatedAt, lockedBy: report.finalizedBy || 'Administrator', migratedFromFinalizedReport: true,
          snapshot: { report: cloneValue(report), roster, civilStatusByMember: cloneValue(state.civilStatusByMember || {}), comparativeCounts: cloneValue(comparativeCounts()) }
        });
        changed = true;
      });
    } finally {
      pdfContext = previousContext;
    }
    if (changed) {
      state.archives = state.archives.sort((a, b) => String(b.generatedAt || '').localeCompare(String(a.generatedAt || ''))).slice(0, 180);
      saveArchiveState();
    }
    return changed;
  }

  function archiveEntries() {
    const search = normalize(el('monthlyArchiveSearch')?.value || '');
    const statusFilter = el('monthlyArchiveStatusFilter')?.value || '';
    return (Array.isArray(state.archives) ? state.archives : [])
      .filter((entry) => !statusFilter || (statusFilter === 'locked' ? entry.locked : !entry.locked))
      // V110 — the archive is browsed as a calendar now, so typing a month name
      // ("November") has to find the same record as typing "2026-11". Only the
      // matching is widened; no archived record is changed or hidden.
      .filter((entry) => !search || normalize(`${entry.month} ${monthLabel(entry.month)} ${dateLabel(entry.generatedAt, { short: true })} ${entry.semester} ${entry.academicYear} ${entry.generatedBy} ${entry.source}`).includes(search))
      .sort((a, b) => String(b.generatedAt || '').localeCompare(String(a.generatedAt || '')));
  }

  // ---------------------------------------------------------------------------
  // V110 — REPORT ARCHIVE CALENDAR
  // The Generated Report History is shown as a calendar instead of a plain list.
  // Nothing stored is rewritten: the finalize time and the PDF download time are
  // read from what each archive entry already carries, with a safe fallback for
  // entries created before this update.
  // ---------------------------------------------------------------------------
  function archiveEventTimes(entry) {
    const source = String(entry?.source || '').toLowerCase();
    const generatedAt = String(entry?.generatedAt || '');
    const snapshotReport = entry?.snapshot?.report || {};
    let finalizedAt = String(entry?.finalizedAt || '');
    let downloadedAt = String(entry?.downloadedAt || '');
    if (!finalizedAt) {
      if (source.includes('finaliz')) finalizedAt = generatedAt;
      else if (snapshotReport.finalizedAt) finalizedAt = String(snapshotReport.finalizedAt);
      else if (entry?.locked && entry?.lockedAt) finalizedAt = String(entry.lockedAt);
    }
    if (!downloadedAt && source.includes('download')) downloadedAt = generatedAt;
    return { finalizedAt, downloadedAt };
  }

  function archiveDayKey(value) {
    const date = new Date(String(value || '').length === 10 ? `${value}T00:00:00` : value);
    if (Number.isNaN(date.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function archiveTimeLabel(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return new Intl.DateTimeFormat('en-PH', { hour: 'numeric', minute: '2-digit', hour12: true }).format(date);
  }

  function archiveStampLabel(value) {
    if (!value) return 'Not recorded';
    return `${dateLabel(value, { short: true })} • ${archiveTimeLabel(value)}`;
  }

  // Group the (already filtered) archive entries onto the days they happened.
  function archiveEventsByDay(entries) {
    const byDay = new Map();
    const push = (dayKey, item) => {
      if (!dayKey) return;
      if (!byDay.has(dayKey)) byDay.set(dayKey, []);
      byDay.get(dayKey).push(item);
    };
    entries.forEach((entry) => {
      const times = archiveEventTimes(entry);
      const seen = new Set();
      if (times.finalizedAt) {
        const day = archiveDayKey(times.finalizedAt);
        push(day, { entry, kind: 'finalized', at: times.finalizedAt });
        seen.add(`${day}|finalized`);
      }
      if (times.downloadedAt) {
        const day = archiveDayKey(times.downloadedAt);
        push(day, { entry, kind: 'downloaded', at: times.downloadedAt });
        seen.add(`${day}|downloaded`);
      }
      if (!times.finalizedAt && !times.downloadedAt && entry.generatedAt) {
        push(archiveDayKey(entry.generatedAt), { entry, kind: 'generated', at: entry.generatedAt });
      }
    });
    return byDay;
  }

  function archiveMonthOfCurrentSelection(entries) {
    if (/^\d{4}-\d{2}$/.test(archiveCalendarMonth)) return archiveCalendarMonth;
    const first = entries[0];
    const times = first ? archiveEventTimes(first) : {};
    const anchor = times.finalizedAt || times.downloadedAt || first?.generatedAt || new Date().toISOString();
    const day = archiveDayKey(anchor) || today();
    return day.slice(0, 7);
  }

  function shiftArchiveMonth(monthKey, delta) {
    const [year, month] = monthKey.split('-').map(Number);
    const date = new Date(year, month - 1 + delta, 1);
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
  }

  function renderArchiveCalendar(entries) {
    let monthKey = archiveMonthOfCurrentSelection(entries);
    // V111 — FIXED FROZEN CALENDAR. The month is only moved automatically when
    // the Administrator has NOT chosen one themselves (for instance right after
    // typing in the archive search box). Clicking the arrows or the month/year
    // pickers now always lands on exactly the month asked for, empty or not.
    if (!archiveMonthUserChosen) {
      const byDayCheck = archiveEventsByDay(entries);
      const hasInMonth = [...byDayCheck.keys()].some((day) => day.startsWith(`${monthKey}-`));
      if (!hasInMonth && entries.length) {
        const first = entries[0];
        const times = archiveEventTimes(first);
        const anchor = times.finalizedAt || times.downloadedAt || first.generatedAt || '';
        const day = archiveDayKey(anchor);
        if (day) { monthKey = day.slice(0, 7); archiveSelectedDate = ''; }
      }
    }
    archiveCalendarMonth = monthKey;
    const [year, month] = monthKey.split('-').map(Number);
    const byDay = archiveEventsByDay(entries);
    const firstWeekday = new Date(year, month - 1, 1).getDay();
    const daysInMonth = new Date(year, month, 0).getDate();
    const todayKey = archiveDayKey(today());
    const weekdayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    // Which days in THIS month carry something?
    const monthPrefix = `${monthKey}-`;
    const monthDays = [...byDay.keys()].filter((day) => day.startsWith(monthPrefix)).sort();
    if (archiveSelectedDate && !archiveSelectedDate.startsWith(monthPrefix)) archiveSelectedDate = '';
    if (!archiveSelectedDate && monthDays.length) archiveSelectedDate = monthDays[monthDays.length - 1];

    const cells = [];
    for (let i = 0; i < firstWeekday; i += 1) cells.push('<div class="monthly-archive-cal-cell is-blank" aria-hidden="true"></div>');
    for (let dayNumber = 1; dayNumber <= daysInMonth; dayNumber += 1) {
      const pad = (n) => String(n).padStart(2, '0');
      const dayKey = `${monthKey}-${pad(dayNumber)}`;
      const items = byDay.get(dayKey) || [];
      const kinds = new Set(items.map((item) => item.kind));
      const classes = ['monthly-archive-cal-cell'];
      if (items.length) classes.push('has-event');
      if (dayKey === todayKey) classes.push('is-today');
      if (dayKey === archiveSelectedDate) classes.push('is-selected');
      const marks = [
        kinds.has('finalized') ? '<i class="monthly-archive-dot is-finalized" title="Finalize Report"></i>' : '',
        kinds.has('downloaded') ? '<i class="monthly-archive-dot is-downloaded" title="Download Monthly Report PDF"></i>' : '',
        kinds.has('generated') && !kinds.has('finalized') && !kinds.has('downloaded') ? '<i class="monthly-archive-dot is-generated" title="Archived"></i>' : ''
      ].join('');
      cells.push(`<button class="${classes.join(' ')}" type="button" data-monthly-archive-day="${dayKey}"${items.length ? '' : ' disabled'} aria-label="${safeText(dateLabel(dayKey))}${items.length ? `, ${items.length} record${items.length === 1 ? '' : 's'}` : ', no archived report'}">
        <span class="monthly-archive-cal-number">${dayNumber}</span>
        <span class="monthly-archive-dots">${marks}</span>
      </button>`);
    }

    const selectedItems = archiveSelectedDate ? (byDay.get(archiveSelectedDate) || []) : [];
    const detail = renderArchiveDayDetail(archiveSelectedDate, selectedItems);

    // V111 — month and year pickers, so any month can be reached at once.
    // Months that actually hold an archived report are marked with a dot.
    const monthsWithRecords = new Set([...byDay.keys()].map((day) => day.slice(0, 7)));
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const pad2 = (n) => String(n).padStart(2, '0');
    const monthOptions = monthNames.map((name, index) => {
      const value = pad2(index + 1);
      const has = monthsWithRecords.has(`${year}-${value}`);
      return `<option value="${value}" ${Number(month) === index + 1 ? 'selected' : ''}>${safeText(name)}${has ? ' •' : ''}</option>`;
    }).join('');
    const yearsWithRecords = [...monthsWithRecords].map((key) => Number(key.slice(0, 4)));
    const thisYear = Number(String(today()).slice(0, 4));
    const firstYear = Math.min(year, thisYear, ...(yearsWithRecords.length ? yearsWithRecords : [year])) - 2;
    const lastYear = Math.max(year, thisYear, ...(yearsWithRecords.length ? yearsWithRecords : [year])) + 2;
    let yearOptions = '';
    for (let y = firstYear; y <= lastYear; y += 1) {
      yearOptions += `<option value="${y}" ${y === year ? 'selected' : ''}>${y}</option>`;
    }
    const monthRecordCount = entries.filter((entry) => {
      const times = archiveEventTimes(entry);
      return [times.finalizedAt, times.downloadedAt, entry.generatedAt]
        .some((value) => archiveDayKey(value).startsWith(`${monthKey}-`));
    }).length;
    const monthSummary = monthRecordCount
      ? `${monthRecordCount} archived report${monthRecordCount === 1 ? '' : 's'} in ${monthLabel(monthKey)}`
      : `No archived report in ${monthLabel(monthKey)}`;

    return `<div class="monthly-archive-calendar">
      <div class="monthly-archive-cal-head">
        <div class="monthly-archive-cal-nav">
          <button class="button button-secondary monthly-archive-cal-btn" type="button" data-monthly-archive-month-step="-1" aria-label="Previous month">‹</button>
          <label class="monthly-archive-cal-picker"><span class="hidden">Month</span>
            <select data-monthly-archive-month-pick aria-label="Choose month">${monthOptions}</select>
          </label>
          <label class="monthly-archive-cal-picker"><span class="hidden">Year</span>
            <select data-monthly-archive-year-pick aria-label="Choose year">${yearOptions}</select>
          </label>
          <button class="button button-secondary monthly-archive-cal-btn" type="button" data-monthly-archive-month-step="1" aria-label="Next month">›</button>
          <button class="button button-secondary monthly-archive-cal-btn" type="button" data-monthly-archive-month-today="1">This month</button>
        </div>
        <div class="monthly-archive-cal-legend">
          <span><i class="monthly-archive-dot is-finalized"></i>Finalize Report</span>
          <span><i class="monthly-archive-dot is-downloaded"></i>Download Monthly Report PDF</span>
        </div>
      </div>
      <p class="monthly-archive-cal-summary">${safeText(monthSummary)}</p>
      <div class="monthly-archive-cal-grid">
        ${weekdayNames.map((name) => `<div class="monthly-archive-cal-weekday">${name}</div>`).join('')}
        ${cells.join('')}
      </div>
      ${monthRecordCount ? '' : `<p class="monthly-archive-cal-empty">Nothing was finalized or downloaded in ${safeText(monthLabel(monthKey))}. Use the arrows or the month and year lists above to move to another month.</p>`}
      ${detail}
    </div>`;
  }

  function renderArchiveDayDetail(dayKey, items) {
    if (!dayKey) {
      return '<div class="monthly-archive-day-detail is-empty"><p>Select a highlighted date to see the archived Monthly Report, its file details, and a preview of the document.</p></div>';
    }
    if (!items.length) {
      return `<div class="monthly-archive-day-detail is-empty"><p>No Monthly Report was finalized or downloaded on ${safeText(dateLabel(dayKey))}.</p></div>`;
    }
    // One block per archive entry involved on this date.
    const grouped = new Map();
    items.forEach((item) => {
      const key = item.entry.id;
      if (!grouped.has(key)) grouped.set(key, { entry: item.entry, kinds: new Set(), times: [] });
      const bucket = grouped.get(key);
      bucket.kinds.add(item.kind);
      bucket.times.push(item.at);
    });
    const cards = [...grouped.values()].map(({ entry }) => {
      const times = archiveEventTimes(entry);
      const snapshot = entry.snapshot || {};
      const counts = snapshot.comparativeCounts || {};
      const report = snapshot.report || {};
      const preview = renderArchiveDocumentPreview(entry);
      return `<article class="monthly-archive-day-card ${entry.locked ? 'is-locked' : 'is-open'}">
        <header class="monthly-archive-day-card-head">
          <div>
            <strong>${safeText(monthLabel(entry.month))} — ${safeText(entry.semester || 'Semester not recorded')}</strong>
            <small>${safeText(entry.academicYear || 'Academic year not recorded')} • Revision ${safeText(entry.revision || 0)}</small>
          </div>
          <span class="badge ${entry.locked ? 'badge-green' : 'badge-gold'}">${entry.locked ? 'Locked Final Output' : 'Cross-checking'}</span>
        </header>
        <dl class="monthly-archive-times">
          <div class="monthly-archive-time is-finalized"><dt>Finalize Report</dt><dd>${safeText(archiveStampLabel(times.finalizedAt))}</dd></div>
          <div class="monthly-archive-time is-downloaded"><dt>Download Monthly Report PDF</dt><dd>${safeText(archiveStampLabel(times.downloadedAt))}</dd></div>
        </dl>
        <dl class="monthly-archive-file-info">
          <div><dt>Report month</dt><dd>${safeText(monthLabel(entry.month))}</dd></div>
          <div><dt>Generated by</dt><dd>${safeText(entry.generatedBy || 'Authorized user')}</dd></div>
          <div><dt>Source</dt><dd>${safeText(entry.source || 'Generated PDF')}</dd></div>
          <div><dt>As of date</dt><dd>${safeText(report.asOfDate ? dateLabel(report.asOfDate, { short: true }) : '—')}</dd></div>
          <div><dt>Prepared by</dt><dd>${safeText(report.preparedBy || '—')}</dd></div>
          <div><dt>Noted by</dt><dd>${safeText(report.notedBy || '—')}</dd></div>
          <div><dt>Total complement</dt><dd>${safeText(counts.total ?? 0)}</dd></div>
          <div><dt>Officers / Members / Trainees</dt><dd>${safeText(counts.officer ?? 0)} / ${safeText(counts.member ?? 0)} / ${safeText(counts.trainee ?? 0)}</dd></div>
          <div><dt>Members on leave</dt><dd>${safeText((report.loaRows || []).length)}</dd></div>
          <div><dt>On-the-job training</dt><dd>${safeText((report.ojtRows || []).length)}</dd></div>
        </dl>
        <div class="monthly-archive-day-actions">
          <button class="button button-primary" type="button" data-monthly-archive-preview="${safeText(entry.id)}">Preview Document</button>
          <button class="button button-secondary" type="button" data-monthly-archive-download="${safeText(entry.id)}">Download Archived PDF</button>
          <button class="button button-secondary" type="button" data-monthly-archive-open="${safeText(entry.id)}">Open Source Month</button>
          ${canControlArchive() ? `<button class="button button-secondary" type="button" data-monthly-archive-lock="${safeText(entry.id)}">${entry.locked ? 'Unlock Archive' : 'Lock Final Output'}</button>
          <button class="button button-danger" type="button" data-monthly-archive-delete="${safeText(entry.id)}">Delete Archive</button>` : ''}
        </div>
        ${preview}
      </article>`;
    }).join('');
    return `<div class="monthly-archive-day-detail">
      <h4>${safeText(dateLabel(dayKey))}</h4>
      ${cards}
    </div>`;
  }

  // A readable preview of the archived document, built from its own frozen
  // snapshot. It never touches the live report data.
  function renderArchiveDocumentPreview(entry) {
    const open = archiveSelectedId === entry.id;
    const snapshot = entry.snapshot || {};
    const report = snapshot.report || {};
    const counts = snapshot.comparativeCounts || {};
    const roster = Array.isArray(snapshot.roster) ? snapshot.roster : [];
    const civil = snapshot.civilStatusByMember || {};
    const loa = Array.isArray(report.loaRows) ? report.loaRows : [];
    const ojt = Array.isArray(report.ojtRows) ? report.ojtRows : [];
    const nameOf = (row) => {
      const member = roster.find((item) => item.id === row.memberId);
      return member?.fullName || row.name || '—';
    };
    const loaLine = (row) => `${nameOf(row)}${row.purpose ? ` — ${row.purpose}` : ''}${row.until ? ` (until ${row.until})` : ''}`;
    return `<div class="monthly-archive-preview ${open ? 'is-open' : ''}" data-monthly-archive-preview-pane="${safeText(entry.id)}">
      <div class="monthly-archive-preview-paper">
        <p class="monthly-archive-preview-eyebrow">De La Salle – College of Saint Benilde</p>
        <h5>${safeText(monthLabel(entry.month))} Monthly Report</h5>
        <p class="monthly-archive-preview-sub">${safeText(entry.semester || '—')} • ${safeText(entry.academicYear || '—')}</p>
        <table class="monthly-archive-preview-table">
          <tbody>
            <tr><th>As of</th><td>${safeText(report.asOfDate ? dateLabel(report.asOfDate, { short: true }) : '—')}</td></tr>
            <tr><th>Prepared by</th><td>${safeText(report.preparedBy || '—')}${report.preparedTitle ? `, ${safeText(report.preparedTitle)}` : ''}</td></tr>
            <tr><th>Noted by</th><td>${safeText(report.notedBy || '—')}${report.notedTitle ? `, ${safeText(report.notedTitle)}` : ''}</td></tr>
            <tr><th>Total manpower complement</th><td>${safeText(counts.total ?? 0)}</td></tr>
            <tr><th>Officers / Members / Trainees</th><td>${safeText(counts.officer ?? 0)} / ${safeText(counts.member ?? 0)} / ${safeText(counts.trainee ?? 0)}</td></tr>
            <tr><th>Members on leave</th><td>${loa.length ? safeText(loa.map(loaLine).join('; ')) : 'None recorded'}</td></tr>
            <tr><th>On-the-job training</th><td>${ojt.length ? safeText(ojt.map(nameOf).join('; ')) : 'None recorded'}</td></tr>
            <tr><th>Civil status entries</th><td>${safeText(Object.values(civil).filter(Boolean).length)}</td></tr>
          </tbody>
        </table>
        <p class="monthly-archive-preview-foot">Archived copy • Revision ${safeText(entry.revision || 0)} • ${safeText(entry.source || 'Generated PDF')}</p>
      </div>
    </div>`;
  }

  function renderArchive() {
    const container = el('monthlyReportArchiveList');
    if (!container) return;
    const rows = archiveEntries();
    const count = el('monthlyReportArchiveCount');
    if (count) count.textContent = `${rows.length} archived output${rows.length === 1 ? '' : 's'}`;
    // V110 — Generated Report History is now a calendar instead of a list.
    // The archived records themselves are untouched; only the way they are shown
    // has changed. Search and the status filter still apply exactly as before.
    if (!rows.length) {
      container.innerHTML = '<div class="monthly-archive-empty"><span>ARCHIVE</span><strong>No generated Monthly Reports are archived yet.</strong><p>Each PDF download and report finalization will appear on the calendar here.</p></div>';
      return;
    }
    container.innerHTML = renderArchiveCalendar(rows);
  }

  function archiveById(id) {
    return (state.archives || []).find((entry) => String(entry.id) === String(id)) || null;
  }

  async function downloadArchivedPdf(id) {
    const entry = archiveById(id);
    if (!entry?.snapshot?.report) return toast('The archived report snapshot is unavailable.', true);
    const previousContext = pdfContext;
    try {
      status('Rebuilding archived PDF from its frozen snapshot…', 'working');
      pdfContext = cloneValue(entry.snapshot);
      const bytes = await buildPdfBytes();
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `LSO_Archived_Monthly_Report_${entry.month}_${String(entry.generatedAt || '').replace(/[:.]/g, '-')}.pdf`;
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1200);
      status('Archived Monthly Report PDF downloaded.', 'saved');
      logActivity('Downloaded archived Monthly Report', `${monthLabel(entry.month)} • ${entry.generatedAt}`);
    } catch (error) {
      status(error.message || 'Unable to rebuild the archived PDF.', 'error');
      toast(error.message || 'Unable to rebuild the archived PDF.', true);
    } finally {
      pdfContext = previousContext;
    }
  }

  function toggleArchiveLock(id) {
    if (!canControlArchive()) return toast('Administrator finalization access is required to lock or unlock an archive.', true);
    const entry = archiveById(id); if (!entry) return;
    const action = entry.locked ? 'unlock' : 'lock as the final output';
    if (!window.confirm(`Are you sure you want to ${action} this archived report?`)) return;
    entry.locked = !entry.locked;
    entry.lockedAt = entry.locked ? new Date().toISOString() : '';
    entry.lockedBy = entry.locked ? archiveActor() : '';
    saveArchiveState(entry.locked ? 'Archived report locked as final output.' : 'Archived report unlocked for controlled review.');
    renderArchive();
  }

  function deleteArchive(id) {
    if (!canControlArchive()) return toast('Administrator finalization access is required to delete an archive.', true);
    const entry = archiveById(id); if (!entry) return;
    const stateLabel = entry.locked ? 'locked final output' : 'cross-checking archive';
    const warning = entry.locked
      ? 'This is a locked or finalized archived report. Deleting it permanently removes the frozen archive copy, but does not delete the live Monthly Report source data.'
      : 'Deleting this archive permanently removes its frozen cross-checking copy, but does not delete the live Monthly Report source data.';
    if (!window.confirm(`${warning}

Continue deleting ${monthLabel(entry.month)}?`)) return;
    const reason = window.prompt(`Enter the reason for deleting this ${stateLabel}:`);
    if (reason === null) return;
    if (reason.trim().length < 3) return toast('A clear deletion reason is required.', true);
    state.archives = (state.archives || []).filter((item) => String(item.id) !== String(id));
    saveArchiveState('Archived report deleted.');
    logActivity('Deleted Monthly Report archive', `${monthLabel(entry.month)} • ${stateLabel} • ${reason.trim()}`);
    renderArchive();
    toast('Monthly Report archive deleted. The live source report was not changed.');
  }

  function openArchiveSource(id) {
    const entry = archiveById(id); if (!entry) return;
    activeTab = 'setup';
    handleMonthChange(entry.month);
    renderTabs();
    el('monthlyReportWorkflowPanel')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  async function previewPdf() {
    try {
      status('Generating PDF preview…', 'working');
      const bytes = await buildPdfBytes();
      clearPreview();
      previewUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      const frame = el('monthlyReportPreviewFrame');
      frame.src = `${previewUrl}#view=FitH&toolbar=1`;
      frame.classList.remove('hidden');
      el('monthlyReportPreviewPlaceholder')?.classList.add('hidden');
      status('PDF preview generated.', 'saved');
      activeTab = 'preview';
      renderTabs();
    } catch (error) {
      status(error.message || 'Unable to generate the PDF preview.', 'error');
      toast(error.message || 'Unable to generate the PDF preview.', true);
    }
  }

  async function downloadPdf() {
    try {
      status('Building the official PDF report…', 'working');
      if (canModify()) {
        updateReportFromFields();
        saveState({ quiet: true });
      }
      const bytes = await buildPdfBytes();
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `LSO_Overall_Monthly_Report_${activeReportKey}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1200);
      archiveCurrentReport('PDF download');
      logActivity('Downloaded Overall Monthly Report', `${monthLabel(activeReportKey)} • ${comparativeCounts().total} comparative manpower complement`);
      status('Official Monthly Report PDF downloaded.', 'saved');
      toast('Overall Monthly Report PDF downloaded.');
    } catch (error) {
      status(error.message || 'Unable to download the PDF report.', 'error');
      toast(error.message || 'Unable to download the PDF report.', true);
    }
  }

  function wireEvents() {
    qsa('[data-monthly-tab]').forEach((button) => button.addEventListener('click', () => {
      activeTab = button.dataset.monthlyTab;
      renderTabs();
    }));

    el('monthlyReportMonth')?.addEventListener('change', (event) => handleMonthChange(event.target.value));
    ['monthlyReportDate', 'monthlyReportSemester', 'monthlyReportAcademicYear', 'monthlyReportPreparedBy', 'monthlyReportPreparedTitle', 'monthlyReportNotedBy', 'monthlyReportNotedTitle']
      .forEach((id) => el(id)?.addEventListener('input', () => {
        // V110 — remember that the USER changed this box, so clearing it on
        // purpose is honoured, and a background refresh cannot wipe their typing.
        monthlyEditedFields.add(id);
        monthlyDirtyFields.add(id);
        // V110 — an empty box only counts as "the user wants this erased" when
        // the user themself just emptied it.
        if (String(el(id)?.value || '').trim() === '') monthlyClearedByUser.add(id);
        else monthlyClearedByUser.delete(id);
        updateReportFromFields();
        queueSave();
        if (['monthlyReportSemester', 'monthlyReportAcademicYear'].includes(id)) renderTraineeFile();
      }));

    el('monthlyReportSaveButton')?.addEventListener('click', () => { updateReportFromFields(); saveState(); });
    el('monthlyReportPreviewButton')?.addEventListener('click', previewPdf);
    el('monthlyReportDownloadButton')?.addEventListener('click', downloadPdf);
    // V111 — searching or filtering may jump the calendar to the month it found.
    el('monthlyArchiveSearch')?.addEventListener('input', () => { archiveMonthUserChosen = false; archiveSelectedDate = ''; renderArchive(); });
    el('monthlyArchiveStatusFilter')?.addEventListener('change', () => { archiveMonthUserChosen = false; archiveSelectedDate = ''; renderArchive(); });
    el('monthlyManpowerSearch')?.addEventListener('input', renderManpowerRoster);
    el('monthlyFillBlankSingle')?.addEventListener('click', fillBlankCivilAsSingle);
    el('monthlyCivilFillAll')?.addEventListener('click', fillBlankCivilWithValue);
    el('monthlyCivilFillValue')?.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); fillBlankCivilWithValue(); } });
    el('monthlySyncLoa')?.addEventListener('click', syncLoaRows);
    el('monthlyAddLoa')?.addEventListener('click', () => addRow('loa'));
    el('monthlyAddOjt')?.addEventListener('click', () => addRow('ojt'));
    el('monthlySyncTrainees')?.addEventListener('click', syncCurrentTrainees);
    // V111 — Original Entry Date "Add to All" for Table 5.
    el('monthlyEntryDateFillAll')?.addEventListener('click', fillBlankEntryDates);
    el('monthlyAddTrainee')?.addEventListener('click', () => addRow('trainee'));
    el('monthlyAddQuitted')?.addEventListener('click', () => addRow('quitted'));
    el('monthlyAddRemaining')?.addEventListener('click', () => addRow('remaining'));
    el('monthlyRemainingMode')?.addEventListener('change', (event) => {
      if (!canModify()) return renderRemaining();
      currentReport().remainingMode = event.target.value;
      saveState({ quiet: true });
      renderRemaining();
    });

    document.addEventListener('change', (event) => {
      const target = event.target;
      if (target.matches('[data-monthly-civil-member]')) {
        if (!canModify()) return renderManpowerRoster();
        state.civilStatusByMember[target.dataset.monthlyCivilMember] = target.value;
        queueSave();
        return;
      }
      updateDynamicRow(target, 'change');
    });
    document.addEventListener('input', (event) => updateDynamicRow(event.target, 'input'));

    // V111 — month and year pickers in the Report Archive calendar.
    document.addEventListener('change', (event) => {
      const picker = event.target;
      if (!picker.matches?.('[data-monthly-archive-month-pick], [data-monthly-archive-year-pick]')) return;
      const shown = archiveMonthOfCurrentSelection(archiveEntries()).split('-');
      const pad2 = (n) => String(n).padStart(2, '0');
      // V111 — never build a broken month key from an empty or unexpected value.
      const pickedYear = Number(picker.value);
      const pickedMonth = Number(picker.value);
      const year = picker.matches('[data-monthly-archive-year-pick]')
        ? (Number.isFinite(pickedYear) && pickedYear >= 1900 && pickedYear <= 2999 ? String(pickedYear) : shown[0])
        : shown[0];
      const month = picker.matches('[data-monthly-archive-month-pick]')
        ? (Number.isFinite(pickedMonth) && pickedMonth >= 1 && pickedMonth <= 12 ? pad2(pickedMonth) : shown[1])
        : shown[1];
      archiveCalendarMonth = `${year}-${month}`;
      archiveSelectedDate = '';
      archiveSelectedId = '';
      archiveMonthUserChosen = true;
      renderArchive();
    });

    document.addEventListener('click', (event) => {
      const target = event.target.closest('button');
      if (!target) return;
      if (target.dataset.monthlyDeleteLoa) removeRow('loa', target.dataset.monthlyDeleteLoa);
      if (target.dataset.monthlyDeleteOjt) removeRow('ojt', target.dataset.monthlyDeleteOjt);
      if (target.dataset.monthlyDeleteTrainee) removeRow('trainee', target.dataset.monthlyDeleteTrainee);
      if (target.dataset.monthlyDeleteQuitted) removeRow('quitted', target.dataset.monthlyDeleteQuitted);
      if (target.dataset.monthlyDeleteRemaining) removeRow('remaining', target.dataset.monthlyDeleteRemaining);
      if (target.dataset.monthlyArchiveDownload) downloadArchivedPdf(target.dataset.monthlyArchiveDownload);
      if (target.dataset.monthlyArchiveOpen) openArchiveSource(target.dataset.monthlyArchiveOpen);
      if (target.dataset.monthlyArchiveLock) toggleArchiveLock(target.dataset.monthlyArchiveLock);
      if (target.dataset.monthlyArchiveDelete) deleteArchive(target.dataset.monthlyArchiveDelete);
      // V110 — Report Archive calendar controls.
      if (target.dataset.monthlyArchiveDay) {
        archiveSelectedDate = target.dataset.monthlyArchiveDay;
        archiveSelectedId = '';
        archiveMonthUserChosen = true;   // stay on the month the Administrator is looking at
        renderArchive();
        return;
      }
      // V111 — the arrows always move exactly one month and stay there, even if
      // that month has no archived report. This is what un-freezes the calendar.
      if (target.dataset.monthlyArchiveMonthStep) {
        const current = archiveMonthOfCurrentSelection(archiveEntries());
        archiveCalendarMonth = shiftArchiveMonth(current, Number(target.dataset.monthlyArchiveMonthStep));
        archiveSelectedDate = '';
        archiveSelectedId = '';
        archiveMonthUserChosen = true;
        renderArchive();
        return;
      }
      if (target.dataset.monthlyArchiveMonthToday) {
        archiveCalendarMonth = String(today()).slice(0, 7);
        archiveSelectedDate = '';
        archiveSelectedId = '';
        archiveMonthUserChosen = true;
        renderArchive();
        return;
      }
      if (target.dataset.monthlyArchivePreview) {
        const id = target.dataset.monthlyArchivePreview;
        archiveSelectedId = archiveSelectedId === id ? '' : id;
        renderArchive();
        return;
      }
    });

    document.querySelector('[data-view="monthlyReportView"]')?.addEventListener('click', () => window.LSORuntimeStability?.schedule?.('monthly-report', renderAll, 80, { viewId: 'monthlyReportView', force: true }));
    window.addEventListener('lso:members-changed', () => window.LSORuntimeStability?.schedule?.('monthly-report', renderAll, 100, { viewId: 'monthlyReportView' }));
    window.addEventListener('lso:cloud-state-changed', (event) => {
      if (event.detail?.key && event.detail.key !== STORAGE_KEY && event.detail.key !== 'lso_member_database_v1') return;
      const source = String(event.detail?.source || '');
      const isOwnMonthlySave = event.detail?.key === STORAGE_KEY && (source === 'cloud-save' || Date.now() - lastLocalSaveAt < 2500);
      if (isOwnMonthlySave) return;
      if (monthlyEditorFocused()) {
        pendingRemoteRefresh = true;
        return;
      }
      state = loadState();
      window.LSORuntimeStability?.schedule?.('monthly-report', renderAll, 100, { viewId: 'monthlyReportView' });
    });
    document.addEventListener('focusout', (event) => {
      if (!event.target.closest?.('#monthlyReportView')) return;
      applyDeferredSharedRefresh();
    });
    window.addEventListener('lso:auth-changed', () => window.LSORuntimeStability?.schedule?.('monthly-report', renderAll, 100, { viewId: 'monthlyReportView' }));

    // V97: when the Administrator enters another semester, the Monthly Report
    // must show only THAT semester's report. Previously it kept displaying the
    // report from the semester you came from.
    //
    // Only the on-screen view changes. Reports saved in other semesters stay in
    // storage untouched and reappear when you return to them.
    const onSemesterChanged = () => {
      // Do not yank the page out from under someone who is mid-sentence.
      if (monthlyEditorFocused()) { pendingRemoteRefresh = true; return; }
      state = loadState();
      const scope = globalSemesterScope();
      try { clearPreview(); } catch (e) { /* preview is cosmetic */ }
      try { renderTabs(); } catch (e) { /* tabs may not be mounted yet */ }
      renderAll();
      if (scope) {
        status(`Viewing ${monthLabel(activeReportReportMonth())} report for ${scope.semester}${scope.academicYear ? ` • A.Y. ${scope.academicYear}` : ''}.`, '');
      }
    };
    window.addEventListener('lso:semester-changed', () => window.setTimeout(onSemesterChanged, 120));
    window.addEventListener('lso:active-semester-loaded', () => window.setTimeout(onSemesterChanged, 120));
  }

  function activeReportReportMonth() {
    return String(activeReportKey || '').split('|')[0] || currentMonthKey();
  }

  function initialize() {
    const monthInput = el('monthlyReportMonth');
    if (!monthInput) return;
    activeReportKey = monthInput.value || currentMonthKey();
    currentReport().month = activeReportKey;
    backfillFinalizedReportArchives();
    renderAll();
    wireEvents();
    status(`Viewing ${monthLabel(activeReportKey)} report draft.`, '');
  }

  window.LSOMonthlyReport = {
    refresh() { state = loadState(); renderAll(); },
    preview: previewPdf,
    download: downloadPdf,
    getState: () => JSON.parse(JSON.stringify(state)),
    getCurrentReport: () => JSON.parse(JSON.stringify(currentReport())),
    getActiveReportKey: () => activeReportKey,
    openReport: (key, tab = 'setup') => {
      const normalizedKey = /^\d{4}-\d{2}$/.test(String(key || '')) ? String(key) : currentMonthKey();
      activeTab = ['setup', 'manpower', 'status', 'trainees', 'preview', 'archive'].includes(tab) ? tab : 'setup';
      handleMonthChange(normalizedKey);
      renderTabs();
      return true;
    },
    isFinalized: () => currentReport().workflowStatus === 'Finalized',
    _buildPdfBytes: buildPdfBytes,
    archiveCurrent: archiveCurrentReport,
    renderArchive,
    getArchives: () => cloneValue(state.archives || [])
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, { once: true });
  else initialize();
})();
