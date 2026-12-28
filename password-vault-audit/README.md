# LSO V123 — Account Password Vault verification suite

Five checks for the Administrator-only **Account Password Vault** added in V123.

| Command | What it does |
|---|---|
| `npm run style` | Parses `account-password-vault-v123.css` and confirms that every rule the vault renders against exists, that `.sr-only` really hides its content, and that the responsive layer is present. 4 checks. |
| `npm run client` | Reads the shipped `cloud-staff-v8.js` and `account-password-vault-v123.js` and confirms the narrow client contract: one `window.LSOCloud.passwordVault` wrapper for exactly the seven vault functions, each sent under its own real RPC name, the database's own message kept, a missing or short token refused before the request, no fallback to the shared `rpc()` helper, and a vault screen that never touches the raw Supabase client. 15 checks. |
| `npm run database` | Runs `LSO_PASSWORD_VAULT_V123.sql` inside an embedded PostgreSQL engine (PGlite) on top of a copy of the production `lso_accounts` / `lso_sessions` shape, then exercises every vault function, including the member-and-trainee scope. 39 checks. |
| `npm run mock` | Drives the shared browser Supabase shim in `../responsive-audit/mock-supabase.js` directly, confirming it really models the vault's unlock / use / lock lifecycle, its member-and-trainee scope, its refusal of out-of-scope accounts and its password-free audit trail. 14 checks. |
| `npm run page` | Loads the **real** `index.html` with the **real** scripts in a headless browser (jsdom) against a Supabase RPC shim, signs in as the Administrator through the real login form and drives the vault. 51 checks. |
| `npm run audit` | Runs all five. |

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
  mock in `../responsive-audit/mock-supabase.js`. That mock delegates the
  seven vault RPCs to the richer test double in `harness.js`, so the vault
  behaviour under test is the same in both suites.
- The database harness creates the `anon` and `authenticated` roles that
  Supabase provides, so the privilege checks in the installer are meaningful.
- The page harness ends with an explicit `process.exit()`, because the real
  page keeps polling the shared database and would otherwise hold the process
  open.
- `responsive-audit/` is a separate suite: it drives the real page in a real
  Chromium over CDP and needs a browser on `localhost:9222`.
