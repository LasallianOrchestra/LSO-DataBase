/**
 * Members Directory Print v3 - Standard LSO A4 Print with Individual Selection
 * ----------------------------------------------------------------------------
 * Prints members' information for the active directory stage
 * (Membership Period, Probationary Period, Trainee Period) as indicated
 * in system management.
 *
 * v3: the Print Directory now uses the SAME standard print preview as every
 * other printable document in the app (member record, attendance reports,
 * duty hours reports, certification — see branding-print-fullbleed-v31.js):
 *   - LSOBrand.printCss        → A4 portrait @page + shared heading/table look
 *   - LSOBrand.printHeader     → the official .lso-document-heading block
 *   - LSOBrand.printRuntimeScript → paginates content onto full-bleed official
 *     LSO template sheets (210 × 297 mm, safe area 12/12/48/30 mm), then
 *     calls window.print()
 * Content blocks are emitted flat (record heads + one table per section as
 * direct body children) so the standard paginator can split long tables
 * across pages without clipping.
 *
 * v2 upgrades retained:
 * - Individual member selection via checkbox column in the directory table
 * - Per-row print button (print a single member's official record)
 * - Selection modal: choose exactly which filtered members to print
 * - Respects current filters and active tab; selection refines the scope
 *
 * Dependencies: LSOBrand (standard print), LSOApp.getMembers()
 */

(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // Paper: the app-wide standard format (A4 portrait, official template sheets)
  // ---------------------------------------------------------------------------
  const PAPER_LABEL = 'A4 Portrait (210 × 297 mm)';

  const STAGE_IDS = {
    'Membership Period': 'memberListMode',
    'Probationary Period': 'probationaryTab',
    'Trainee Period': 'traineeTab'
  };

  const FIELD_DEFINITIONS = [
    // Personal Information
    { section: 'Personal Information', label: 'Full Name', key: 'fullName' },
    { section: 'Personal Information', label: 'Membership ID', key: 'membershipId' },
    { section: 'Personal Information', label: 'Student Number', key: 'studentNumber' },
    { section: 'Personal Information', label: 'Age', key: 'age' },
    { section: 'Personal Information', label: 'Birthdate', key: 'birthdate', type: 'date' },
    { section: 'Personal Information', label: 'Sex', key: 'sex' },
    { section: 'Personal Information', label: 'Home Address', key: 'homeAddress', full: true },
    { section: 'Personal Information', label: 'DLSUD Outlook', key: 'outlook' },
    // Academic
    { section: 'Academic Information', label: 'College', key: 'college' },
    { section: 'Academic Information', label: 'Course', key: 'course' },
    { section: 'Academic Information', label: 'Year Level', key: 'yearLevel' },
    { section: 'Academic Information', label: 'Section', key: 'section' },
    { section: 'Academic Information', label: 'CYS', key: 'cys' },
    { section: 'Academic Information', label: 'Academic Status', key: 'academicStatus' },
    // Organization
    { section: 'Organization Information', label: 'Position in Organization', key: 'organizationPosition' },
    { section: 'Organization Information', label: 'Specific Organization Role', key: 'organizationRole' },
    { section: 'Organization Information', label: 'Member Status', key: 'memberStatus' },
    { section: 'Organization Information', label: 'Membership Stage', key: 'membershipStage' },
    { section: 'Organization Information', label: 'Current Period Group', key: 'periodGroup' },
    { section: 'Organization Information', label: 'Stage Notes', key: 'stageNotes', full: true },
    { section: 'Organization Information', label: 'Orchestra Section', key: 'orchestraSection' },
    { section: 'Organization Information', label: 'Primary Instrument', key: 'primaryInstrument' },
    // Timeline / Record Management
    { section: 'Membership Timeline', label: 'Trainee Period Start', key: 'traineeStartDate', type: 'date' },
    { section: 'Membership Timeline', label: 'Probationary Period Start', key: 'probationaryStartDate', type: 'date' },
    { section: 'Membership Timeline', label: 'Probationary Skipped', key: 'probationarySkipped', type: 'boolean' },
    { section: 'Membership Timeline', label: 'Membership Period Start', key: 'regularMemberDate', type: 'date' },
    { section: 'Membership Timeline', label: 'Date Registered', key: 'dateRegistered', type: 'date' },
    { section: 'Membership Timeline', label: 'Last Profile Review', key: 'lastProfileReview', type: 'date' },
    { section: 'Membership Timeline', label: 'Review Status', key: 'reviewStatus' },
    { section: 'Membership Timeline', label: 'Record Quality', key: 'recordQuality', type: 'percent' },
    { section: 'Record Notes', label: 'Remarks / Notes', key: 'remarks', full: true }
  ];

  const SECTION_ORDER = ['Personal Information', 'Academic Information', 'Organization Information', 'Membership Timeline', 'Record Notes'];
  const SECTION_NUMBERS = {
    'Personal Information': '01',
    'Academic Information': '02',
    'Organization Information': '03',
    'Membership Timeline': '04',
    'Record Notes': '05'
  };

  // ---------------------------------------------------------------------------
  // Selection state (individual member selection for printing)
  // ---------------------------------------------------------------------------
  const selectedIds = new Set();
  let activeStage = 'Membership Period';
  let decorating = false;

  function el(id) { return document.getElementById(id); }

  function inches(value) {
    return `${Number(value).toFixed(2)}in`;
  }

  function safeText(value) {
    return String(value ?? '').replace(/[&<>'"]/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[c]));
  }

  function toDateLabel(value) {
    if (!value) return '—';
    const d = new Date(`${value}T00:00:00`);
    if (Number.isNaN(d.getTime())) return String(value);
    try {
      return new Intl.DateTimeFormat('en-PH', { year: 'numeric', month: 'short', day: 'numeric' }).format(d);
    } catch { return String(value); }
  }

  function todayISO() {
    try {
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
      const vals = Object.fromEntries(parts.map(p => [p.type, p.value]));
      return `${vals.year}-${vals.month}-${vals.day}`;
    } catch {
      const d = new Date();
      return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    }
  }

  function currentAccount() {
    return window.LSOAuth?.getActiveAccount?.() || window.LSOCurrentAccount || null;
  }

  function getMembers() {
    return window.LSOApp?.getMembers?.() || [];
  }

  function getMemberById(id) {
    if (window.LSOApp?.getMemberById) {
      try { return window.LSOApp.getMemberById(id); } catch { /* fall through */ }
    }
    return getMembers().find(m => String(m.id) === String(id)) || null;
  }

  function getCurrentStage() {
    // Check active segmented button
    for (const [stage, id] of Object.entries(STAGE_IDS)) {
      const btn = el(id);
      if (btn && btn.classList.contains('active')) return stage;
    }
    // Fallback to periodGroupFilter
    const filter = el('periodGroupFilter');
    if (filter && filter.value) return filter.value;
    return 'Membership Period';
  }

  function getFilteredMembersForPrint() {
    const all = getMembers();
    const stage = getCurrentStage();
    const search = (el('memberSearch')?.value || '').trim().toLowerCase();
    const status = el('statusFilter')?.value || '';
    const section = el('sectionFilter')?.value || '';
    const position = el('positionFilter')?.value || '';

    return all.filter(member => {
      const haystack = [
        member.membershipId, member.fullName, member.studentNumber, member.outlook,
        member.primaryInstrument, member.organizationRole, member.course,
        member.cys, member.membershipStage, member.periodGroup, member.college,
        member.yearLevel, member.section
      ].join(' ').toLowerCase();

      return member.periodGroup === stage &&
        (!search || haystack.includes(search)) &&
        (!status || member.memberStatus === status) &&
        (!section || member.orchestraSection === section) &&
        (!position || member.organizationPosition === position);
    }).sort((a, b) => String(a.fullName || '').localeCompare(String(b.fullName || '')));
  }

  function getSelectedFilteredMembers() {
    return getFilteredMembersForPrint().filter(m => selectedIds.has(String(m.id)));
  }

  function formatFieldValue(member, def) {
    const raw = member[def.key];
    if (def.type === 'date') {
      if (def.key === 'probationaryStartDate' && member.probationarySkipped) return 'Skipped';
      return raw ? toDateLabel(raw) : '—';
    }
    if (def.type === 'boolean') {
      return raw ? 'Yes' : 'No';
    }
    if (def.type === 'percent') {
      return raw != null && raw !== '' ? `${raw}%` : '—';
    }
    if (raw == null || raw === '') return '—';
    return String(raw);
  }

  function getInitials(name) {
    return String(name || 'M').trim().split(/\s+/).slice(0, 2).map(p => p[0]).join('').toUpperCase() || 'M';
  }

  function memberAvatarHtml(member) {
    const photo = member.profilePhoto || member.photo || '';
    if (photo && (String(photo).startsWith('data:') || String(photo).startsWith('http') || String(photo).length > 100)) {
      const src = String(photo).startsWith('data:') ? photo : `data:image/jpeg;base64,${photo}`;
      return `<div class="mp-avatar has-photo"><img src="${safeText(src)}" alt="${safeText(member.fullName)}" /></div>`;
    }
    return `<div class="mp-avatar">${safeText(getInitials(member.fullName))}</div>`;
  }

  function stageBadgeClass(periodGroup) {
    return periodGroup === 'Membership Period' ? 'badge-green' :
      periodGroup === 'Probationary Period' ? 'badge-gold' : 'badge-blue';
  }

  // ---------------------------------------------------------------------------
  // Professional bordered tables (print document)
  // ---------------------------------------------------------------------------

  // Record head + one table per section, emitted as FLAT direct body children so the
  // standard paginator (LSOBrand.printRuntimeScript) can split long tables across
  // pages. A single tall wrapper article would be clipped by the page safe area.
  function generateRecordHead(member, index) {
    const quality = member.recordQuality != null ? `${member.recordQuality}%` : '—';
    return `<header class="mp-record-head">
      <div class="mp-record-identity">
        ${memberAvatarHtml(member)}
        <div class="mp-record-title">
          <h2>${safeText(member.fullName || 'Unnamed Member')}</h2>
          <p>${safeText(member.membershipId || 'No Membership ID')} • ${safeText(member.studentNumber || 'No Student No.')} • ${safeText(member.orchestraSection || 'No Section')} • ${safeText(member.primaryInstrument || 'No Instrument')}</p>
          <div class="mp-badges">
            <span class="mp-badge ${stageBadgeClass(member.periodGroup)}">${safeText(member.periodGroup || '')}</span>
            <span class="mp-badge badge-gray">${safeText(member.memberStatus || 'No Status')}</span>
            <span class="mp-badge badge-gray">Quality: ${safeText(quality)}</span>
            <span class="mp-badge badge-gray">${safeText(member.organizationPosition || '')}${member.organizationRole ? ' • ' + safeText(member.organizationRole) : ''}</span>
          </div>
        </div>
      </div>
      <div class="mp-card-index">#${String(index + 1).padStart(3, '0')}</div>
    </header>`;
  }

  function generateDetailTables(member) {
    const sections = {};
    FIELD_DEFINITIONS.forEach(def => {
      if (!sections[def.section]) sections[def.section] = [];
      sections[def.section].push(def);
    });

    return SECTION_ORDER.map(sectionName => {
      const fields = sections[sectionName];
      if (!fields) return '';
      const rowsHtml = fields.map(def => {
        const value = formatFieldValue(member, def);
        return `<tr><th scope="row">${safeText(def.label)}</th><td>${safeText(value)}</td></tr>`;
      }).join('');

      return `<table class="mp-detail-table">
        <thead><tr><th colspan="2"><span class="mp-sec-no">${SECTION_NUMBERS[sectionName] || ''}</span>${safeText(sectionName)}</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>`;
    }).filter(Boolean);
  }

  function generateSummaryHeading(members, stage) {
    return `<div class="section-title"><h2>Directory Summary • ${safeText(stage)} • ${members.length} record${members.length === 1 ? '' : 's'}</h2></div>`;
  }

  function generateSummaryTable(members) {
    const rows = members.map((m, i) => `<tr>
      <td class="c-index">${i + 1}</td>
      <td><strong>${safeText(m.fullName)}</strong><small>${safeText(m.membershipId || '')} • ${safeText(m.studentNumber || '')}</small></td>
      <td>${safeText(m.orchestraSection || '—')}<small>${safeText(m.primaryInstrument || '')}</small></td>
      <td>${safeText(m.course || m.college || '—')}<small>${safeText(m.yearLevel || '')} ${safeText(m.section || '')}</small></td>
      <td>${safeText(m.organizationPosition || '—')}<small>${safeText(m.organizationRole || '')}</small></td>
      <td>${safeText(m.memberStatus || '—')}</td>
      <td class="c-index">${safeText(m.recordQuality != null ? m.recordQuality + '%' : '—')}</td>
    </tr>`).join('');

    // Bare top-level table (no wrapper section) so the standard paginator can split it.
    return `<table class="mp-table">
      <thead><tr><th>#</th><th>Member / IDs</th><th>Section / Instrument</th><th>Program / Year</th><th>Organization</th><th>Status</th><th>Quality</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="7">No records to display.</td></tr>'}</tbody>
    </table>`;
  }

  function printCss() {
    // The app-wide standard print styles first (A4 portrait @page, official template
    // sheets, shared heading/table look — see branding-print-fullbleed-v31.js), then
    // directory-only content styles. Structure and identity only: the standard owns
    // page geometry, the document heading, and table chrome.
    const standard = window.LSOBrand?.printCss || '@page{size:A4 portrait;margin:0}';
    return `${standard}
      /* Directory-only content styles (keep in sync: members-directory-print-preview.html) */
      .mp-record-head{display:flex!important;justify-content:space-between;align-items:flex-start;gap:3mm;padding:2.6mm 3.5mm;margin:5mm 0 0;border:.4mm solid #45665a!important;border-top:1.1mm solid #0b3d2e!important;border-bottom:.65mm solid #c7a547!important;background:linear-gradient(180deg,#f7fbf9 0%,#fff 100%)!important;break-inside:avoid;page-break-inside:avoid}
      .mp-record-identity{display:flex;gap:3mm;align-items:flex-start;min-width:0;flex:1}
      .mp-record-title{min-width:0;flex:1}
      .mp-record-title h2{margin:.4mm 0 0!important;font-size:12.5px!important;line-height:1.2!important;color:#0b3d2e!important;overflow-wrap:anywhere}
      .mp-record-title p{margin:.8mm 0 0;font-size:7.4px;color:#52645c;line-height:1.35;overflow-wrap:anywhere}
      .mp-avatar{width:11mm;height:11mm;border-radius:50%;background:#0b3d2e;color:#fff;display:grid;place-items:center;font-weight:900;font-size:4.2mm;flex:0 0 11mm;border:.7mm solid #c7a547;overflow:hidden}
      .mp-avatar.has-photo{background:#fff;padding:0}
      .mp-avatar img{width:100%;height:100%;object-fit:cover;display:block}
      .mp-badges{display:flex;flex-wrap:wrap;gap:1.2mm;margin-top:1.6mm}
      .mp-badge{display:inline-flex;align-items:center;padding:.7mm 2mm;border-radius:999px;font-size:6.2px;font-weight:800;letter-spacing:.02em;line-height:1;border:.25mm solid transparent}
      .badge-green{background:#dff7e9;color:#0d6c49;border-color:#8eb9a4}
      .badge-gold{background:#fff4cc;color:#7a5a00;border-color:#d4a017}
      .badge-blue{background:#e3eefc;color:#1e4a8a;border-color:#8aa8d6}
      .badge-gray{background:#edf1ef;color:#4b5c56;border-color:#b9c7c1}
      .mp-card-index{flex:0 0 auto;font-size:8.5px;font-weight:900;color:#0b3d2e;background:#fff4cc;border:1px solid #d4a017;padding:1.2mm 2.4mm;border-radius:999px;letter-spacing:.04em}
      .mp-detail-table thead th{text-align:left!important}
      .mp-sec-no{display:inline-grid;place-items:center;width:5mm;height:5mm;margin-right:2mm;border-radius:50%;background:#c7a547;color:#0b3d2e;font-size:4.2px;font-weight:900;vertical-align:middle}
      .mp-detail-table tbody th,.mp-detail-table tbody td{text-align:left!important;vertical-align:top!important}
      .mp-detail-table tbody th{width:36%}
      .mp-table td small{display:block;color:#60766e;font-size:6.1px;margin-top:.5mm}
      .mp-table td.c-index{text-align:center!important;font-weight:800;color:#0b3d2e}
      .mp-signatory strong{display:block;font-size:9px;color:#0b3d2e}
      .mp-signatory span{display:block;font-size:6.6px;color:#52645c;text-transform:uppercase;letter-spacing:.05em;margin-top:.8mm}
      .mp-print-meta{margin-top:4mm;text-align:center;font-size:6.4px;color:#8aa89b;line-height:1.5}
      .mp-print-meta b{color:#0b3d2e}
    `;
  }

  function generatePrintHtml(members, stage, options = {}) {
    const today = todayISO();
    const account = currentAccount();
    const generatedBy = account?.displayName || account?.username || 'System';
    const dateLabel = toDateLabel(today);
    const scopeLabel = options.scopeLabel || `All Filtered • ${members.length} record${members.length === 1 ? '' : 's'}`;
    const docKind = options.docKind || 'Official Members Directory';

    const searchTerm = el('memberSearch')?.value || '';
    const statusFilter = el('statusFilter')?.value || 'All';
    const sectionFilter = el('sectionFilter')?.value || 'All';
    const positionFilter = el('positionFilter')?.value || 'All';

    // Standard document heading — the same .lso-document-heading block every other
    // printable document uses (member record, attendance, duty hours, certification).
    const heading = window.LSOBrand?.printHeader
      ? window.LSOBrand.printHeader({
          title: docKind,
          subtitle: `Lasallian Symphony Orchestra • ${stage} • ${PAPER_LABEL}`,
          meta: `Generated: ${dateLabel} • By: ${generatedBy} • Records: ${members.length}`,
          badge: stage
        })
      : `<h1>${safeText(docKind)}</h1>`;

    const scopeNote = `<div class="report-note">
      <strong>Print Scope:</strong> ${safeText(scopeLabel)}<br>
      <strong>Filters Applied:</strong> Search: ${safeText(searchTerm || 'None')} • Status: ${safeText(statusFilter)} • Orchestra Section: ${safeText(sectionFilter)} • Position: ${safeText(positionFilter)}<br>
      <strong>Coverage:</strong> ${safeText(stage)} only • Sorted by Full Name (A-Z)<br>
      <strong>Fields:</strong> All information as indicated in System Management (Personal, Academic, Organization, Membership Timeline, Record Notes) including profile photo, quality score, and remarks.<br>
      <strong>Format:</strong> ${PAPER_LABEL} on the official LSO template (safe area 12 mm sides / 48 mm top / 30 mm bottom), automatically paginated. For professional output, enable <b>Background graphics</b> in the browser print dialog.
    </div>`;

    const summaryHeading = generateSummaryHeading(members, stage);
    const summaryTable = generateSummaryTable(members);
    // Flat siblings (head + one table per section) so the standard paginator can
    // split long member records across pages instead of clipping a tall wrapper.
    const recordsHtml = members
      .map((m, i) => [generateRecordHead(m, i), ...generateDetailTables(m)])
      .flat()
      .join('\n  ');

    const signatory = `<div class="sign mp-signatory">
      <div><strong>${safeText(generatedBy)}</strong><span>Prepared By / Membership Officer</span></div>
      <div><strong>&nbsp;</strong><span>Authorized Officer / President</span></div>
    </div>`;

    const printMeta = `<div class="mp-print-meta">
      <b>Lasallian Symphony Orchestra</b> • ${safeText(docKind)} • ${safeText(stage)} • Generated ${safeText(dateLabel)} • ${members.length} record${members.length === 1 ? '' : 's'}<br>
      This is a system-generated document containing all member information as indicated in System Management. Keep confidential.<br>
      Paper: ${PAPER_LABEL} • Official LSO template • LSO Database System
    </div>`;

    // Standard runtime: paginates content onto official template sheets, then prints.
    const runtime = window.LSOBrand?.printRuntimeScript
      || `<script>window.addEventListener('load', () => setTimeout(() => { try { window.print(); } catch (e) {} }, 600));<\/script>`;

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>LSO ${safeText(docKind)} • ${safeText(stage)} • ${safeText(dateLabel)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>${printCss()}</style>
</head>
<body class="lso-print-portrait">
  ${heading}
  ${scopeNote}
  ${summaryHeading}
  ${summaryTable}
  ${recordsHtml}
  ${signatory}
  ${printMeta}
  ${runtime}
</body>
</html>`;
  }

  function openPrintWindow(html) {
    const popup = window.open('', '_blank', 'width=1150,height=900,scrollbars=yes');
    if (!popup) {
      window.LSOApp?.showToast?.('Please allow pop-ups to print the directory.', true);
      return false;
    }
    popup.document.open();
    popup.document.write(html);
    popup.document.close();
    try { popup.focus(); } catch {}
    return true;
  }

  function logPrintActivity(stage, count, scope) {
    try {
      window.LSOOperations?.logActivity?.('Printed members directory', 'Members', `${stage} • ${count} record${count === 1 ? '' : 's'} • ${scope} • ${PAPER_LABEL} • Official LSO template`);
    } catch {}
  }

  function confirmLargePrint(count) {
    if (count <= 40) return true;
    return window.confirm(`You are about to print ${count} members with full details (all system management fields) on ${PAPER_LABEL} with the official LSO template.\n\nThis will generate a professional multi-page document. Continue?`);
  }

  function printMembers(members, stage, scopeLabel) {
    if (!members.length) {
      window.LSOApp?.showToast?.('No members selected for printing.', true);
      return;
    }
    if (!confirmLargePrint(members.length)) return;
    try {
      const html = generatePrintHtml(members, stage, { scopeLabel });
      const opened = openPrintWindow(html);
      if (opened) {
        logPrintActivity(stage, members.length, scopeLabel);
        window.LSOApp?.showToast?.(`${stage} print prepared: ${members.length} member${members.length === 1 ? '' : 's'} (${scopeLabel}) on ${PAPER_LABEL}.`);
      }
    } catch (error) {
      console.error('[Members Directory Print] Failed', error);
      window.LSOApp?.showToast?.(error.message || 'Directory print could not be generated.', true);
    }
  }

  function printSingleMember(id) {
    const member = getMemberById(id);
    if (!member) {
      window.LSOApp?.showToast?.('Member record not found.', true);
      return;
    }
    const stage = member.periodGroup || getCurrentStage();
    try {
      const html = generatePrintHtml([member], stage, {
        scopeLabel: `Individual Record • ${member.fullName || 'Member'}`,
        docKind: 'Official Member Record',
        single: true
      });
      const opened = openPrintWindow(html);
      if (opened) {
        logPrintActivity(stage, 1, `Individual: ${member.fullName || member.membershipId || id}`);
        window.LSOApp?.showToast?.(`Official record print prepared for ${member.fullName || 'member'}.`);
      }
    } catch (error) {
      console.error('[Members Directory Print] Single print failed', error);
      window.LSOApp?.showToast?.(error.message || 'Member print could not be generated.', true);
    }
  }

  // ---------------------------------------------------------------------------
  // Directory table decoration: checkbox column + per-row print button
  // ---------------------------------------------------------------------------

  function directoryTable() {
    return document.querySelector('#membersView .members-directory-table');
  }

  function rowMemberId(row) {
    const actionBtn = row.querySelector('[data-action][data-id]');
    if (actionBtn) return String(actionBtn.getAttribute('data-id') || '');
    return '';
  }

  function ensurePrintColumn() {
    const table = directoryTable();
    if (!table) return;
    // V109 — tell the stylesheet that a selection column now occupies the first
    // position. The table styles need this so the pinned (sticky) column and the
    // column widths line up correctly instead of overlapping each other.
    table.classList.add('mp-has-select-column');
    // Add colgroup entry once
    const colgroup = table.querySelector('colgroup');
    if (colgroup && !colgroup.querySelector('col.col-print-select')) {
      const col = document.createElement('col');
      col.className = 'col-print-select';
      colgroup.insertBefore(col, colgroup.firstChild);
    }
    // Add header checkbox once
    const headRow = table.querySelector('thead tr');
    if (headRow && !headRow.querySelector('th.mp-select-col')) {
      const th = document.createElement('th');
      th.className = 'mp-select-col';
      th.setAttribute('scope', 'col');
      th.innerHTML = `<input type="checkbox" id="mpSelectAll" class="mp-select-all" aria-label="Select all listed members for printing" title="Select all listed members">`;
      headRow.insertBefore(th, headRow.firstChild);
      const selectAll = th.querySelector('#mpSelectAll');
      selectAll.addEventListener('change', () => {
        const filtered = getFilteredMembersForPrint();
        if (selectAll.checked) {
          filtered.forEach(m => selectedIds.add(String(m.id)));
        } else {
          filtered.forEach(m => selectedIds.delete(String(m.id)));
        }
        syncRowCheckboxes();
        updatePrintButtonLabel();
      });
    }
  }

  function decorateRows() {
    if (decorating) return;
    decorating = true;
    try {
      ensurePrintColumn();
      const tbody = el('membersTableBody');
      if (!tbody) return;
      const rows = tbody.querySelectorAll('tr');
      rows.forEach(row => {
        const id = rowMemberId(row);
        if (!id) return;
        // Checkbox cell (prepend once)
        if (!row.querySelector('td.mp-select-cell')) {
          const td = document.createElement('td');
          td.className = 'mp-select-cell';
          const label = row.querySelector('.member-name')?.textContent?.trim() || 'member';
          td.innerHTML = `<input type="checkbox" class="mp-row-select" data-id="${safeText(id)}" aria-label="Select ${safeText(label)} for printing">`;
          row.insertBefore(td, row.firstChild);
        }
        // Per-row print button (append once into actions)
        const actions = row.querySelector('.member-row-actions');
        if (actions && !actions.querySelector('[data-print-row]')) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'table-action print-row-action';
          btn.setAttribute('data-print-row', id);
          const label = row.querySelector('.member-name')?.textContent?.trim() || 'member';
          btn.setAttribute('aria-label', `Print official record of ${label}`);
          btn.title = 'Print individual record (A4, Official LSO template)';
          btn.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 9V3h12v6"></path><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path><rect x="6" y="14" width="12" height="7"></rect></svg>`;
          actions.appendChild(btn);
        }
      });
      syncRowCheckboxes();
    } finally {
      decorating = false;
    }
  }

  function syncRowCheckboxes() {
    const tbody = el('membersTableBody');
    if (!tbody) return;
    tbody.querySelectorAll('.mp-row-select').forEach(box => {
      const id = String(box.getAttribute('data-id') || '');
      box.checked = selectedIds.has(id);
      const row = box.closest('tr');
      if (row) row.classList.toggle('mp-row-selected', box.checked);
    });
    const selectAll = el('mpSelectAll');
    if (selectAll) {
      const filtered = getFilteredMembersForPrint();
      const checkedCount = filtered.filter(m => selectedIds.has(String(m.id))).length;
      selectAll.checked = filtered.length > 0 && checkedCount === filtered.length;
      selectAll.indeterminate = checkedCount > 0 && checkedCount < filtered.length;
    }
  }

  // ---------------------------------------------------------------------------
  // Selection modal
  // ---------------------------------------------------------------------------

  function ensureSelectModal() {
    if (el('mpSelectModal')) return el('mpSelectModal');
    const overlay = document.createElement('div');
    overlay.id = 'mpSelectModal';
    overlay.className = 'mp-select-modal hidden';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'mpSelectTitle');
    overlay.innerHTML = `
      <div class="mp-select-card">
        <div class="mp-select-header">
          <div>
            <p class="eyebrow">Official Print Selection</p>
            <h2 id="mpSelectTitle">Select Members to Print</h2>
            <p class="mp-select-subtitle" id="mpSelectSubtitle">Choose exactly which members appear in the official document.</p>
          </div>
          <button type="button" class="icon-button" id="mpSelectClose" aria-label="Close selection">×</button>
        </div>
        <div class="mp-select-toolbar">
          <div class="mp-select-counts"><span id="mpSelectCount">0 selected</span><span aria-hidden="true">•</span><span id="mpSelectTotal">0 listed</span></div>
          <div class="mp-select-tools">
            <button type="button" class="button button-secondary mp-select-tool" id="mpSelectAllBtn">Select All</button>
            <button type="button" class="button button-secondary mp-select-tool" id="mpSelectClearBtn">Clear</button>
          </div>
        </div>
        <div class="mp-select-list" id="mpSelectList"></div>
        <div class="mp-select-footer">
          <button type="button" class="button button-secondary" id="mpSelectCancel">Cancel</button>
          <button type="button" class="button button-secondary" id="mpPrintAllFiltered">Print All Listed</button>
          <button type="button" class="button button-primary" id="mpPrintSelected">Print Selected</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);

    el('mpSelectClose').addEventListener('click', closeSelectModal);
    el('mpSelectCancel').addEventListener('click', closeSelectModal);
    overlay.addEventListener('click', (event) => { if (event.target === overlay) closeSelectModal(); });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !overlay.classList.contains('hidden')) closeSelectModal();
    });
    el('mpSelectAllBtn').addEventListener('click', () => {
      getFilteredMembersForPrint().forEach(m => selectedIds.add(String(m.id)));
      renderSelectList();
      syncRowCheckboxes();
      updatePrintButtonLabel();
    });
    el('mpSelectClearBtn').addEventListener('click', () => {
      getFilteredMembersForPrint().forEach(m => selectedIds.delete(String(m.id)));
      renderSelectList();
      syncRowCheckboxes();
      updatePrintButtonLabel();
    });
    el('mpPrintAllFiltered').addEventListener('click', () => {
      const stage = getCurrentStage();
      const members = getFilteredMembersForPrint();
      closeSelectModal();
      printMembers(members, stage, `All Listed • ${members.length} record${members.length === 1 ? '' : 's'}`);
    });
    el('mpPrintSelected').addEventListener('click', () => {
      const stage = getCurrentStage();
      const filtered = getFilteredMembersForPrint();
      const members = filtered.filter(m => selectedIds.has(String(m.id)));
      if (!members.length) {
        window.LSOApp?.showToast?.('Select at least one member, or choose Print All Listed.', true);
        return;
      }
      closeSelectModal();
      const scope = members.length === filtered.length
        ? `All Listed • ${members.length} record${members.length === 1 ? '' : 's'}`
        : `Selected Members • ${members.length} of ${filtered.length} listed`;
      printMembers(members, stage, scope);
    });
    return overlay;
  }

  function renderSelectList() {
    const list = el('mpSelectList');
    if (!list) return;
    const stage = getCurrentStage();
    const members = getFilteredMembersForPrint();
    const checkedCount = members.filter(m => selectedIds.has(String(m.id))).length;

    el('mpSelectSubtitle').textContent = `${stage} • ${members.length} member${members.length === 1 ? '' : 's'} listed with current filters • ${PAPER_LABEL}`;
    el('mpSelectCount').textContent = `${checkedCount} selected`;
    el('mpSelectTotal').textContent = `${members.length} listed`;
    const printSelectedBtn = el('mpPrintSelected');
    printSelectedBtn.disabled = checkedCount === 0;
    printSelectedBtn.textContent = checkedCount > 0 ? `Print Selected (${checkedCount})` : 'Print Selected';
    el('mpPrintAllFiltered').textContent = `Print All Listed (${members.length})`;

    if (!members.length) {
      list.innerHTML = `<div class="mp-select-empty"><div class="empty-icon">♫</div><h4>No members listed</h4><p>Adjust the directory filters first.</p></div>`;
      return;
    }

    list.innerHTML = members.map(m => {
      const id = String(m.id);
      const checked = selectedIds.has(id) ? ' checked' : '';
      return `<label class="mp-select-row${selectedIds.has(id) ? ' is-checked' : ''}">
        <input type="checkbox" class="mp-modal-select" data-id="${safeText(id)}"${checked}>
        <span class="mp-select-avatar">${safeText(getInitials(m.fullName))}</span>
        <span class="mp-select-identity">
          <strong>${safeText(m.fullName || 'Unnamed Member')}</strong>
          <small>${safeText(m.membershipId || 'No ID')} • ${safeText(m.studentNumber || 'No Student No.')} • ${safeText(m.orchestraSection || 'No Section')} • ${safeText(m.primaryInstrument || 'No Instrument')}</small>
        </span>
        <span class="mp-badge ${stageBadgeClass(m.periodGroup)}">${safeText(m.memberStatus || '')}</span>
      </label>`;
    }).join('');

    list.querySelectorAll('.mp-modal-select').forEach(box => {
      box.addEventListener('change', () => {
        const id = String(box.getAttribute('data-id') || '');
        if (box.checked) selectedIds.add(id);
        else selectedIds.delete(id);
        box.closest('.mp-select-row')?.classList.toggle('is-checked', box.checked);
        renderSelectListCountsOnly();
        syncRowCheckboxes();
        updatePrintButtonLabel();
      });
    });
  }

  function renderSelectListCountsOnly() {
    const members = getFilteredMembersForPrint();
    const checkedCount = members.filter(m => selectedIds.has(String(m.id))).length;
    el('mpSelectCount').textContent = `${checkedCount} selected`;
    const printSelectedBtn = el('mpPrintSelected');
    printSelectedBtn.disabled = checkedCount === 0;
    printSelectedBtn.textContent = checkedCount > 0 ? `Print Selected (${checkedCount})` : 'Print Selected';
  }

  function openSelectModal() {
    const stage = getCurrentStage();
    const members = getFilteredMembersForPrint();
    if (!members.length) {
      window.LSOApp?.showToast?.(`No ${stage} members match the current filters.`, true);
      return;
    }
    ensureSelectModal();
    renderSelectList();
    el('mpSelectModal').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    setTimeout(() => el('mpSelectClose')?.focus(), 60);
  }

  function closeSelectModal() {
    el('mpSelectModal')?.classList.add('hidden');
    document.body.style.overflow = '';
  }

  function handlePrint() {
    openSelectModal();
  }

  // ---------------------------------------------------------------------------
  // Print button label + wiring
  // ---------------------------------------------------------------------------

  function updatePrintButtonLabel() {
    const btn = el('printMembersDirectory');
    if (!btn) return;
    const stage = getCurrentStage();
    const shortLabel = stage.replace(' Period', '');
    const stageSpan = btn.querySelector('.print-stage-label');
    if (stageSpan) stageSpan.textContent = shortLabel;

    let countBadge = btn.querySelector('.print-selected-count');
    const selectedCount = getSelectedFilteredMembers().length;
    if (selectedCount > 0) {
      if (!countBadge) {
        countBadge = document.createElement('span');
        countBadge.className = 'print-selected-count';
        btn.appendChild(countBadge);
      }
      countBadge.textContent = `${selectedCount} selected`;
      countBadge.classList.remove('hidden');
    } else if (countBadge) {
      countBadge.classList.add('hidden');
    }

    const filtered = getFilteredMembersForPrint();
    btn.disabled = filtered.length === 0;
    btn.title = filtered.length === 0
      ? `No ${stage} members match current filters`
      : `Choose members to print from ${stage} (${PAPER_LABEL}, Official LSO template)`;
    if (selectedCount > 0) btn.title += ` • ${selectedCount} selected`;
  }

  function pruneSelectionToStage() {
    // A stage switch is a fresh selection context; keep the UI predictable.
    const stage = getCurrentStage();
    if (stage !== activeStage) {
      activeStage = stage;
      selectedIds.clear();
      closeSelectModal();
    }
    updatePrintButtonLabel();
  }

  function wireEvents() {
    const btn = el('printMembersDirectory');
    if (!btn) return;

    btn.addEventListener('click', handlePrint);

    // Update label when stage changes or filters change
    ['memberListMode', 'probationaryTab', 'traineeTab'].forEach(id => {
      el(id)?.addEventListener('click', () => setTimeout(pruneSelectionToStage, 80));
    });
    ['memberSearch', 'statusFilter', 'sectionFilter', 'positionFilter'].forEach(id => {
      const input = el(id);
      if (!input) return;
      const evt = input.tagName === 'SELECT' ? 'change' : 'input';
      input.addEventListener(evt, () => setTimeout(updatePrintButtonLabel, 120));
    });

    // Row checkbox toggles + per-row print (delegated; survives re-renders)
    const tbody = el('membersTableBody');
    if (tbody && !tbody.dataset.mpPrintWired) {
      tbody.dataset.mpPrintWired = 'true';
      tbody.addEventListener('change', (event) => {
        const box = event.target.closest('.mp-row-select');
        if (!box) return;
        const id = String(box.getAttribute('data-id') || '');
        if (!id) return;
        if (box.checked) selectedIds.add(id);
        else selectedIds.delete(id);
        box.closest('tr')?.classList.toggle('mp-row-selected', box.checked);
        syncRowCheckboxes();
        updatePrintButtonLabel();
      });
      tbody.addEventListener('click', (event) => {
        const printBtn = event.target.closest('[data-print-row]');
        if (!printBtn) return;
        event.stopPropagation();
        printSingleMember(printBtn.getAttribute('data-print-row'));
      });
      // Re-decorate whenever the directory re-renders its rows
      if (window.MutationObserver) {
        const observer = new MutationObserver(() => {
          decorateRows();
          updatePrintButtonLabel();
        });
        observer.observe(tbody, { childList: true });
      }
    }

    // Also listen to global member changes
    ['lso:members-changed', 'lso:cloud-state-changed'].forEach(name => {
      window.addEventListener(name, () => setTimeout(() => {
        // Drop selections for members that no longer exist
        const known = new Set(getMembers().map(m => String(m.id)));
        [...selectedIds].forEach(id => { if (!known.has(id)) selectedIds.delete(id); });
        decorateRows();
        updatePrintButtonLabel();
      }, 200));
    });

    // Initial decoration + label
    activeStage = getCurrentStage();
    setTimeout(() => { decorateRows(); updatePrintButtonLabel(); }, 400);
  }

  function initialize() {
    if (!el('membersView')) return;
    wireEvents();
    // Expose for debugging / external calls
    window.LSOMembersDirectoryPrint = {
      print: handlePrint,
      printSingle: printSingleMember,
      openSelection: openSelectModal,
      getCurrentStage,
      getFilteredMembers: getFilteredMembersForPrint,
      getSelectedMembers: getSelectedFilteredMembers,
      clearSelection: () => { selectedIds.clear(); syncRowCheckboxes(); updatePrintButtonLabel(); },
      paper: {
        format: 'A4 Portrait',
        widthMm: 210,
        heightMm: 297,
        safeAreaMm: { left: 12, right: 12, top: 48, bottom: 30 },
        source: 'LSOBrand standard (branding-print-fullbleed-v31.js)'
      },
      generateHtml: (stageOverride, membersOverride, scopeLabel) => {
        const stage = stageOverride || getCurrentStage();
        const members = membersOverride || getFilteredMembersForPrint();
        return generatePrintHtml(members, stage, { scopeLabel });
      }
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true });
  } else {
    initialize();
  }
})();
