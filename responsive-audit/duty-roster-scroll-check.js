/* Duty Hours roster touch-scroll check (F11).
   ---------------------------------------------------------------------------
   Drives the REAL application (../index.html) in a locally launched Chromium
   (same Supabase mock as harness.js) and verifies the two Duty Hours roster
   lists — Trainee Period ("Training Stage") and Probationary Period
   ("Evaluation Stage") — are genuinely SCROLLABLE on iPad-class devices:

     D1  computed overflow-y resolves to a scroll surface (auto/scroll)
     D2  the list actually scrolls (programmatic scrollTop moves) and its
         content overflows the box (12 trainee / 11 probationary seed rows)
     D3  the LAST member row is reachable by scrolling inside the card
         (the card clips with overflow:hidden — pre-fix the rows below the
         430px cap were painted past the card edge with no scroll surface)
     D4  the page itself still scrolls (the mobile shell contract is intact)
     D5  no console/page errors

   Root cause under test: mobile-shell-scroll-v37.css (loaded last) forces
   `overflow-y: visible !important` on `.duty-roster-list` at
   `(max-width: 920px), (pointer: coarse)` while duty-roster-layout.css keeps
   `max-height: 430px !important` on the more specific
   `.duty-roster-card > .duty-roster-list` — the list is capped at 430px with
   NO scroll surface inside an `overflow: hidden` card, so entries below the
   cap are unreachable on iPads (computers keep `overflow-y: auto` and work).

   Usage:  node duty-roster-scroll-check.js        (needs npm run serve + this
           script launches its own Chromium; LSO_URL overrides the app URL)
   Exit code: non-zero on any violation. Screenshots: results/shots/.
*/
'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const sparticuz = require('@sparticuz/chromium').default;
const seed = require('./seed');
const { buildShim } = require('./mock-supabase');

const OUT = process.env.LSO_AUDIT_OUT || path.join(__dirname, 'results');
const SHOTS = path.join(OUT, 'shots');
const BASE = process.env.LSO_URL || 'http://127.0.0.1:8080/index.html';
const LD = process.env.LSO_CHROMIUM_LIB || '/tmp/al2023/lib';
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
const check = (label, ok, detail = '') => {
  results.push({ label, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
};

/* Coarse pointer (iPad-class): primary pointer = coarse, no hover. */
const COARSE_BLINK = '--blink-settings=primaryPointerType=1,availablePointerTypes=1,primaryHoverType=2,availableHoverTypes=2';

const IPAD_PROFILES = [
  { id: 'ipad-9', label: 'iPad 9 portrait (768×1024)', w: 768, h: 1024, touch: true },
  { id: 'ipad-pro-129', label: 'iPad Pro 12.9 portrait (1024×1366)', w: 1024, h: 1366, touch: true },
  { id: 'ipad-pro-11-land', label: 'iPad Pro 11 landscape (1194×834)', w: 1194, h: 834, touch: true }
];
const DESKTOP = { id: 'desktop-1440', label: 'Desktop mouse (1440×900)', w: 1440, h: 900, touch: false };

async function launch(extraArgs) {
  const executablePath = await sparticuz.executablePath();
  // Minimal hosts (containers) may lack system NSS (libnss3/libnspr4).
  // @sparticuz/chromium ships AL2023 builds — inflate them on demand.
  if (!fs.existsSync(LD)) {
    try {
      const { inflate } = require('@sparticuz/chromium');
      await inflate(path.join(__dirname, 'node_modules/@sparticuz/chromium/bin/al2023.tar.br'));
    } catch { /* host provides its own NSS */ }
  }
  const env = { ...process.env };
  if (fs.existsSync(LD)) env.LD_LIBRARY_PATH = [LD, env.LD_LIBRARY_PATH].filter(Boolean).join(':');
  return chromium.launch({
    executablePath,
    args: [...sparticuz.args, ...extraArgs],
    headless: true,
    env
  });
}

async function openDutyView(browser, device, shimSource) {
  const context = await browser.newContext({
    viewport: { width: device.w, height: device.h },
    deviceScaleFactor: 1,
    isMobile: Boolean(device.touch),
    hasTouch: Boolean(device.touch),
    serviceWorkers: 'block',
    locale: 'en-US',
    timezoneId: 'Asia/Manila'
  });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text().slice(0, 200)); });
  page.on('pageerror', (err) => errors.push('pageerror: ' + String(err.message).slice(0, 200)));
  await page.route('**://cdn.jsdelivr.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: shimSource }));
  await page.route('**://*.supabase.co/**', (route) => route.abort());
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(1500);
  await page.fill('#loginUsername', 'lso.admin');
  await page.fill('#loginPassword', 'Sup3rSecret!');
  await page.click('.auth-submit');
  await page.waitForFunction(() => document.body.dataset.authenticated === 'true', null, { timeout: 25000 });
  // Members stream in after auth; the duty roster renders once on view open,
  // so wait for the member database before navigating or the lists stay empty.
  await page.waitForFunction(() => (window.LSOApp?.getMembers?.() || []).length >= 30, null, { timeout: 25000 });
  await page.waitForTimeout(800);

  // Navigate to Duty Hours. The duty script re-renders its rosters on the
  // nav-item CLICK listener (duty-hours-member-info-v14.js:1756) — calling
  // LSOApp.setView() alone switches the view but leaves the lists unrendered.
  const nav = await page.evaluate(() => {
    const item = document.querySelector('.nav-item[data-view="dutyHoursView"]');
    if (item) { item.click(); return 'click'; }
    if (window.LSOApp && typeof window.LSOApp.setView === 'function') { window.LSOApp.setView('dutyHoursView'); return 'api'; }
    return 'none';
  });
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    document.body.classList.remove('sidebar-open');
    document.querySelectorAll('.sidebar.open').forEach((el) => el.classList.remove('open'));
  });
  await page.waitForFunction(() => document.querySelector('.view.active:not(.hidden)')?.id === 'dutyHoursView', null, { timeout: 10000 });
  await page.waitForFunction(() =>
    document.querySelectorAll('#dutyTraineeRoster .duty-roster-person').length > 0 &&
    document.querySelectorAll('#dutyProbationaryRoster .duty-roster-person').length > 0,
  null, { timeout: 15000 });
  await page.waitForTimeout(600);
  return { context, page, errors, nav };
}

/* Measure one roster list: scroll surface, real scrolling, last-row
   reachability (scroll to bottom first — the card clips at its own edge). */
async function measureList(page, id) {
  return page.evaluate((listId) => {
    const el = document.getElementById(listId);
    if (!el) return { missing: true };
    const card = el.closest('.duty-roster-card');
    const cs = getComputedStyle(el);
    const cardCs = getComputedStyle(card);
    const rows = el.querySelectorAll('.duty-roster-person');
    const last = rows[rows.length - 1];

    // Force instant scrolling for the probe — a stylesheet `scroll-behavior:
    // smooth` would animate the assignment and the immediate read would see 0.
    const prevBehavior = el.style.scrollBehavior;
    el.style.scrollBehavior = 'auto';

    const startTop = el.scrollTop;
    el.scrollTop = 400;
    const moved = el.scrollTop - startTop;
    el.scrollTop = 0;

    // Reachability: after asking the list to scroll to its end, the last row
    // must sit inside the clipping card bounds (rects are viewport-relative,
    // so only the card's own edge matters — the card may be below the fold).
    el.scrollTop = el.scrollHeight;
    const lastRect = last ? last.getBoundingClientRect() : null;
    const cardRect = card.getBoundingClientRect();
    const lastReaches = Boolean(lastRect) && lastRect.bottom <= cardRect.bottom + 1;
    const clippedNoScroll = !lastReaches && moved <= 0;
    el.scrollTop = 0;

    return {
      missing: false,
      rows: rows.length,
      overflowY: cs.overflowY,
      maxHeight: cs.maxHeight,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      overflows: el.scrollHeight > el.clientHeight + 4,
      scrollMoved: moved,
      canScroll: moved > 40,
      lastReaches,
      clippedNoScroll,
      cardOverflow: cardCs.overflow,
      coarse: matchMedia('(pointer: coarse)').matches,
      pageScrolls: document.documentElement.scrollHeight > window.innerHeight + 50
    };
  }, id);
}

async function runProfile(browser, device, shimSource, tag) {
  console.log(`\n=== ${device.label} [${tag}] ===`);
  const { page, errors, nav } = await openDutyView(browser, device, shimSource);
  check(`${tag} duty view opened`, await page.evaluate(() => document.querySelector('.view.active:not(.hidden)')?.id === 'dutyHoursView'),
    `nav=${nav}`);

  const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  console.log(`    pointer:coarse = ${coarse}`);
  await page.screenshot({ path: path.join(SHOTS, `duty-roster-${tag}-${device.id}.png`), fullPage: false }).catch(() => {});

  for (const [id, name] of [['dutyTraineeRoster', 'trainee'], ['dutyProbationaryRoster', 'probationary']]) {
    const m = await measureList(page, id);
    if (m.missing) {
      check(`${tag} ${name} roster present`, false, `#${id} missing`);
      continue;
    }
    check(`${tag} ${name} roster has rows (test validity)`, m.rows >= 6, `rows=${m.rows}`);
    check(`${tag} ${name} roster overflow-y is a scroll surface`, m.overflowY === 'auto' || m.overflowY === 'scroll',
      `overflowY=${m.overflowY} maxH=${m.maxHeight} cardOverflow=${m.cardOverflow}`);
    check(`${tag} ${name} roster content overflows its box`, m.overflows,
      `scrollH=${m.scrollHeight} clientH=${m.clientHeight}`);
    check(`${tag} ${name} roster actually scrolls`, m.canScroll,
      `scrollMoved=${m.scrollMoved} (overflowY=${m.overflowY})`);
    check(`${tag} ${name} last row reachable inside the card`, m.lastReaches,
      m.lastReaches ? `scrollH=${m.scrollHeight} clientH=${m.clientHeight}`
        : `CLIPPED — last row beyond card edge, canScroll=${m.canScroll} overflowY=${m.overflowY}`);
    check(`${tag} ${name} page still scrolls`, m.pageScrolls, '');
  }
  check(`${tag} no console/page errors`, errors.length === 0, errors.slice(0, 2).join(' || '));
  await page.context().close();
}

(async () => {
  const shimSource = buildShim(seed);

  // Coarse-pointer browser for the iPad profiles.
  const coarseBrowser = await launch([COARSE_BLINK]);
  try {
    for (const device of IPAD_PROFILES) await runProfile(coarseBrowser, device, shimSource, 'ipad');
  } finally {
    await coarseBrowser.close().catch(() => {});
  }

  // Fine-pointer desktop control (base stylesheet path must stay scrollable).
  const fineBrowser = await launch([]);
  try {
    await runProfile(fineBrowser, DESKTOP, shimSource, 'desktop');
  } finally {
    await fineBrowser.close().catch(() => {});
  }

  const failures = results.filter((item) => !item.ok);
  fs.writeFileSync(path.join(OUT, 'duty-roster-scroll-results.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
  console.log(`\n${results.length - failures.length}/${results.length} checks passed — results/duty-roster-scroll-results.json`);
  if (failures.length) console.log(`FAILED: ${failures.map((f) => f.label).join(' | ')}`);
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error('DUTY-SCROLL CHECK FAILURE', e); process.exit(2); });
