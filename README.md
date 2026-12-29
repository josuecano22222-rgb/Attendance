# Attendance and Absence

Attendance tracking, leave management and monthly sheets. It runs as a **web app** (Node 22+) and as a **desktop app** (Electron), in English and Arabic (RTL). Data is stored locally in SQLite. Nothing is sent over the network.

## Web (run in a browser)

    npm start            # http://localhost:4000 (listens on 127.0.0.1 by default)
    HOST=0.0.0.0 npm start   # listen on all interfaces (only if you accept the exposure)
    npm run seed         # load demo data into data/attendance.sqlite

## Desktop (Electron)

    npm run desktop          # run the desktop app from source
    npm run desktop:dist:linux   # AppImage + deb  -> release/
    npm run desktop:dist:win     # NSIS installer (needs Windows or wine)
    npm run desktop:dist:mac     # DMG (needs macOS)

The desktop app starts the same backend on a random localhost port and opens it in a window. Its database is in the per-user data folder (for example `~/.config/Attendance and Absence/attendance.sqlite`). Set `ATTEND_USER_DATA` to use another folder.

Desktop security settings: `contextIsolation`, `sandbox` and `nodeIntegration: false`. External links open in the system browser. The app icon is in `build/icon.png`.

## Attendance codes

One record per employee per day, using these codes (cause shown in the app's status guide):

| Code | Meaning | Notes |
|---|---|---|
| `P` | Present | Marked by hand |
| `L` | Late | Present, arrived late |
| `A` | Absent | |
| `FP` | Full Permission | Authorised full-day permission |
| `HA` | Half Absent | Half present, half absent |
| `HP` | Half Day Leave | Written by a half-day leave application; can also be marked by hand |
| `LV` | On Leave | Written **only** by an approved leave application, never by hand |
| `S` | Sick | |
| `TA` | On Assignment | Present on duty away from the office |
| `TC` | Training Course | Present at training |

`P`, `L`, `TA` and `TC` count as present — for the dashboard and for the rule that leave cannot cover a worked day. Holidays and weekly offs warn before a manual record is saved on them (confirm to override), future dates are blocked unless enabled in Settings, and backdating is limited by Settings.

## Leave

- Leave types can be restricted by **marital status** (`Available to`: Everyone / Single / Married). An employee whose marital status is blank must have it set before they can use a restricted type, and allocations (direct or through a policy) are refused for ineligible employees.
- A policy row can carry a separate **married allocation**; married employees receive that amount instead of the base amount. Rows the employee is not eligible for are skipped. Neither amount may exceed the leave type maximum.
- Policies lock their rows after submission (only the name can change); draft policies can be edited or deleted.
- Approval writes one ledger entry and one `LV` (or `HP` for a half-day) attendance record per counted day, skipping weekly offs and holidays unless the type includes them. Cancelling reverses the ledger entry and restores any record the leave had replaced. Self-approval is blocked when the setting is on.

## Employees and bulk edit

Employees carry `Single` / `Married` marital status (blank allowed). Selecting rows in the employees table offers **bulk edit**: change status, marital status or department for many employees at once — only the chosen field changes, each record is saved on its own, and failures are reported per employee.

Every data table supports search, sorting, column visibility, paging, selection, and CSV export of the visible or selected rows.

## Upgrading an existing database

Databases are migrated automatically on startup (`PRAGMA user_version`). Version 2 adds marital status / eligibility / married amounts and converts attendance records written with the old status names (`Present`, `Absent`, `Half Day`, `Work From Home`, `On Leave`) to the codes above — no data is lost.

## Tests

    npm test     # Node 22 built-in test runner (40 tests: day math, ledger, policies,
                 # marital rules, the ten codes, the v1→v2 migration and the HTTP API)

## Status and placeholders

- The Linux AppImage and deb were built and the packaged app was launched and checked.
- The Windows and macOS builds are configured but were not produced here. The Windows build needs Windows or wine. The macOS DMG needs macOS.
- Replace the placeholder `author` / `maintainer` contact in `package.json` before distributing.
- Code signing is not configured, and outbound email is queued in the outbox (Settings) rather than delivered — SMTP is not wired up.
