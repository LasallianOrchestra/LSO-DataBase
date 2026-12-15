# LSO Orchestra Management System — Cross-Device Responsiveness & Behaviour Audit

**Date:** 2026-09-13 • **Engine:** real Chromium 153.0.8010.0 (headless, driven over the Chrome DevTools Protocol) • **Profiles:** 17 device classes from 280 px to 2560 px, portrait + landscape, touch + mouse • **Coverage:** login screen, 11 app views, navigation drawer, member modal, orientation flips, per-view layout probes

> **Method.** The audit loads the *production* `index.html` and drives it through its real code paths — real login (against a faithful Supabase RPC mock, because the Supabase project is unreachable from the audit sandbox), real role gating (`Administrator`), real view switching, drawers, modals and every shipped stylesheet. The mock implements the exact RPC contract (`lso_login`, `lso_get_state`, `lso_list_accounts`, `lso_ping`, …) and returns a realistic dataset (34 members, 90 duty entries, 16 accounts, 12 events) so every table renders populated. Raw measurements: `rt-test/results/results.json`; screenshots: `rt-test/results/shots/`; browsable gallery: serve `rt-test/results/` and open `gallery.html`.

## 1. Verdict

**Post-fix status (2026-09-13): every finding in this audit (F0–F9) has been fixed and re-verified — see §6.** The matrix and appendix below are from a fresh 17-device run performed *after* the fixes were applied.

The site now measures clean on every profile tested — phones (280–430 px), touch tablets/laptops (744–1368 px) and mouse desktops (1280–2560 px): zero page-level horizontal overflow, no content-column collapse on coarse-pointer screens, all topbar controls inside the viewport, opaque modal footers, 16 px+ form controls on touch, and zero console errors across 187 view measurements. The pre-fix defects (F0 column collapse, F1 off-screen topbar actions, F2 transparent modal footer, F3 sub-320 px clipping, F4–F8 touch/a11y issues) are documented below with their before/after measurements in §6. The two items first left as advisories were resolved in the V75 follow-up pass: F4 now measures **zero** sub-44 px tap targets on every touch view (topbar icon buttons, panel-heading text buttons, monthly-report tabs and table small-buttons were the last stragglers), and F9's four duplicated copies of the JS shell-layout contract were consolidated into one shared source of truth (`lso-shell-layout-v75.js`). Only the long-term CSS breakpoint-token consolidation from F9 remains as an optional refactor.

## 2. Headline matrix

| Device | Class | Page H-overflow | Content-column collapse | Clipped content (>60px) | Tap <44 | Tap <24 | Inputs <16px | Drawer | Modal | Flip |
|---|---|---|---|---|---|---|---|---|---|---|
| Galaxy Fold (cover screen) (280×653) | touch | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| iPhone SE 1st gen (smallest common iOS) (320×568) | touch | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Typical Android phone (360dp) (360×740) | touch | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| iPhone 14 / 15 (390dp) (390×844) | touch | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Pixel 7 (412dp) (412×915) | touch | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| iPhone 15 Pro Max (430dp) (430×932) | touch | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| iPhone 14 landscape (844×390) | touch | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Pixel 7 landscape (915×412) | touch | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| iPad mini portrait (744dp) (744×1133) | touch | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| iPad 9.7/10.2 portrait (768dp) (768×1024) | touch | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| iPad Pro 11" landscape (1194dp) (1194×834) | touch | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | 🔴 F10 | ✅ | ✅ |
| iPad Pro 12.9" portrait (1024dp) (1024×1366) | touch | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | 🔴 F10 | ✅ | ✅ |
| Surface Pro / touch laptop (1368dp) (1368×912) | touch | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | 🔴 F10 | ✅ | ✅ |
| Small laptop 1280x720 (1280×720) | mouse | ✅ | ✅ | ✅ | — | ✅ | ⚠️ 17 | — | ✅ | — |
| Common laptop 1366x768 (1366×768) | mouse | ✅ | ✅ | ✅ | — | ✅ | ⚠️ 17 | — | ✅ | — |
| Desktop 1920x1080 (1920×1080) | mouse | ✅ | ✅ | ✅ | — | ✅ | ⚠️ 17 | — | ✅ | — |
| Ultra-wide 2560x1080 (2560×1080) | mouse | ✅ | ✅ | ✅ | — | ✅ | ⚠️ 17 | — | ✅ | — |

> **Drawer column.** `—` on the four mouse profiles means *not applicable* (the desktop shell keeps a docked sidebar). The three `🔴 F10` cells were also recorded as `—` in the original run, but there it meant *not measured*: the harness gated its drawer test on a width-only `(max-width: 920px)` query, so the three coarse-pointer profiles wider than 920 px were silently skipped. V76 re-gates that test on the shared shell contract and the defect it exposed is written up as **F10** below.

## 3. Findings, ranked

### 🔴 F0 — CRITICAL *(fixed + re-verified, §6)*: on any touch screen wider than 920 px the whole app collapses into a ~268 px column

**Affected:** iPad Pro 11" landscape (1194 px), iPad Pro 12.9" portrait (1024 px), iPad Air landscape, Surface Pro and every Windows touch laptop above 920 px — i.e. the devices secretaries and staff actually use for data entry.

**Measured (1194×834, coarse pointer, Attendance view):**
- `#appShell` computed `display:grid; grid-template-columns: 268px 926px`; `main.main-content` is **268 px wide**; the 926 px second track stays empty.
- `#sidebar` is `position:fixed` and translated `-346 px` off-canvas (the phone drawer), so it no longer occupies its grid track and `main` auto-places into the empty 268 px track.
- Consequence: `#attendanceSharedGroupControls` shows 213 px of an 850 px panel (**637 px clipped**), `#attendanceCalendarPanel` 213/722, `#dutyApprovalTableBody .duty-punch-review-card` 171/805 (**634 px clipped**), dashboard hero 213/378. All of it inside `overflow:hidden` containers → **unreachable, not scrollable**.
- Same-size viewport with a fine pointer: `main` = 916 px, everything fine. The only difference is `pointer: coarse`.

**Root cause — a CSS/JS contract mismatch:**
1. `lso-ui-bundle-v73.css` line 9384: `@media (max-width: 920px), (pointer: coarse) { … }` applies the *entire phone shell* (line 9520 `.sidebar { position: fixed !important; transform: translate3d(-105%,0,0) !important; … }`, block `#appShell{display:block!important}`) to coarse pointers at **any** width.
2. `auth.js` `unlockApplicationShell()` computes the shell display from width only: `const mobileLayout = window.matchMedia?.('(max-width: 920px)')?.matches; shell.style.setProperty('display', mobileLayout ? 'block' : 'grid', 'important');` → at 1194 px it writes an inline `display:grid !important`, which beats the stylesheet's `display:block !important`, re-creating the two-column grid whose first track the fixed sidebar has vacated.

**Fix (two lines, both required):**
```js
// auth.js — make the JS agree with the CSS shell contract
const mobileLayout = window.matchMedia?.('(max-width: 920px), (pointer: coarse)')?.matches;
```
```css
/* belt & braces inside the same @media (max-width: 920px), (pointer: coarse) block */
.app-shell, #appShell { grid-template-columns: minmax(0, 1fr) !important; }
.main-content { width: 100% !important; max-width: none !important; }
```
Regression guard: `assert(getComputedStyle(main).width > 700)` at 1194×834 with `hasTouch:true`.

Evidence: `results/shots/tablet-collapse-1194-coarse-true.png` (broken) vs `tablet-collapse-1194-coarse-false.png` (same size, mouse).

### 🔴 F1 — *(fixed + re-verified, §6)* Phones: notification bell, accessibility launcher and "+ Add Member" are parked off-screen in a scrollbar-less strip

**Measured (390 px):** `.topbar-actions` box = **96 px** wide (`grid-template-columns: 44px 214px 96px`) with `overflow-x:auto; scrollbar-width:none`; ~5 controls need ~224 px. Visible result: the `STAGING/PRODUCTION` badge + a **half-clipped "Aa" button at the viewport edge**, while `#notificationButton` (56 unread in the test data) and `#addMemberTop` sit at `left 404–498 px`, fully off-screen with no affordance. Identical at 280/320/360/412/430 px.

**Root cause (layered overrides):** `@media (max-width:460px){ .topbar-actions .button:not(#addMemberTop){display:none} }` (line 10958) intends to leave only "+"; but `@media (max-width:760px)` later re-shows everything (line 11087 `.topbar-actions .button,.icon-button,.notification-center{display:inline-flex}`) and turns the cluster into a 142 px scroll strip (lines 11518-11537). Nothing is removed — it is just pushed out of sight.

**Fix:** at ≤680 px show at most 3 controls at real size (drop the badge into the drawer, keep bell + "+" + "Aa"): `.topbar{grid-template-columns:auto minmax(0,1fr) auto} .topbar-actions{max-width:none;overflow:visible;display:flex;gap:6px}`, or move overflow actions into a "⋯" popover. Never combine a sticky toolbar with `overflow-x:auto` + hidden scrollbars.

Evidence: `results/shots/iphone-14-dashboardView.png` (clipped "A" at right edge), `android-360-*.png`.

### 🟠 F2 — *(fixed + re-verified, §6)* Phones: the member modal's sticky Save/Cancel bar is transparent, form fields scroll through the buttons

**Measured (390 px, Edit Member Record):** `.modal-footer` is `position:sticky; bottom:0; background:inherit` (line 5846, inside `@media (max-width:680px)`); the form behind has no background → inputs and the next `<select>` render *through* the Save/Cancel buttons.
The opaque/blurred footer rule exists but is scoped `.view.active .modal-footer` (line 13719) — `#memberModal` is mounted after `</main>`, outside every `.view`, so it never matches.
**Fix:** `@media (max-width:680px){ .modal-backdrop .modal-footer{ background:#fff; backdrop-filter:blur(6px); border-top:1px solid var(--line); } }` (replaces `background:inherit`).

Evidence: `results/shots/iphone-14-member-modal.png`.

### 🟠 F3 — *(fixed + re-verified, §6)* Below 320 px CSS width the layout floor clips the right edge of the whole app (Galaxy Fold cover screens)

**Measured (280 px):** `document.scrollWidth` = 320 on a 280 px viewport in *every* view and on the login screen → the right **40 px** of `#appShell`/`#authScreen` is cut and unreachable (`html,body{overflow-x:hidden}`), including the right border-radius of inputs and the "Login to Database" button; `#toastRegion` (296 px) overflows by 28 px.
**Root cause:** `html { min-width: 320px }` (lines 534, 9387, 11019).
**Fix:** lower the floor to 280 px (`html{min-width:280px}` + `@media (max-width:320px){ .toast{max-width:calc(100vw - 24px)} .auth-card{padding-inline:12px} }`), or accept 320 px as the documented minimum and state it in the README. 320 px and above are clean (0 px overflow).

Evidence: `results/shots/galaxy-fold-cover-01-login.png`.

### 🟠 F4 — *(fixed + re-verified, §6)* Touch targets under the 44 px guideline (systemic, minor)
| Control | Size | Example views |
|---|---|---|
| `div.dcc-main-grid.dcc-simple-main > section.dcc-panel > div.dcc-panel-heading > button.dcc-text-button` (Open calendar →) | 109×29 | dashboardView |
| `div.dcc-main-grid.dcc-simple-main > section.dcc-panel > div.dcc-panel-heading > button.dcc-text-button` (Export analytics CSV) | 101×29 | dashboardView |
| `div.dcc-main-grid.dcc-simple-main > section.dcc-panel > div.dcc-panel-heading > button.dcc-text-button` (Open calendar →) | 120×29 | dashboardView |
| `div.dcc-main-grid.dcc-simple-main > section.dcc-panel > div.dcc-panel-heading > button.dcc-text-button` (Export analytics CSV) | 111×29 | dashboardView |
| `div.dcc-main-grid.dcc-simple-main > section.dcc-panel > div.dcc-panel-heading > button.dcc-text-button` (Open calendar →) | 131×29 | dashboardView |
| `div.dcc-main-grid.dcc-simple-main > section.dcc-panel > div.dcc-panel-heading > button.dcc-text-button` (Export analytics CSV) | 164×29 | dashboardView |
| `tr > td > div.table-actions > button.small-button.approve` (Approve Selected Role) | 163×34 | accountsView |
| `tr > td > div.table-actions > button.small-button.danger` (Reject) | 61×34 | accountsView |
| `tr > td > div.table-actions > button.small-button.danger` (Delete) | 63×34 | accountsView |
| `#monthlyReportWorkflowPanel > div.monthly-report-tabs > button.monthly-report-tab` (Report Archive) | 180×40 | monthlyReportView |

The tightest are the member row-action icon buttons (38×44), month-picker controls and segmented tabs (38-40 px). The `(hover:none),(pointer:coarse)` rule already enforces 44 px for `.button/.nav-item/.icon-button` — extend the selector list to `.table-action, .segment-button, .monthly-report-tab, input[type=month], input[type=date], select, .dcc-month-controls button`.

**Resolved (V75):** a blanket `@media (pointer: coarse)` layer now enforces `min-height/min-width: 44px !important` on every button, `[role=button]`, summary and form control (§6). Post-fix measurement: **0** sub-44 px targets across all six core views at 390 px.

Additionally on touch **tablets**, `#printDuty*` print buttons measure **22×62 px** and calendar day buttons **22×116 px** (width below WCAG 2.5.8's 24 px minimum) because their labels wrap/clip inside collapsed containers — fixing F0 restores their real size.

### 🟠 F5 — *(fixed + re-verified, §6)* 14 px form controls trigger iOS Safari zoom-on-focus (phones *and* iPads)

17 distinct inputs/selects render at 14 px (Monthly Report setup: `#monthlyReportMonth`, `#monthlyReportDate`, `#monthlyReportSemester`, `#monthlyReportAcademicYear`, `#monthlyReportPreparedBy` …; duty-hours fields). On iPhone/iPad Safari, focusing any control under 16 px zooms the page to ~200 %; the layout "jumps" and users must pinch back. The measurement appears on every touch profile including 1024/1194 px iPads.
**Fix:** `@media (pointer:coarse){ input, select, textarea{ font-size:16px } }`.

### 🟡 F6 — *(fixed + re-verified, §6)* Event-card meta line is fully ellipsised on phones

`#eventList .event-card small` clips up to 291 px of text ("Official Members • First Semester • Sep …") at 320-430 px. Intentional ellipsis, but the whole line disappears on the smallest screens. **Fix:** `@media (max-width:560px){ .event-copy small{ white-space:normal; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical } }`.

### 🟡 F7 — *(fixed + re-verified, §6)* Drawer behaviour is excellent; ARIA state is missing

Verified on all 8 mobile profiles: opens with a real backdrop, locks body scroll, moves focus to the close button, 10 nav targets at 48-49 px, closes via button/Escape/backdrop, **restores the exact scroll position**, and page scrolling works afterwards (the classic mobile scroll-lock leak is absent). Gap: `#mobileMenuButton` never receives `aria-expanded`/`aria-controls`, so assistive tech cannot perceive the drawer state — add the toggle in `mobile-shell-controller-v37.js`.

### 🟡 F8 — *(fixed + re-verified, §6)* Toasts can sit on top of dashboard action cards (desktop)

`#toastRegion` (fixed, bottom-right, z-200) intercepted clicks on `.dcc-action-card` buttons while a toast was visible (hit-test: blocked by `#toastRegion > .toast`). Auto-dismiss is present but the region has no `pointer-events:none` on the container (only per-toast). **Fix:** `.toast-region{pointer-events:none} .toast{pointer-events:auto}`.

### 🟡 F9 — *(JS contract consolidated in V75, §6)* Maintainability debt that produced F0/F1/F2

- Active stylesheet: **4 442 rules**, **34 distinct `max-width` breakpoints** (340→1480) and **1 387 `!important` declarations**; behaviour layers from V36…V73 override each other by source order.
- JS knows only two breakpoints (920 px, 760 px) while CSS uses 34 — the CSS/JS contract drift is exactly what broke F0.
- `instrumentsView` has **no navigation item** (reachable only via a dashboard quick action) yet carries a 940 px `min-width` table; audit whether it should stay user-facing.
- Recommendation: collapse to five tokens (`--bp-xs:480, --bp-sm:680, --bp-md:920, --bp-lg:1180, --bp-xl:1440`), gate every new layer through them, and delete dead versioned layers (the repo ships ~40 superseded `.css`/`.js` files that are not referenced by `index.html`).

**V75 resolution (JS side):** `lso-shell-layout-v75.js` now owns the shell-layout media query, the shared `MediaQueryList` and the change fan-out; `auth.js`, `auth-view-controller-v18.js`, `ui-enhancements.js` and `mobile-shell-controller-v37.js` all consult `window.LSOShellLayout` instead of re-declaring the query — the drift class that produced F0 is structurally impossible now. The CSS-side consolidation (34 breakpoints → 5 tokens, dead-layer deletion) remains a recommended background refactor.

### 🔴 F10 — *(found + fixed in V76, §6.1)* Wide touch screens: the navigation drawer has no toggle, so the whole nav is unreachable

**Affects:** iPad Pro 11" landscape (1194 px), iPad Pro 12.9" portrait (1024 px), Surface Pro / touch laptop (1368 px) — every coarse-pointer profile wider than 920 px.

The drawer and the toggle disagreed about which contract they followed:

| Piece | Query it used | Result at 1024 px coarse |
|---|---|---|
| `.sidebar` (V74 layer) | `(max-width: 920px), (pointer: coarse)` | `position: fixed`, parked at `translate3d(-105%, 0, 0)` — off-canvas |
| `.sidebar-close`, `.sidebar-overlay` (V74 layer) | `(max-width: 920px), (pointer: coarse)` | rendered |
| shell JS (V75 `LSOShellLayout`) | `(max-width: 920px), (pointer: coarse)` | `isMobileShell() === true` → `#appShell{display:block}` |
| **`.mobile-menu`** (base layer + V44 layer) | **`(max-width: 920px)` only** | **`display: none !important` from the global rule wins** |

So the shell correctly entered drawer mode, parked the sidebar off-canvas, and then rendered **no control to bring it back**. There is no gesture, no keyboard path and no visible affordance to reach Members / Attendance / Duty Hours / Monthly Report / Settings on an iPad in landscape or on a Surface Pro — the navigation is gone, not merely awkward. The `.sidebar-close` button and overlay that *were* rendered are inside the parked panel, so they cannot help either.

**Why the audit missed it:** `responsive-audit/harness.js` decided whether to run the drawer test with its own `window.matchMedia('(max-width: 920px)')` — the same width-only assumption the CSS toggle had. The three affected profiles were therefore skipped rather than failed, and surfaced as `—` in the matrix. This is the F9 drift class (a component re-declaring the breakpoint instead of consulting `LSOShellLayout`) reappearing on the CSS side and in the test harness.

**Fix (V76):** one appended layer in `lso-ui-bundle-v73.css` mirrors the contract for the toggle — `@media (max-width: 920px), (pointer: coarse) { .mobile-menu { display: inline-grid !important; place-items: center; min-width/min-height: var(--v44-touch-target, 44px) } }` — using the V44 layer's exact values so phones render identically. The harness now asks the page (`LSOShellLayout.isMobileShell()`) which shell it rendered, and guards **G9** (drawer reachable on *every* coarse profile: toggle visible, ≥44 px, inside the viewport, tappable at its centre, drawer opens, every nav item hit-testable, closes again, no scroll-lock leak) and **G10** (mouse shell untouched: no hamburger, sidebar stays docked, grid shell) fail the build on any regression.

### 🔴 F11 — *(found + fixed + re-verified)* iPad: the Trainee & Probationary duty-roster lists are capped with no scroll surface — members below the cap are unreachable

**Reported (2026-12-05):** on iPad devices the Duty Hours **Trainee Period** ("Training Stage · Current trainee duty-hour records") and **Probationary Period** ("Evaluation Stage · Current probationary duty-hour records") lists "are not scrollable" — the officer cannot reach lower members for access and input, while computers behave normally.

**Measured (all three iPad profiles, `responsive-audit/duty-roster-scroll-check.js`):** both `#dutyTraineeRoster` (12 rows) and `#dutyProbationaryRoster` (11 rows) compute `overflow-y: visible` with `max-height: 430px` inside a `.duty-roster-card { overflow: hidden !important }` card — content height 1403–1532 px against a 430 px box, `scrollTop` assignment inert (moved = 0), and the last member row painted **past the card edge** (clipped, unreachable). Desktop (fine pointer, 1440 px) computes `overflow-y: auto` and scrolls normally — which is why computers were unaffected.

**Root cause (cross-layer specificity fight):** `mobile-shell-scroll-v37.css` ("loaded last") de-scrolls `.duty-roster-list` at `(max-width: 920px), (pointer: coarse)` — `overflow-y: visible !important; max-height: none !important` (specificity 0,1,0) — so the page owns vertical scrolling on touch. But `duty-roster-layout.css` sets `.duty-roster-card > .duty-roster-list { max-height: 430px !important }` (0,2,0): **higher specificity wins regardless of source order**, so `max-height: none` never applied. The list kept the 430 px cap while its scroll surface was removed, and the card's `overflow: hidden` clipped everything below. The mobile layer's intent (expand, page-scroll) never took effect; the actual result was a hard 430 px window with no scrollbar on every iPad.

**Fix (F11 layer):** appended to `lso-ui-bundle-v73.css` and mirrored in `mobile-shell-scroll-v37.css` — at the same breakpoint, both roster selectors get the desktop contract back (`max-height: 430px; min-height: 230px; overflow-y: auto; -webkit-overflow-scrolling: touch`) with `!important` at 0,2,0 so they beat both prior layers. The other panes the mobile layer intentionally expands (event lists, ledger, tables…) are untouched. Cache key bumped to `20261205-duty-roster-touch-scroll-f11`.

**Verification:** `responsive-audit/duty-roster-scroll-check.js` — pre-fix **38/56** (every iPad D1–D3 FAIL for both lists; desktop clean); post-fix **56/56** (all three iPad profiles: `overflow-y: auto`, `scrollTop` moves 400 px, last row reachable after scrolling, page scroll intact, zero console errors; desktop unchanged).

### 🔴 F12 — *(found + fixed + re-verified)* Duty Hours: a server-refused `duty_hours` save silently reverted the whole local duty column — manually recorded sessions vanished

**Reported (2026-12-04):** "I have seen all the recorded sessions where the input manually is gone… I want it to be recovered since it is a recorded session already. Fix and find the error." Manually recorded sessions in Duty Hours Intelligence → Requirements, Progress & Certification → Separated Rosters (Trainee and Probationary Duty Records) disappear after being recorded.

**Root cause (two cooperating defects):**
1. **`cloud-staff-v8.js` data-destruction path.** When the server refuses a column write with PostgreSQL 42501 ("This account role cannot update the selected system area." — the production role-check breakage that `LSO_SUPABASE_REPAIR_V90.sql` exists for and is **still pending server-side**), `flushDirty` → `reconcilePermissionDeniedWrite` retried twice and then called `revertColumnToServer`, **overwriting the entire local `lso_duty_hours_v1` payload with the server snapshot** — every locally recorded session, commitment and incentive was destroyed, and only a status-line error (`lso:cloud-status`, `lso:permission-denied`) was emitted. The revert dispatches `lso:operations-changed`, which the duty module does not listen for, so the ledger kept showing the rows from the stale in-memory render — the officer *saw* the sessions and only found them gone after the next full re-render (reload / view switch).
2. **`duty-hours-member-info-v14.js` false success.** `persistData` ignored `LSOStorage.setItem`'s boolean return, so a locally refused save (storage full/blocked, column gate denied) still showed "Rendered duty added." while storing nothing.

**Fix (F12):**
- Record columns (`duty_hours`, `members`, `attendance`, `events`, `instruments`, `activity_log`) are **never reverted** on a permission refusal: the change stays queued (`lso_cloud_pending_v1` survives reloads), a clear status error is surfaced ("…change is saved on this device only… kept and will upload automatically once the role permission is granted"), `lso:permission-denied` is emitted, and the flush retries every 30 s — so recorded data uploads by itself as soon as the server-side role permission is granted. Only `settings`/`monthly_reports` keep the old re-base behaviour (phantom-pending cleanup).
- `persistData` now returns write success; `saveRendered` / `saveCommitment` / `saveIncentive` / `deleteEntry` / `deleteArchivedPeriod` show an error toast and keep the form inputs on failure instead of claiming success.
- **Recovery:** a **Restore Missing Sessions** control in the Semester Duty Ledger header (managers only) rebuilds missing ledger rows, incentives and commitments from the Duty Hours traces in the operations activity log — its own synced column (`lso_activity_log_v2`), so the traces survive duty-payload loss. Restoration is idempotent (re-running restores nothing) and never resurrects an entry whose deletion was logged afterwards.

**Evidence:** `node attendance-loop-audit/duty-session-loss.js` — pre-fix **15/26** (d1: the recorded session is reverted with the exact user-visible error "…was reverted to the value in the shared database" and drops out of the pending queue; d2: false "Rendered duty added."; d3: restore control missing) → post-fix **26/26**. Regression: `scenarios.js` **79/79**, `lifecycle.js` **29/29**, `diagnose.js` **11/11** (+ `"Staff Account"` **8/10** as expected). Cache keys → `20261205-duty-records-keep-recover-f12`.

**Server-side follow-up (required for uploads to resume):** run `LSO_SUPABASE_REPAIR_V90.sql` on the production project — the 42501 refusals that used to trigger the wipe come from the still-unrepaired role check. Until then, recorded sessions stay safely queued on the device and upload automatically after the repair; sessions already lost before this fix can be recovered from a Recovery Workspace snapshot (daily automatic recovery points) or, where activity-log traces survive, with **Restore Missing Sessions**.

### 🔴 F13 — *(found + fixed + re-verified)* Members → Print Directory shipped a private folio print system (8.5″ × 13″) instead of the app-wide standard print preview

**Reported (2026-12-04):** "Check all the print preview for all the document that can be print. Copy it and make it the standard print for the document for Print Directory."

**Survey of every printable document in the loaded app:**

| Document (app path) | Source | Medium | Conforms to the standard? |
|---|---|---|---|
| Members → **Print Directory** | `members-directory-print-v1.js` | HTML popup | ❌ private folio system (`@page size:8.5in 13in`, fixed `.lso-print-header`/`.lso-print-footer` bars, private `mp-doc-head` heading) — **converted by this change** |
| Members → Individual Member Information | `app-member-information-v5.js` | HTML popup | ✅ `printCss` + `printHeader` + `printRuntimeScript` |
| Attendance → Semestral / Monthly / Calendar / Event / Individual | `workflow-attendance-month-v6.js` | HTML popup | ✅ all three standard pieces |
| Duty Hours → Individual / Overall / Period / Monthly (×3 variants) | `duty-hours-member-info-v14.js` | HTML popup | ✅ all three standard pieces |
| Duty Hours → Certification | `system-enterprise-v2.js` | HTML popup | ✅ all three standard pieces |
| Membership → Contract Maker | `contract-maker-membership-v4.js` | PDF (pdf-lib) | N/A — different medium |
| Membership → Monthly Report | `monthly-report-print-v31.js` | PDF (pdf-lib) | N/A — different medium |
| Self → My Attendance Summary | `own-attendance-member-info-v1.js` | HTML popup | ⚠️ **partial (follow-up gap, reported only):** uses `LSOBrand.printHeader` but no `printCss`/`printRuntimeScript`, and the popup never calls `window.print()` — adding the runtime would introduce auto-print that document never had |
| Interviews → Interview Manager; System → Operations Governance | — | — | no print feature |

**Standard (source of truth):** `branding-print-fullbleed-v31.js` → `window.LSOBrand`: `printCss` (`@page{size:A4 portrait;margin:0}` + shared heading/table look), `printHeader` (`.lso-document-heading` block), `printRuntimeScript` (paginates direct body children onto official LSO template sheets — 210 × 297 mm, safe area 12/12/48/30 mm — then calls `window.print()`).

**Fix (F13):** `members-directory-print-v1.js` now consumes all three standard pieces and contributes only directory content styles:
- folio geometry (`8.5in 13in`), fixed header/footer bars and the `getOfficialAssetDataUri` loader deleted; `PAPER_LABEL` → "A4 Portrait (210 × 297 mm)"; confirm/toast/activity-log/button wording updated to A4.
- `generatePrintHtml` emits the standard heading + `report-note` scope/filters block + `.section-title` + **flat** records (a small `mp-record-head` + one `mp-detail-table` per section as *direct body children*, so the standard paginator splits long records instead of clipping a tall `.mp-card` wrapper) + a bare (wrapper-free) summary table + `.sign mp-signatory` + `.mp-print-meta`.
- runtime = `LSOBrand.printRuntimeScript`, with a legacy auto-print fallback only if the branding script is missing.
- the orphaned `members-directory-print-preview.html` was rewritten to mirror the standard (loads the branding script, standard classes, runs the runtime on Print).
- cache key → `20261205-print-directory-standard-a4`.

**Evidence:** `node attendance-loop-audit/print-directory-standard.js` — **29/29**: survey (all five HTML printers on the standard, folio system gone, preview mirrors the standard), generator output (A4 `@page`, `.lso-document-heading`, flat heads/tables 2/10, no folio markup), and runtime execution in jsdom (template sheet created, content moved into the page safe area, `.lso-print-ready`, `window.print()` fired). Regression: `duty-session-loss.js` **26/26**, `scenarios.js` **79/79**, `lifecycle.js` **29/29**, `diagnose.js` **11/11** (`duty-roster-scroll-check.js` cannot launch Chromium in this sandbox — `libnspr4.so` missing and apt is blocked; unchanged area, last green **56/56** at F11).

## 4. Verified strengths (measured, not assumed)

- **Zero page-level horizontal overflow** at 320-2560 px across all 11 views (the only exception is the documented 320 px floor, F3). The 1 420 px members directory, 1 260 px duty ledger and 980 px accounts table all sit in real `overflow-x:auto` wrappers (7-55 scroll containers detected per view) and switch to stacked card layouts below 760 px.
- **Viewport-unit discipline:** 31 `dvh/svh` declarations for shell, sidebar, modals and auth screen; `env(safe-area-inset-*)` honoured; `viewport-fit=cover`; zoom is *not* blocked (`no user-scalable=no`).
- **Scroll-lock discipline:** body scroll is locked while drawer/modal are open and always released; scroll position preserved across drawer open/close on every mobile profile.
- **Orientation flips are clean:** no stuck inline styles, no lock leaks, no residual drawer state after rotate + rotate-back on all 8 touch profiles.
- **Accessibility scaffolding:** `role=dialog`/`aria-modal` modals, focus moved into the drawer, `(hover:none)/(pointer:coarse)`, `prefers-reduced-motion` (28 rules), `prefers-contrast` (4), `forced-colors` (4), print stylesheet (10 blocks), 44 px touch-target token.
- **Runtime cleanliness:** 0 console errors and 0 page errors across the entire 17-device × 11-view matrix, login included.

## 5. Suggested CI regression guards

These guards now live in the repository at `responsive-audit/ci-check.js` (run with `npm run ci` inside that folder). Each maps to a finding it would have caught:
1. `scrollWidth === clientWidth` for every view × device  → protects the no-overflow guarantee (F3).
2. `getComputedStyle(main.main-content).width > 0.7 * innerWidth` at 1194×834 with `hasTouch:true` → catches F0.
3. every visible `.topbar-actions` control has `rect.right <= innerWidth` at 390 px → catches F1.
4. `getComputedStyle(.modal-footer).backgroundColor` opaque while a modal is open at ≤680 px → catches F2.
5. all `input/select/textarea` computed `font-size >= 16px` under `(pointer:coarse)` → catches F5.
6. `.mobile-menu` exposes `aria-expanded`/`aria-controls` through the open/close cycle → catches F7 (G6).
7. every tap target ≥44 px on every touch profile, login included → catches F4 (G7).
8. `window.LSOShellLayout` present, `isMobileShell()` true on wide touch / false on desktop → catches F9 (G8).
9. on **every** coarse-pointer profile the drawer test runs and the drawer is reachable end-to-end (toggle visible, ≥44 px, inside the viewport, tappable at its centre, panel on screen when open, all nav items hit-testable, closes again, no scroll-lock leak) → catches **F10** (G9).
10. mouse profiles never render the drawer shell (no hamburger, sidebar docked, grid shell) → regression control for the V76 layer (G10).
11. `duty-roster-scroll-check.js` D1–D5: both Duty Hours roster lists resolve to a scroll surface, actually scroll, keep the last row reachable inside the clipping card, leave page scroll intact, and log no console errors on three iPad profiles + desktop → catches **F11**.
12. `attendance-loop-audit/duty-session-loss.js` d1–d3: a refused `duty_hours` upload never reverts recorded sessions (they stay queued, survive reload via the pending marker, and surface a clear error status), a refused local save shows an error toast instead of a false success, and Restore Missing Sessions rebuilds missing rows from activity-log traces idempotently without resurrecting later deletions → catches **F12**.
13. `attendance-loop-audit/print-directory-standard.js` s1–s3: every loaded HTML printer references `LSOBrand.printCss/printHeader/printRuntimeScript`, the Print Directory generates the standard A4 skeleton with flat paginator-safe records (no `8.5in`, no fixed header/footer bars, no tall `mp-card` wrappers), and executing the generated document creates official template sheets and reaches `window.print()` → catches **F13**.

## 6. V74+V75 fixes applied & re-verified (2026-09-13)

Changed files: `lso-ui-bundle-v73.css` (V74 layer appended + `html{min-width}` floor 320→280 px), `auth.js` (shell layout contract + change listener), `auth-view-controller-v18.js` (same contract), `ui-enhancements.js` (drawer class/resize contract), `mobile-shell-controller-v37.js` (drawer ARIA), `index.html` + `service-worker.js` + `pwa-enterprise-v41.js` (cache-busting so devices pick the fixes up immediately). The **V75 follow-up** added `lso-shell-layout-v75.js` (single shared shell-layout contract — all four layout scripts now consult it, fixing F9's duplication), a blanket coarse-pointer 44 px tap-target layer completing F4 (plus the one conflicting rule `.auth-tab{min-height:42px!important}` raised to 44 px), and bumped every cache key to `20260913-responsive-fixes-v75`.

| Check | Before | After | Result |
|---|---|---|---|
| F0 main column @1194/1024/1368 coarse | 268 / 213 / 268 px | 1194 / 1024 / 1368 px (full width) | ✅ |
| F1 topbar controls inside viewport @390 | bell & "+" off-screen (left 404-498) | Aa 240-284, bell 288-332, "+" 336-380 | ✅ |
| F2 modal footer background @390 | rgba(0,0,0,0) (transparent) | rgb(255, 255, 255) | ✅ |
| F3 document overflow @280 (login/app) | 40 px clipped | 0 / 0 px | ✅ |
| F4 row-action tap targets | 38×44 | 44×44 | ✅ |
| F4-full every tap target ≥44 px @390 (V75) | 8–11 small targets per touch view | dashboard: 0, members: 0, attendance: 0, dutyHours: 0, monthlyReport: 0, accounts: 0 | ✅ |
| F4 login tabs @390 (V75) | 147–182×42 | 162×44 / 162×44 | ✅ |
| F5 inputs <16px on touch | 17 | 0 | ✅ |
| F9 shared shell-layout contract (V75) | query duplicated in 4 JS files (one stale copy caused F0) | `LSOShellLayout` present; isMobileShell true @1194-coarse / false @1920-desktop | ✅ |
| F7 hamburger aria-expanded open/closed | null / null | true / false (controls=sidebar) | ✅ |
| F8 toast region pointer-events | auto (blocked clicks) | none | ✅ |

Post-fix screenshots: `results/shots/FIXED-F0-*-coarse.png`, `FIXED-F1-topbar-390.png`, `FIXED-F2-modal-footer-390.png`, `FIXED-F3-login-280.png`.

The full 17-device matrix below was re-run **after** the fixes (sections 2 and 7).

### 6.1 V76 fix (F10) — applied 2026-09-13, verification status

Changed files: `lso-ui-bundle-v73.css` (V76 layer appended), `responsive-audit/harness.js` (drawer gates re-wired to `LSOShellLayout`), `responsive-audit/verify-fixes.js` (F10 probe at 1194/1024/1368 + desktop control), `responsive-audit/ci-check.js` (guards G9/G10), `index.html` + `pwa-enterprise-v41.js` + `service-worker-enterprise-v41.js` + `service-worker.js` (cache keys → `20260913-drawer-toggle-fix-v76`).

> **Cache-key correction.** V74/V75 bumped `service-worker.js`, but `index.html` loads `pwa-enterprise-v41.js`, which registers **`service-worker-enterprise-v41.js`** — a different worker whose `CACHE_VERSION` was still `lso-website-enterprise-v82-all-roles-supabase-r1`. V76 bumps the worker that is actually registered (and keeps the legacy one on the same marker so `pwa-enterprise-v41.js`'s purge filter stays coherent). That worker serves same-origin `.css/.js/.html` **network-first**, so the new stylesheet is picked up on the next load.

| Check | Before | After | Method | Result |
|---|---|---|---|---|
| `.mobile-menu` computed `display` @1194/1024/1368 coarse | `none` (all three) | `inline-grid` (all three) | static cascade resolution of the shipped stylesheet | ✅ |
| `.mobile-menu` computed `display` @280…768 coarse | `inline-grid` | `inline-grid` (unchanged) | static cascade resolution | ✅ |
| `.sidebar` `position` on coarse profiles | `fixed` (off-canvas) | `fixed` (unchanged — the drawer itself was already correct) | static cascade resolution | ✅ |
| mouse profiles (1280/1366/1920/2560) | toggle `none`, sidebar `sticky` | toggle `none`, sidebar `sticky` (unchanged) | static cascade resolution | ✅ G10 |
| harness drawer gate | local `matchMedia('(max-width: 920px)')` in 3 places | `LSOShellLayout.isMobileShell()` in all 3 | code inspection + `node --check` | ✅ |
| guards G9/G10 catch the defect | — | pre-fix fixture → **24 G9 violations, exit 1**; post-fix fixture → all guards green, exit 0 | `ci-check.js` run against synthetic `results.json` / `fix-verification.json` fixtures | ✅ |

**Not re-measured in a browser.** The environment where V76 was written has no Chromium and cannot install one (the Playwright download CDN and the Debian package mirrors are both unreachable; only the npm registry responds), so `npm run ci` — the 17-device matrix, the F10 probe and the real tap hit-tests — **has not been re-run**. The CSS claims above come from resolving the shipped cascade statically (parse the stylesheet, evaluate every enclosing `@media` per device profile, resolve specificity/`!important`/source order), which is conclusive for `display`/`position` but says nothing about painted geometry. §2 and §7 therefore still show the pre-V76 measurements for the three affected profiles. Re-run `cd responsive-audit && npm run ci` wherever a browser is available before treating F10 as re-verified; G9/G10 will fail the build if the fix regresses.

## 7. Appendix — per-device measurements (post-fix run)

### Galaxy Fold (cover screen) (280×653) • touch

| View | H-overflow | Real clipping | Off-screen nodes | Tap<44 | Tap<24 | Inputs<16px | Scroll containers |
|---|---|---|---|---|---|---|---|
| dashboardView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| membersView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| attendanceView | 0 | 0 | 8 | 0 | 0 | 0 | 17 |
| dutyHoursView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| monthlyReportView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| accountsView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| contractView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| interviewView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| dataView | 0 | 0 | 8 | 0 | 0 | 0 | 3 |
| systemHealthView | 0 | 0 | 8 | 0 | 0 | 0 | 4 |

- Drawer: opens true • backdrop true • scroll-lock true • focus→sidebar-close • 10 targets (min 45px) • closes true • scroll restored true • Esc true • backdrop-tap false • hamburger ARIA-expanded: false
- Member modal: fits true • close clickable true • closes true • scroll lock released true
- Orientation flip: landscape overflow 0px • lock leak false • restored true (shell `block`)
- Console/page errors: 0/0

### iPhone SE 1st gen (smallest common iOS) (320×568) • touch

| View | H-overflow | Real clipping | Off-screen nodes | Tap<44 | Tap<24 | Inputs<16px | Scroll containers |
|---|---|---|---|---|---|---|---|
| dashboardView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| membersView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| attendanceView | 0 | 0 | 8 | 0 | 0 | 0 | 17 |
| dutyHoursView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| monthlyReportView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| accountsView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| contractView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| interviewView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| dataView | 0 | 0 | 8 | 0 | 0 | 0 | 4 |
| systemHealthView | 0 | 0 | 8 | 0 | 0 | 0 | 4 |

- Drawer: opens true • backdrop true • scroll-lock true • focus→sidebar-close • 10 targets (min 45px) • closes true • scroll restored true • Esc true • backdrop-tap false • hamburger ARIA-expanded: false
- Member modal: fits true • close clickable true • closes true • scroll lock released true
- Orientation flip: landscape overflow 0px • lock leak false • restored true (shell `block`)
- Console/page errors: 0/0

### Typical Android phone (360dp) (360×740) • touch

| View | H-overflow | Real clipping | Off-screen nodes | Tap<44 | Tap<24 | Inputs<16px | Scroll containers |
|---|---|---|---|---|---|---|---|
| dashboardView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| membersView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| attendanceView | 0 | 0 | 8 | 0 | 0 | 0 | 17 |
| dutyHoursView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| monthlyReportView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| accountsView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| contractView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| interviewView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| dataView | 0 | 0 | 8 | 0 | 0 | 0 | 4 |
| systemHealthView | 0 | 0 | 8 | 0 | 0 | 0 | 2 |

- Drawer: opens true • backdrop true • scroll-lock true • focus→sidebar-close • 10 targets (min 45px) • closes true • scroll restored true • Esc true • backdrop-tap false • hamburger ARIA-expanded: false
- Member modal: fits true • close clickable true • closes true • scroll lock released true
- Orientation flip: landscape overflow 0px • lock leak false • restored true (shell `block`)
- Console/page errors: 0/0

### iPhone 14 / 15 (390dp) (390×844) • touch

| View | H-overflow | Real clipping | Off-screen nodes | Tap<44 | Tap<24 | Inputs<16px | Scroll containers |
|---|---|---|---|---|---|---|---|
| dashboardView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| membersView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| attendanceView | 0 | 0 | 8 | 0 | 0 | 0 | 14 |
| dutyHoursView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| monthlyReportView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| accountsView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| contractView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| interviewView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| dataView | 0 | 0 | 8 | 0 | 0 | 0 | 4 |
| systemHealthView | 0 | 0 | 8 | 0 | 0 | 0 | 3 |

- Drawer: opens true • backdrop true • scroll-lock true • focus→sidebar-close • 10 targets (min 45px) • closes true • scroll restored true • Esc true • backdrop-tap false • hamburger ARIA-expanded: false
- Member modal: fits true • close clickable true • closes true • scroll lock released true
- Orientation flip: landscape overflow 0px • lock leak false • restored true (shell `block`)
- Console/page errors: 0/0

### Pixel 7 (412dp) (412×915) • touch

| View | H-overflow | Real clipping | Off-screen nodes | Tap<44 | Tap<24 | Inputs<16px | Scroll containers |
|---|---|---|---|---|---|---|---|
| dashboardView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| membersView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| attendanceView | 0 | 0 | 8 | 0 | 0 | 0 | 13 |
| dutyHoursView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| monthlyReportView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| accountsView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| contractView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| interviewView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| dataView | 0 | 0 | 8 | 0 | 0 | 0 | 4 |
| systemHealthView | 0 | 0 | 8 | 0 | 0 | 0 | 2 |

- Drawer: opens true • backdrop true • scroll-lock true • focus→sidebar-close • 10 targets (min 45px) • closes true • scroll restored true • Esc true • backdrop-tap false • hamburger ARIA-expanded: false
- Member modal: fits true • close clickable true • closes true • scroll lock released true
- Orientation flip: landscape overflow 0px • lock leak false • restored true (shell `block`)
- Console/page errors: 0/0

### iPhone 15 Pro Max (430dp) (430×932) • touch

| View | H-overflow | Real clipping | Off-screen nodes | Tap<44 | Tap<24 | Inputs<16px | Scroll containers |
|---|---|---|---|---|---|---|---|
| dashboardView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| membersView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| attendanceView | 0 | 0 | 8 | 0 | 0 | 0 | 14 |
| dutyHoursView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| monthlyReportView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| accountsView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| contractView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| interviewView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| dataView | 0 | 0 | 8 | 0 | 0 | 0 | 4 |
| systemHealthView | 0 | 0 | 8 | 0 | 0 | 0 | 4 |

- Drawer: opens true • backdrop true • scroll-lock true • focus→sidebar-close • 10 targets (min 45px) • closes true • scroll restored true • Esc true • backdrop-tap false • hamburger ARIA-expanded: false
- Member modal: fits true • close clickable true • closes true • scroll lock released true
- Orientation flip: landscape overflow 0px • lock leak false • restored true (shell `block`)
- Console/page errors: 0/0

### iPhone 14 landscape (844×390) • touch

| View | H-overflow | Real clipping | Off-screen nodes | Tap<44 | Tap<24 | Inputs<16px | Scroll containers |
|---|---|---|---|---|---|---|---|
| dashboardView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| membersView | 0 | 0 | 8 | 0 | 0 | 0 | 28 |
| attendanceView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| dutyHoursView | 0 | 0 | 8 | 0 | 0 | 0 | 42 |
| monthlyReportView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| accountsView | 0 | 0 | 8 | 0 | 0 | 0 | 38 |
| contractView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| interviewView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| dataView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| systemHealthView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |

- Drawer: opens true • backdrop true • scroll-lock true • focus→sidebar-close • 10 targets (min 45px) • closes true • scroll restored true • Esc true • backdrop-tap false • hamburger ARIA-expanded: false
- Member modal: fits true • close clickable true • closes true • scroll lock released true
- Orientation flip: landscape overflow 0px • lock leak false • restored true (shell `block`)
- Console/page errors: 0/0

### Pixel 7 landscape (915×412) • touch

| View | H-overflow | Real clipping | Off-screen nodes | Tap<44 | Tap<24 | Inputs<16px | Scroll containers |
|---|---|---|---|---|---|---|---|
| dashboardView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| membersView | 0 | 0 | 8 | 0 | 0 | 0 | 48 |
| attendanceView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| dutyHoursView | 0 | 0 | 8 | 0 | 0 | 0 | 30 |
| monthlyReportView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| accountsView | 0 | 0 | 8 | 0 | 0 | 0 | 38 |
| contractView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| interviewView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| dataView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| systemHealthView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |

- Drawer: opens true • backdrop true • scroll-lock true • focus→sidebar-close • 10 targets (min 45px) • closes true • scroll restored true • Esc true • backdrop-tap false • hamburger ARIA-expanded: false
- Member modal: fits true • close clickable true • closes true • scroll lock released true
- Orientation flip: landscape overflow 0px • lock leak false • restored true (shell `block`)
- Console/page errors: 0/0

### iPad mini portrait (744dp) (744×1133) • touch

| View | H-overflow | Real clipping | Off-screen nodes | Tap<44 | Tap<24 | Inputs<16px | Scroll containers |
|---|---|---|---|---|---|---|---|
| dashboardView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| membersView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| attendanceView | 0 | 0 | 8 | 0 | 0 | 0 | 6 |
| dutyHoursView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| monthlyReportView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| accountsView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| contractView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| interviewView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| dataView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| systemHealthView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |

- Drawer: opens true • backdrop true • scroll-lock true • focus→sidebar-close • 10 targets (min 45px) • closes true • scroll restored true • Esc true • backdrop-tap false • hamburger ARIA-expanded: false
- Member modal: fits true • close clickable true • closes true • scroll lock released true
- Orientation flip: landscape overflow 0px • lock leak false • restored true (shell `block`)
- Console/page errors: 0/0

### iPad 9.7/10.2 portrait (768dp) (768×1024) • touch

| View | H-overflow | Real clipping | Off-screen nodes | Tap<44 | Tap<24 | Inputs<16px | Scroll containers |
|---|---|---|---|---|---|---|---|
| dashboardView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| membersView | 0 | 0 | 8 | 0 | 0 | 0 | 28 |
| attendanceView | 0 | 0 | 8 | 0 | 0 | 0 | 26 |
| dutyHoursView | 0 | 0 | 8 | 0 | 0 | 0 | 30 |
| monthlyReportView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| accountsView | 0 | 0 | 8 | 0 | 0 | 0 | 70 |
| contractView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| interviewView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| dataView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| systemHealthView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |

- Drawer: opens true • backdrop true • scroll-lock true • focus→sidebar-close • 10 targets (min 45px) • closes true • scroll restored true • Esc true • backdrop-tap false • hamburger ARIA-expanded: false
- Member modal: fits true • close clickable true • closes true • scroll lock released true
- Orientation flip: landscape overflow 0px • lock leak false • restored true (shell `block`)
- Console/page errors: 0/0

### iPad Pro 11" landscape (1194dp) (1194×834) • touch

| View | H-overflow | Real clipping | Off-screen nodes | Tap<44 | Tap<24 | Inputs<16px | Scroll containers |
|---|---|---|---|---|---|---|---|
| dashboardView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| membersView | 0 | 0 | 8 | 0 | 0 | 0 | 28 |
| attendanceView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| dutyHoursView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| monthlyReportView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| accountsView | 0 | 0 | 8 | 0 | 0 | 0 | 70 |
| contractView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| interviewView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| dataView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| systemHealthView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
- Member modal: fits true • close clickable true • closes true • scroll lock released true
- Orientation flip: landscape overflow 0px • lock leak false • restored true (shell `block`)
- Console/page errors: 0/0

### iPad Pro 12.9" portrait (1024dp) (1024×1366) • touch

| View | H-overflow | Real clipping | Off-screen nodes | Tap<44 | Tap<24 | Inputs<16px | Scroll containers |
|---|---|---|---|---|---|---|---|
| dashboardView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| membersView | 0 | 0 | 8 | 0 | 0 | 0 | 28 |
| attendanceView | 0 | 0 | 8 | 0 | 0 | 0 | 1 |
| dutyHoursView | 0 | 0 | 8 | 0 | 0 | 0 | 42 |
| monthlyReportView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| accountsView | 0 | 0 | 8 | 0 | 0 | 0 | 40 |
| contractView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| interviewView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| dataView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| systemHealthView | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
- Member modal: fits true • close clickable true • closes true • scroll lock released true
- Orientation flip: landscape overflow 0px • lock leak false • restored true (shell `block`)
- Console/page errors: 0/0

### Surface Pro / touch laptop (1368dp) (1368×912) • touch

| View | H-overflow | Real clipping | Off-screen nodes | Tap<44 | Tap<24 | Inputs<16px | Scroll containers |
|---|---|---|---|---|---|---|---|
| dashboardView | -10 | 0 | 8 | 0 | 0 | 0 | 0 |
| membersView | -10 | 0 | 8 | 0 | 0 | 0 | 28 |
| attendanceView | -10 | 0 | 8 | 0 | 0 | 0 | 0 |
| dutyHoursView | -10 | 0 | 8 | 0 | 0 | 0 | 0 |
| monthlyReportView | -10 | 0 | 8 | 0 | 0 | 0 | 0 |
| accountsView | -10 | 0 | 8 | 0 | 0 | 0 | 56 |
| contractView | -10 | 0 | 8 | 0 | 0 | 0 | 0 |
| interviewView | -10 | 0 | 8 | 0 | 0 | 0 | 0 |
| dataView | -10 | 0 | 8 | 0 | 0 | 0 | 0 |
| systemHealthView | -10 | 0 | 8 | 0 | 0 | 0 | 0 |
- Member modal: fits true • close clickable true • closes true • scroll lock released true
- Orientation flip: landscape overflow 0px • lock leak false • restored true (shell `block`)
- Console/page errors: 0/0

### Small laptop 1280x720 (1280×720) • mouse/trackpad

| View | H-overflow | Real clipping | Off-screen nodes | Tap<44 | Tap<24 | Inputs<16px | Scroll containers |
|---|---|---|---|---|---|---|---|
| dashboardView | -10 | 0 | 0 | — | 0 | 1 | 0 |
| membersView | -10 | 0 | 8 | — | 0 | 4 | 28 |
| attendanceView | -10 | 0 | 0 | — | 0 | 2 | 1 |
| dutyHoursView | -10 | 0 | 0 | — | 0 | 17 | 42 |
| monthlyReportView | -10 | 0 | 0 | — | 0 | 8 | 0 |
| accountsView | -10 | 0 | 8 | — | 0 | 2 | 41 |
| contractView | -10 | 0 | 0 | — | 0 | 7 | 0 |
| interviewView | -10 | 0 | 0 | — | 0 | 5 | 0 |
| dataView | -10 | 0 | 0 | — | 0 | 0 | 0 |
| systemHealthView | -10 | 0 | 0 | — | 0 | 0 | 0 |
- Member modal: fits true • close clickable true • closes true • scroll lock released true
- Console/page errors: 0/0

### Common laptop 1366x768 (1366×768) • mouse/trackpad

| View | H-overflow | Real clipping | Off-screen nodes | Tap<44 | Tap<24 | Inputs<16px | Scroll containers |
|---|---|---|---|---|---|---|---|
| dashboardView | -10 | 0 | 0 | — | 0 | 1 | 0 |
| membersView | -10 | 0 | 8 | — | 0 | 4 | 48 |
| attendanceView | -10 | 0 | 0 | — | 0 | 2 | 1 |
| dutyHoursView | -10 | 0 | 0 | — | 0 | 17 | 1 |
| monthlyReportView | -10 | 0 | 0 | — | 0 | 8 | 0 |
| accountsView | -10 | 0 | 8 | — | 0 | 2 | 38 |
| contractView | -10 | 0 | 0 | — | 0 | 7 | 0 |
| interviewView | -10 | 0 | 0 | — | 0 | 5 | 0 |
| dataView | -10 | 0 | 0 | — | 0 | 0 | 0 |
| systemHealthView | -10 | 0 | 0 | — | 0 | 0 | 0 |
- Member modal: fits true • close clickable true • closes true • scroll lock released true
- Console/page errors: 0/0

### Desktop 1920x1080 (1920×1080) • mouse/trackpad

| View | H-overflow | Real clipping | Off-screen nodes | Tap<44 | Tap<24 | Inputs<16px | Scroll containers |
|---|---|---|---|---|---|---|---|
| dashboardView | -10 | 0 | 0 | — | 0 | 1 | 0 |
| membersView | -10 | 0 | 0 | — | 0 | 4 | 1 |
| attendanceView | -10 | 0 | 0 | — | 0 | 2 | 0 |
| dutyHoursView | -10 | 0 | 0 | — | 0 | 17 | 0 |
| monthlyReportView | -10 | 0 | 0 | — | 0 | 8 | 0 |
| accountsView | -10 | 0 | 0 | — | 0 | 2 | 0 |
| contractView | -10 | 0 | 0 | — | 0 | 7 | 0 |
| interviewView | -10 | 0 | 0 | — | 0 | 5 | 0 |
| dataView | -10 | 0 | 0 | — | 0 | 0 | 0 |
| systemHealthView | -10 | 0 | 0 | — | 0 | 0 | 0 |
- Member modal: fits true • close clickable true • closes true • scroll lock released true
- Console/page errors: 0/0

### Ultra-wide 2560x1080 (2560×1080) • mouse/trackpad

| View | H-overflow | Real clipping | Off-screen nodes | Tap<44 | Tap<24 | Inputs<16px | Scroll containers |
|---|---|---|---|---|---|---|---|
| dashboardView | -10 | 0 | 0 | — | 0 | 1 | 0 |
| membersView | -10 | 0 | 0 | — | 0 | 4 | 0 |
| attendanceView | -10 | 0 | 0 | — | 0 | 2 | 0 |
| dutyHoursView | -10 | 0 | 0 | — | 0 | 17 | 0 |
| monthlyReportView | -10 | 0 | 0 | — | 0 | 8 | 0 |
| accountsView | -10 | 0 | 0 | — | 0 | 2 | 0 |
| contractView | -10 | 0 | 0 | — | 0 | 7 | 0 |
| interviewView | -10 | 0 | 0 | — | 0 | 5 | 0 |
| dataView | -10 | 0 | 0 | — | 0 | 0 | 0 |
| systemHealthView | -10 | 0 | 0 | — | 0 | 0 | 0 |
- Member modal: fits true • close clickable true • closes true • scroll lock released true
- Console/page errors: 0/0
