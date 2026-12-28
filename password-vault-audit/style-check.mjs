/* ============================================================================
   LSO V123 — Account Password Vault stylesheet check.

   Parses account-password-vault-v123.css with a real CSS parser and confirms
   that every rule the module renders against is present, and that the .sr-only
   utility really hides its content.
   ============================================================================ */
import { JSDOM } from 'jsdom';
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? '[PASS]' : '[FAIL]'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const css = fs.readFileSync(path.join(ROOT, 'account-password-vault-v123.css'), 'utf8');
const dom = new JSDOM(`<!DOCTYPE html><html><head><style>${css}</style></head><body></body></html>`);
const sheet = dom.window.document.styleSheets[0];
const rules = [...sheet.cssRules];

check('The stylesheet parses without errors', rules.length > 30, `${rules.length} rules`);

const selectors = rules
  .flatMap((rule) => String(rule.selectorText || '').split(','))
  .map((name) => name.trim())
  .filter(Boolean);
const required = [
  '.account-password-vault-host',
  '.vault-shell',
  '.vault-locked',
  '.vault-unlocked',
  '.vault-shell-head',
  '.vault-title',
  '.vault-notice',
  '.vault-unlock-form',
  '.vault-message',
  '.vault-message-error',
  '.vault-account-list',
  '.vault-account-card',
  '.vault-account-head',
  '.vault-account-identity',
  '.vault-account-facts',
  '.vault-fact',
  '.vault-hash',
  '.vault-hash-open',
  '.vault-fact-actions',
  '.vault-check',
  '.vault-check-input',
  '.vault-check-result',
  '.vault-check-ok',
  '.vault-check-bad',
  '.vault-account-tools',
  '.vault-reset-form',
  '.vault-reset-input',
  '.vault-reset-actions',
  '.vault-reset-confirm',
  '.vault-audit',
  '.vault-audit-title',
  '.vault-audit-list',
  '.vault-audit-entry',
  '.vault-empty',
  '.sr-only'
];
const missing = required.filter((name) => !selectors.includes(name));
check('Every rule the vault renders against exists', missing.length === 0, missing.join(', '));

const srOnly = rules.find((rule) => rule.selectorText === '.sr-only');
check('.sr-only really hides its content',
  Boolean(srOnly)
  && /position:\s*absolute/.test(srOnly.cssText)
  && /clip:\s*rect\(0,\s*0,\s*0,\s*0\)/.test(srOnly.cssText)
  && /clip-path:\s*inset\(50%\)/.test(srOnly.cssText));

const responsive = rules.filter((rule) => rule.conditionText || rule.media);
check('The stylesheet has a responsive layer', responsive.length > 0, `${responsive.length} media rules`);

const passed = results.filter((item) => item.ok).length;
console.log(`\n${passed}/${results.length} style checks passed.`);
process.exit(passed === results.length ? 0 : 1);
