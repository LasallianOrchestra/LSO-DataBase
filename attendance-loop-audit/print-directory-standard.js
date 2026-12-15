/* Standard print verification for the Members → Print Directory conversion.
   The app-wide standard print preview (branding-print-fullbleed-v31.js) is:
     LSOBrand.printCss          → A4 portrait @page + shared heading/table look
     LSOBrand.printHeader       → .lso-document-heading block
     LSOBrand.printRuntimeScript→ paginates content onto official LSO template
                                   sheets (210 × 297 mm), then window.print()

   Checks:
   s1-survey        — every loaded HTML-print document uses the standard markers;
                      the Print Directory no longer ships the private folio system.
   s2-generator     — LSOMembersDirectoryPrint.generateHtml() emits the standard
                      skeleton (heading, report-note, section-title, flat record
                      heads + tables, sign, runtime) with no legacy folio markup.
   s3-runtime       — executing the generated document runs the standard runtime:
                      template sheets are created, content is moved into the page
                      safe area, body gets .lso-print-ready, window.print() fires.
                      (The preview page's mirror check lives inside s1-survey.)

   Every check PASS = correct behavior. */
const fs = require('fs');
const path = require('path');
const { JSDOM, ResourceLoader, VirtualConsole } = require('jsdom');

const seed = require('../responsive-audit/seed.js');
const { buildShim } = require('../responsive-audit/mock-supabase.js');

const ROOT = path.resolve(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function check(results, name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

async function waitFor(fn, timeoutMs = 3000, intervalMs = 100) {
  const start = Date.now();
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() - start >= timeoutMs) return null;
    await sleep(intervalMs);
  }
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

// ---------------------------------------------------------------------------
// s1 — static survey of every printable document in the loaded app
// ---------------------------------------------------------------------------
function runSurvey() {
  console.log('\n=== s1-survey ===');
  const results = [];

  // Full-standard HTML printers (printCss + printHeader + printRuntimeScript).
  const fullStandard = [
    'app-member-information-v5.js',        // Official Member Record
    'workflow-attendance-month-v6.js',     // semestral/monthly/calendar/event/individual attendance
    'duty-hours-member-info-v14.js',       // duty individual/overall/period/monthly
    'system-enterprise-v2.js',             // duty hours certification
    'members-directory-print-v1.js'        // Print Directory (converted this change)
  ];
  fullStandard.forEach((file) => {
    const src = read(file);
    const missing = [];
    if (!src.includes('LSOBrand?.printCss') && !src.includes('LSOBrand.printCss')) missing.push('printCss');
    if (!src.includes('printHeader')) missing.push('printHeader');
    if (!src.includes('printRuntimeScript')) missing.push('printRuntimeScript');
    check(results, `${file} uses the full standard`, missing.length === 0,
      missing.length ? `missing ${missing.join(', ')}` : 'printCss + printHeader + printRuntimeScript');
  });

  // Documented partial: self-attendance uses the standard heading only.
  const own = read('own-attendance-member-info-v1.js');
  check(results, 'own-attendance-member-info-v1.js uses the standard heading (documented partial)',
    own.includes('printHeader'),
    'partial: no printCss/printRuntimeScript (reported as a follow-up gap, not part of this change)');

  // PDF-medium documents are outside the HTML print standard.
  check(results, 'contract + monthly report print as PDF (different medium, N/A)',
    read('contract-maker-membership-v4.js').includes('PDFLib') &&
    read('monthly-report-print-v31.js').includes('PDFLib'),
    'both generate PDFs via pdf-lib, not HTML print previews');

  // The Print Directory must not ship the private folio system anymore.
  const dir = read('members-directory-print-v1.js');
  const legacy = [];
  if (/8\.5in|8\.5" x 13"|PAPER_WIDTH_IN/.test(dir)) legacy.push('folio paper (8.5×13)');
  if (dir.includes('lso-print-header') || dir.includes('lso-print-footer')) legacy.push('fixed header/footer bars');
  if (dir.includes('getOfficialAssetDataUri')) legacy.push('official header/footer asset loader');
  if (dir.includes('<article class="mp-card"')) legacy.push('tall mp-card wrapper (clips under the standard paginator)');
  if (dir.includes('mp-doc-head')) legacy.push('private mp-doc-head heading');
  check(results, 'Print Directory dropped the private folio system', legacy.length === 0,
    legacy.length ? `still present: ${legacy.join(', ')}` : 'no folio geometry, fixed bars, or card wrappers');

  // s4 (static half) — preview page mirrors the standard.
  const preview = read('members-directory-print-preview.html');
  const previewIssues = [];
  if (!preview.includes('branding-print-fullbleed-v31.js')) previewIssues.push('does not load the standard branding script');
  if (!preview.includes('lso-print-portrait')) previewIssues.push('missing lso-print-portrait body class');
  if (!preview.includes('printRuntimeScript')) previewIssues.push('does not run the standard runtime on print');
  if (/8\.5in|8\.5" x 13"/.test(preview)) previewIssues.push('still folio 8.5×13');
  if (preview.includes('lso-print-header') || preview.includes('lso-official-footer.png')) previewIssues.push('still uses fixed header/footer bars');
  check(results, 'members-directory-print-preview.html mirrors the standard', previewIssues.length === 0,
    previewIssues.length ? previewIssues.join('; ') : 'branding script + A4 standard + runtime print');

  return results;
}

// ---------------------------------------------------------------------------
// Live app boot (same recipe as the attendance/duty harnesses)
// ---------------------------------------------------------------------------
function buildDeps() {
  const shim = buildShim({ state: JSON.parse(JSON.stringify(seed.state)), accounts: seed.accounts })
    .replace('window.__mockRpcLog = [];', 'window.__mockRpcLog = []; window.__mockServer = SEED;')
    .replace(
      "case 'lso_update_state': case 'lso_update_state_v69': case 'lso_replace_state': return { ok: true, state: state() };",
      "case 'lso_update_state': case 'lso_update_state_v69': { SEED.state[params.p_column] = params.p_value; SEED.state.updated_at = new Date().toISOString(); return state(); }" +
      "case 'lso_replace_state': { SEED.state = params.p_state; SEED.state.updated_at = new Date().toISOString(); return state(); }"
    );

  const STUBS = `
try { Object.defineProperty(window, 'scrollTo', { value: function(){}, writable: true, configurable: true }); } catch(e) {}
try { Object.defineProperty(window, 'scrollBy', { value: function(){}, writable: true, configurable: true }); } catch(e) {}
if (typeof Element !== 'undefined') { Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || function(){}; }
if (typeof window.matchMedia !== 'function') { window.matchMedia = function(query){ return { matches: false, media: query, onchange: null, addListener(){}, removeListener(){}, addEventListener(){}, removeEventListener(){}, dispatchEvent(){ return false; } }; }; }
window.ResizeObserver = window.ResizeObserver || class { observe(){} unobserve(){} disconnect(){} };
window.IntersectionObserver = window.IntersectionObserver || class { observe(){} unobserve(){} disconnect(){} takeRecords(){ return []; } };
try { Object.defineProperty(window, 'confirm', { value: function(){ return true; }, writable: true, configurable: true }); } catch(e) {}
try { Object.defineProperty(window, 'alert', { value: function(){}, writable: true, configurable: true }); } catch(e) {}
try { Object.defineProperty(window, 'prompt', { value: function(){ return 'reason'; }, writable: true, configurable: true }); } catch(e) {}
if (!window.crypto) window.crypto = {};
if (!window.crypto.randomUUID) window.crypto.randomUUID = function(){ return 'uuid-' + Math.random().toString(16).slice(2) + Date.now().toString(16); };
if (!window.crypto.getRandomValues) window.crypto.getRandomValues = function(a){ for (let i=0;i<a.length;i++) a[i] = Math.floor(Math.random()*256); return a; };
`;

  class Loader extends ResourceLoader {
    fetch(url) {
      if (/cdn\.jsdelivr\.net/.test(url)) return Promise.resolve(Buffer.from(shim));
      if (url.startsWith('http://localhost/')) {
        const clean = decodeURIComponent(url.replace('http://localhost/', '').split('?')[0]);
        const p = path.join(ROOT, clean);
        if (p.startsWith(ROOT) && fs.existsSync(p) && fs.statSync(p).isFile() && /\.js$/i.test(p)) {
          return Promise.resolve(fs.readFileSync(p));
        }
        return Promise.resolve(Buffer.from(''));
      }
      return Promise.resolve(Buffer.from(''));
    }
  }

  const virtualConsole = new VirtualConsole();
  const jsdomErrors = [];
  virtualConsole.on('jsdomError', (e) => jsdomErrors.push(String(e?.message || e).split('\n')[0]));
  virtualConsole.on('error', () => {});

  const html = read('index.html').replace('<head>', '<head>\n<script>' + STUBS + '</script>');
  const dom = new JSDOM(html, {
    url: 'http://localhost/index.html',
    runScripts: 'dangerously',
    resources: new Loader(),
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      window.addEventListener('error', (event) => jsdomErrors.push(String(event.error?.stack || event.message)));
    }
  });
  return { dom, jsdomErrors };
}

async function runGeneratorChecks() {
  console.log('\n=== s2-generator ===');
  const { dom, jsdomErrors } = buildDeps();
  const win = dom.window;
  const doc = win.document;
  const results = [];
  let generatedHtml = '';

  try {
    await new Promise((resolve) => win.addEventListener('load', resolve, { once: true }));
    await sleep(300);

    doc.getElementById('loginUsername').value = 'lso.admin';
    doc.getElementById('loginPassword').value = 'Sup3rSecret!';
    doc.querySelector('.auth-submit')?.click();
    await waitFor(() => doc.body?.dataset.authenticated === 'true', 5000);
    check(results, 'login authenticated', doc.body?.dataset.authenticated === 'true');
    await sleep(1500);

    const api = win.LSOMembersDirectoryPrint;
    check(results, 'directory print API exposed', Boolean(api?.generateHtml));

    const members = (win.LSOApp?.getMembers?.() || []).slice(0, 2);
    check(results, 'sample members available', members.length === 2, `members=${members.length}`);

    generatedHtml = api.generateHtml('Membership Period', members, 'Verification • 2 records');

    // Standard markers
    check(results, 'standard A4 @page styles embedded', generatedHtml.includes('@page{size:A4 portrait'));
    check(results, 'standard document heading (printHeader) used',
      generatedHtml.includes('lso-document-heading') && generatedHtml.includes('Official Members Directory'));
    check(results, 'standard body class present', generatedHtml.includes('<body class="lso-print-portrait">'));
    check(results, 'standard pagination runtime embedded',
      generatedHtml.includes('lso-print-pages') && generatedHtml.includes('lso-page-template'));
    check(results, 'standard scope note + section title + signatories',
      generatedHtml.includes('report-note') &&
      generatedHtml.includes('section-title') &&
      generatedHtml.includes('sign mp-signatory'));

    // No legacy folio markup. Note: the STANDARD printCss carries a defensive
    // reset selector `.lso-print-header…{all:unset}`, so match legacy *elements*.
    const legacy = [];
    if (/8\.5in|8\.5" x 13"/.test(generatedHtml)) legacy.push('folio paper');
    if (generatedHtml.includes('<div class="lso-print-header') ||
        generatedHtml.includes('<div class="lso-print-footer')) legacy.push('fixed bars');
    if (generatedHtml.includes('mp-doc-head')) legacy.push('private heading');
    if (generatedHtml.includes('<article class="mp-card"')) legacy.push('tall card wrapper');
    check(results, 'no legacy folio markup in the generated document', legacy.length === 0,
      legacy.length ? legacy.join(', ') : 'clean');

    // Flat structure: heads + one table per section as direct siblings
    const heads = (generatedHtml.match(/class="mp-record-head"/g) || []).length;
    const detailTables = (generatedHtml.match(/class="mp-detail-table"/g) || []).length;
    check(results, 'flat record heads + one table per section (paginator-safe)',
      heads === 2 && detailTables === 10, `heads=${heads} detailTables=${detailTables} (want 2/10)`);
    check(results, 'summary table emitted bare (split-safe)',
      generatedHtml.includes('<table class="mp-table">'));
    check(results, 'member names rendered', members.every((m) => generatedHtml.includes(m.fullName)),
      members.map((m) => m.fullName).join(' | '));

    const realErrors = jsdomErrors.filter((e) => !/Could not load|Not implemented|resource/i.test(e));
    check(results, 'no jsdom errors while generating', realErrors.length === 0,
      realErrors.slice(0, 2).join(' | '));
  } catch (error) {
    check(results, 'generator checks ran without throwing', false, String(error?.stack || error).split('\n')[0]);
  } finally {
    dom.window.close();
  }
  return { results, generatedHtml };
}

async function runRuntimeChecks(generatedHtml) {
  console.log('\n=== s3-runtime ===');
  const results = [];
  if (!generatedHtml) {
    check(results, 'generated document available for runtime test', false, 'generator produced no HTML');
    return results;
  }

  const virtualConsole = new VirtualConsole();
  const errors = [];
  virtualConsole.on('jsdomError', (e) => errors.push(String(e?.message || e).split('\n')[0]));
  virtualConsole.on('error', () => {});

  const dom = new JSDOM(generatedHtml, {
    url: 'http://localhost/directory-print.html',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      window.__printCalled = false;
      window.print = () => { window.__printCalled = true; };
    }
  });
  const win = dom.window;
  const doc = win.document;

  try {
    await new Promise((resolve) => win.addEventListener('load', resolve, { once: true }));

    const page = await waitFor(() => doc.querySelector('.lso-print-page'), 3000);
    check(results, 'standard runtime created template sheet(s)', Boolean(page),
      `pages=${doc.querySelectorAll('.lso-print-page').length}`);

    const template = doc.querySelector('.lso-print-page .lso-page-template');
    check(results, 'official LSO template image placed on the sheet', Boolean(template),
      template ? `src=${String(template.getAttribute('src')).slice(0, 80)}` : 'missing');

    const content = doc.querySelector('.lso-print-page .lso-page-content');
    check(results, 'document content moved into the page safe area',
      Boolean(content) && content.children.length > 0,
      content ? `children=${content.children.length}` : 'no content node');

    check(results, 'body marked print-ready', doc.body.classList.contains('lso-print-ready'));

    check(results, 'legacy folio markup absent from runtime output',
      !doc.querySelector('.lso-print-header, .lso-print-footer, .mp-doc-head'));

    // jsdom never loads the template image; settle it so the runtime proceeds to print.
    const imgs = [...doc.querySelectorAll('img.lso-page-template')];
    imgs.forEach((img) => img.dispatchEvent(new win.Event('error')));
    const printed = await waitFor(() => win.__printCalled === true, 3000);
    check(results, 'window.print() invoked by the standard runtime', Boolean(printed));

    const realErrors = errors.filter((e) => !/Could not load|Not implemented|resource/i.test(e));
    check(results, 'no runtime errors in the print document', realErrors.length === 0,
      realErrors.slice(0, 2).join(' | '));
  } finally {
    dom.window.close();
  }
  return results;
}

(async () => {
  const all = [];
  all.push(...runSurvey());
  const gen = await runGeneratorChecks();
  all.push(...gen.results);
  all.push(...(await runRuntimeChecks(gen.generatedHtml)));

  console.log('\n================ SUMMARY ================');
  const failed = all.filter((r) => !r.ok);
  failed.forEach((r) => console.log(`FAIL ${r.name}${r.detail ? ` — ${r.detail}` : ''}`));
  console.log(`TOTAL: ${all.length - failed.length}/${all.length} passed`);
  process.exit(failed.length ? 1 : 0);
})();
