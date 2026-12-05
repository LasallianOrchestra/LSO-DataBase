# Attendance loop audit — reproduction harness (V83)

Headless regression harness for the "attendance keeps refreshing by itself and
cannot be saved" defect. It loads the **real** `../index.html` with the **real**
scripts, signs in as an Administrator through the real login form against the
Supabase RPC mock borrowed from `../responsive-audit/`, seeds a month of
attendance, and then measures what a background refresh does to the roster.

## Run

```bash
npm install jsdom@24            # only dependency
node harness.js <scenario>
```

| Scenario | What it does |
| --- | --- |
| `draft` | Mark rows on a Draft month, then idle — default |
| `noisy` | Same, while another device saves to the shared DB every second |
| `finalized` | Record, review and finalize the month first |
| `finalized-loa` | Finalized month plus an approved LOA row |
| `save` | Mark, press Save, and re-check after the cloud round-trip |
| `smoke` | Walk every view, then confirm attendance can still be saved |

Useful overrides: `LSO_MEASURE_MS` (window length, default 12000),
`LSO_VERBOSE=1` (forward page console output).

## What it reports

* `roster DOM rebuilds` — how often `#attendanceRosterBody` was replaced
  (each rebuild is a chance to destroy unsaved input);
* `user input before/after wait` — whether the officer's unsaved marks survived;
* `unsaved indicator` — text of the V83 unsaved-changes banner;
* `localStorage writes` / `lso events` — write and refresh traffic;
* page errors.

## Expected result on the fixed build

Unsaved marks survive every scenario, a row that the officer did not touch still
picks up the other device's change, and rebuild counts stay at 0–1 per 12 s
instead of one per background event.

> The mock (`../responsive-audit/mock-supabase.js`) is patched at load time so
> `lso_update_state*` returns and persists the full state row, exactly like the
> production SQL functions. Without that patch the client sees a permanent
> local/remote divergence and appears to loop.

## Companion scripts (V91 defect fixes)

| Script | What it does |
| --- | --- |
| `diagnose.js [Role]` | 11 checks + a 15-button sweep of the create/save/verify flow for one role (Administrator, General Secretary, Membership, Staff Account). Administrator/GS/Membership expect 11/11; Staff expects 8/10 (create/save correctly denied). |
| `lifecycle.js` | P1–P7 month lifecycle as Administrator (29/29): create → save every roster → review → finalize/archive → reopen → tab/group/semester round-trips → no stuck backdrop/inert shell. |
| `scenarios.js [all\|scenario]` | Eight injected-state scenarios that reproduce and then verify the three reported attendance defects plus the orphan-finalization lock: `s1-broken-payload` (empty permission row + website safety net), `s2-healthy-payload`, `s3-review-nonadmin` / `s7-review-admin` (month lock + Admin escape), `s4-archive-tab`, `s5-draft-lost` (unsaved mark vs. remote rebuild), `s6-verified-nonadmin`, `s8-orphan-finalized` (Finalized month record with no archived copy must self-repair to Draft — pre-fix it reproduced the exact `Reopen the selected month before creating an activity.` lock on a month that is not in the archive). Every scenario must report 100 % after the fix. |

Run them with the same `node <script>` pattern as `harness.js`; they share the
jsdom dependency and the `responsive-audit` Supabase RPC mock.
