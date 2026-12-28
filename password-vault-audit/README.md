# LSO V123 — Account Password Vault verification suite

Two checks for the Administrator-only **Account Password Vault** added in V123.

| Command | What it does |
|---|---|
| `npm run style` | Parses `account-password-vault-v123.css` and confirms that every rule the vault renders against exists, that `.sr-only` really hides its content, and that the responsive layer is present. 4 checks. |
| `npm run database` | Runs `LSO_PASSWORD_VAULT_V123.sql` inside an embedded PostgreSQL engine (PGlite) on top of a copy of the production `lso_accounts` / `lso_sessions` shape, then exercises every vault function. 29 checks. |
| `npm run page` | Loads the **real** `index.html` with the **real** scripts in a headless browser (jsdom) against a Supabase RPC shim, signs in as the Administrator through the real login form and drives the vault. 41 checks. |
| `npm run audit` | Runs all three. |

```bash
cd password-vault-audit
npm install
npm run audit
```

`npm run page` accepts `admin`, `staff`, `patch` or `all` (default `all`):

```bash
node harness.js admin
node harness.js staff
node harness.js patch
```

## Notes

- The page harness replaces the vendored `supabase-js.min.js` with the shared
  mock in `../responsive-audit/mock-supabase.js`, and adds the seven vault
  RPCs with the same behaviour as the PostgreSQL functions.
- The database harness creates the `anon` and `authenticated` roles that
  Supabase provides, so the privilege checks in the installer are meaningful.
- The page harness ends with an explicit `process.exit()`, because the real
  page keeps polling the shared database and would otherwise hold the process
  open.
