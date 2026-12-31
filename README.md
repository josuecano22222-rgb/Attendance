# Attendance and Absence

Attendance tracking, leave management and monthly sheets. It runs as a **web app** (Node 22+) and as a **desktop app** (Electron), in English and Arabic (RTL). Data is stored locally in SQLite. Nothing is sent over the network.

**Version 2.1.0** — [day names beside every date field](#attendance-codes), [customisable sidebar tabs (hide / show / reorder)](#sidebar-tabs-you-control-v21), and [leave (`LV`) that can be recorded straight on the attendance record without a leave request](#attendance-codes).

**Importing data:** the Employees and Departments pages offer an advanced import for CSV or Excel (.xlsx) files — column headers are auto-mapped from English or Arabic names (and can be adjusted), every row is validated and previewed with per-row errors before anything is written, missing departments can be created on the fly, managers and department heads are linked by Employee ID even when they appear later in the file, and existing employees can be updated by Employee ID instead of duplicated. A template file downloads from the same dialog.

**Recurring days off:** each employee can have personal day-off rules — every Friday, alternate Saturdays, the last Monday of each month — managed from the Day offs tab on their profile, with a live calendar preview while editing. The system also watches recent attendance and smartly suggests a rule when a weekday is consistently left unmarked. Rules are honoured everywhere: marking warns or skips, daily tracking shows the day as off (no missing alerts), working-day counts and leave-day calculations exclude it, and the monthly sheet codes it WO.

**Leave Settings:** each employee profile also has a Leave Settings tab that mirrors the Day offs tab. Per leave type you can set an entitlement rule — days per year, credited upfront or accrued monthly through the year, an optional carry-over cap and effective window — and the system credits the matching leave-year allocation automatically (existing manual grants are never duplicated). Recurring planned leave can be scheduled as yearly date ranges (e.g. the same week every August), a yearly nth-weekday (e.g. the last Friday of a chosen month) or an every-N-months series, with a live calendar preview, upcoming-dates list and conflict flags; the app also suggests patterns from the employee's approved-leave history. Finally, when attendance is marked as worked on a day the employee was scheduled off — inside approved leave, on a planned-leave date, or on a recurring day off — that time is banked automatically as a compensatory credit (full day for P/L/TA/TC, half day for HA/HP). A later leave application can be paid from a credit day-for-day without touching ledger balances; cancelling such an application hands the credit back.

**Dashboard infographics & scrollable data areas:** the dashboard leads with KPI cards (today's presence as a circular gauge, absence and leave sparklines over 14 days, pending approvals with compensatory-credit and planned-leave counters), a metrics band, and a chart grid fed by `GET /api/reports/insights` — a stacked 14-day attendance chart (company weekends shaded), a 30-day status-mix donut with a per-code legend, a 12-week absence-rate trend line, department attendance-rate bars, granted-vs-used leave balances per type, and a most-absent list; all charts are hand-rolled theme-aware SVG (no chart library, works offline and in the desktop build). The monthly sheet opens with a proportion strip of the month's status mix. Every data region scrolls independently of the page with thin custom scrollbars: table wrappers cap their height with sticky headers (and a sticky footer totals row on the monthly sheet), the employees table freezes its first column, and leave-board columns scroll on their own under pinned headers — the page itself stays put while you work through long lists. The shell chrome is fixed in place: the sidebar and topbar live outside the page scroller, the page title is pinned (its height is measured after every render) and filter/tool bars stick exactly beneath it, so only the data below ever moves. Every table carries individual row checkboxes plus a header bulk-select (with shift-click range selection); API-backed tables add bulk edit/delete to the selection bar, other tables export the selection as CSV, and even the monthly-sheet matrix gets row checkboxes with selected-employee export.

The interface is **icon-first**, built on a custom SVG icon system (53 icons on one 24px stroke style, defined in `public/icons.js`). The sidebar is an icon rail by default — text labels appear as hover/focus tooltips (every icon button also carries an `aria-label`), and the rail toggle expands it into a fully labelled menu; the choice is remembered. Toolbar, table and page actions (add, edit, delete, export, mark attendance, send alerts…) are likewise icon-only with tooltips, while form submissions and decisions (Save, Approve…) keep their text labels for clarity. The app's **primary icon** — a white calendar page with an amber checkmark on a deep-teal tile and a subtle clock arc — ships as the desktop icon (Windows/macOS/Linux via Electron), the web favicon, and the in-app brand mark. The **Employees** page follows an enterprise workspace pattern: a workforce metric strip (total / active / inactive / on-leave-today / recently added — all computed live), combinable search plus status, department, marital-status, manager and joining-date filters with removable active-filter chips and a reset action, an identity-led table (initials avatar, name + email, status badges, contact columns) with a refined column-configuration panel (show-all / reset-to-default, locked identity columns, outside-click and Escape dismissal), a grouped add/edit form (personal / employment sections) with an unsaved-changes guard, a profile header with grouped overview cards, skeleton loading, and a card layout on small screens. Geometry is tokenized across every module — 6px control radius (--radius-sm), 8px panels/tables (--radius), 10px dialogs (--radius-lg), 5px tooltips, a standardized 36px (--row) control height with 30px small controls, compact 12px spacing (--pad), flat 1px borders with minimal shadows, and table rows at ~46px — so all pages share one restrained enterprise shape language. (Fixed along the way: the leave-type create form crashed on a null argument — default parameters don't cover null — making "add leave type" silently dead; the form now normalizes null and the scope reader is null-safe.)

## Web (run in a browser)

    npm start            # http://localhost:4000 (listens on 127.0.0.1 by default)
    HOST=0.0.0.0 npm start   # listen on all interfaces (only if you accept the exposure)
    npm run seed         # load demo data into data/attendance.sqlite

## Sign-in and roles

The web server and the desktop app both require sign-in. On the very first run the app asks you to create an administrator account (or set `ATTEND_ADMIN_PASSWORD` in the environment to bootstrap one named `admin` automatically). Passwords are hashed with scrypt; sessions are HttpOnly cookies that expire after 7 days.

Three roles exist: **admin** (everything, including user accounts, settings and database backup/restore/reset), **manager** (day-to-day work, including deciding leave), and **viewer** (read-only). A user account may be linked to an employee record; when a linked user approves or rejects a leave application, that employee is recorded as the approver — the client cannot choose someone else. Admins manage accounts under Settings → User accounts. There is always at least one active admin: the last one cannot be demoted or deactivated.

The server only answers requests whose `Host` header is loopback (or listed in `ALLOWED_HOSTS`, comma-separated). Preview/proxy hostnames such as `*.e2b.app` are **not** trusted implicitly; set `ATTEND_ALLOW_PREVIEW_HOSTS=1` only in throwaway preview sandboxes. Set `ATTEND_AUTO_BACKUP=1` to save a timestamped database backup on every startup (kept in a `backups` folder next to the database, newest 10 per kind); restore and database-reset always save a recovery backup first.

## Desktop (Electron)

    npm run desktop          # run the desktop app from source
    npm run desktop:dist:linux   # AppImage + deb  -> release/
    npm run desktop:dist:win     # NSIS installer (needs Windows or wine)
    npm run desktop:dist:mac     # DMG (needs macOS)

The desktop app starts the same backend on a random localhost port and opens it in a window. Like the web app it starts with the sign-in screen (first run: create the administrator account). Its database is in the per-user data folder (for example `~/.config/Attendance and Absence/attendance.sqlite`). Set `ATTEND_USER_DATA` to use another folder.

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
| `LV` | On Leave | Written by an approved leave application, **or** marked directly on the attendance record (see below) |
| `S` | Sick | |
| `TA` | On Assignment | Present on duty away from the office |
| `TC` | Training Course | Present at training |

`P`, `L`, `TA` and `TC` count as present — for the dashboard and for the rule that leave cannot cover a worked day. Weekly offs warn before a manual record is saved on them (confirm to override), future dates are blocked unless enabled in Settings, and backdating is limited by Settings.

**Leave without a leave request (v2.1):** `LV` can now be marked by hand from every attendance surface — the attendance register's edit dialog, the bulk **Mark attendance** dialog, the Attendance Tool and the date-range marker. Recording leave directly needs **no leave application** and writes **no leave-ledger debit**: the record stays a normal manual record (`leave_application_id` stays empty, so it can be edited or deleted like any other), it counts as a recorded leave day in Daily attendance, the department/employee summaries and the dashboard's *On leave today / this month* cards, and the leave ledger, policies and balances are untouched. Approved leave applications keep working exactly as before: they still write `LV`/`HP` and post the ledger debit, and cancellation still reverses both.

**Day names next to every date field (v2.1):** choosing a date in *any* date input (attendance filters, mark dialog, leave applications, block list, bulk allocation, employee forms, employee profile planners, settings) shows the full weekday beside the field — Saturday, Sunday, Monday … — in English or Arabic (الأحد … السبت) following the interface language. The readout updates as soon as the date changes, clears when the date is cleared, and is also refreshed after every page render, dialog and programmatic value fill.

**Sidebar tabs you control (v2.1):** Settings → **Sidebar** lists every navigation tab with a show/hide checkbox, up/down buttons and drag-to-reorder. Hidden tabs are removed from the sidebar but stay reachable from the Ctrl+K palette and by URL, the chosen order drives both the sidebar and the palette, group headings follow the order, and a **Restore defaults** button puts everything back. *Start with the sidebar collapsed to icons* is available on the same card. Preferences are stored per device in the browser (`localStorage`, key `att.sideNav`), so no database migration is needed.

## Leave

- Leave types can be restricted by **marital status** (`Available to`: Everyone / Single / Married). An employee whose marital status is blank must have it set before they can use a restricted type, and allocations (direct or through a policy) are refused for ineligible employees.
- Each leave type also has an **audience** that can limit it to one or more **specific employees**, one or more **departments**, and/or a marital status. Leave both lists blank for "everyone" (`Any`). Every set restriction must be met — for example "Operations department + Married" means only married employees in Operations (including its sub-departments) can use it. The rule is enforced consistently: applications are refused with a clear reason, policy allocation skips ineligible rows (reported per row), bulk allocation previews skip ineligible employees, and ineligible types are greyed out in the employee's leave balance. API clients may send either flat fields (`employeeIds`, `departmentIds`, `maritalEligibility`) or a structured object: `eligibility: { employeeIds: [...], departmentIds: [...], maritalEligibility: "Married" }`. Omitting the lists when editing a leave type keeps the current assignment; sending empty lists clears it.
- A policy row can carry a separate **married allocation**; married employees receive that amount instead of the base amount. Rows the employee is not eligible for are skipped. Neither amount may exceed the leave type maximum.
- Policies lock their rows after submission (only the name can change); draft policies can be edited or deleted.
- Approval writes one ledger entry and one `LV` (or `HP` for a half-day) attendance record per counted day, skipping weekly offs. Cancelling reverses the ledger entry and restores any record the leave had replaced. Self-approval is blocked when the setting is on.

## Employees and bulk edit

Employees carry `Single` / `Married` marital status (blank allowed). Selecting rows in the employees table offers **bulk edit**: change status, marital status or department for many employees at once — only the chosen field changes, each record is saved on its own, and failures are reported per employee.

Every data table supports search, sorting, column visibility, paging, selection, and export of the visible or selected rows to **Excel (.xlsx)**, **PDF**, or **CSV**. Every export opens a dialog where you fully customize the document header and footer: a title line, a subtitle line, an optional footer note, the current date, and page numbers (PDF/Excel). Your choices are remembered for the next export. PDFs are print-ready (styled header row, zebra rows, borders, footers with page numbers), and Excel files carry a merged title band, filters, frozen panes and print settings.

## Resetting the database

Settings → **Database** → **Erase all data…** deletes every record — employees, departments, attendance, leave, policies, notifications, the audit log and settings — restarts the ID sequences and restores the factory settings, leaving the database exactly like a fresh installation (the schema is untouched). The button opens a confirmation dialog in which you must type `DELETE` to enable the erase button, and the server likewise refuses reset calls (`POST /api/settings/reset-database`) without that exact confirmation. This cannot be undone from the app itself, but the reset first saves a timestamped recovery backup next to the database (and restore does the same before replacing data), so the previous state can be put back by copying that file over the database. Reset is admin-only. Afterwards the demo data can be loaded again (dashboard / `npm run seed`), or the app simply starts empty.

## Upgrading an existing database

Databases are migrated automatically on startup (`PRAGMA user_version`). Version 2 adds marital status / eligibility / married amounts and converts attendance records written with the old status names (`Present`, `Absent`, `Half Day`, `Work From Home`, `On Leave`) to the codes above — no data is lost. Version 3 adds the employee/department assignment tables (`leave_type_employees`, `leave_type_departments`) behind the leave-type audience described above. Version 4 removes holidays from the application entirely: the holiday tables and the `holiday_list_id` / `include_holidays` columns are dropped (all other data is kept), weekly offs come only from Settings, and leave is counted over working days only. Version 8 adds the sign-in `users` and `sessions` tables and tracks compensatory-credit consumption (`used_days`, linked to the source attendance record) so credits can be spent and restored day-for-day.

## Daily attendance tracking and alerts

**Attendance → Daily attendance** shows, for any date, every active employee's daily record — or `Weekly off` / `Missing` when there is none — with counters for active, recorded, present and missing employees, plus each person's present days so far this month. **Send missing-record alerts** notifies every employee who has no record on a working day (once per employee and date; the Attendance Tool also lists unrecorded employees when marking). Each employee profile's Attendance tab carries a **present-days counter** (days present as `P`/`L`/`TA`/`TC`, per-code breakdown, working days and missing days, year to date), and the daily page lists employees who have not recorded any leave day yet this year.

## Tests

    npm test     # Node 22 built-in test runner (194 tests: day math, ledger, policies, daily tracking/alerts, exports, iconography, employees experience, shape system,
                 # marital rules, leave-type audiences, database reset, the ten codes,
                 # the v1→v2 migration, the HTTP API, sign-in/roles, the audit-remediation regressions,
                 # plus v2.1: weekday names next to dates, sidebar preferences and direct LV on attendance)

## Status and placeholders

- The Linux AppImage and deb were built and the packaged app was launched and checked.
- The Windows and macOS builds are configured but were not produced here. The Windows build needs Windows or wine. The macOS DMG needs macOS.
- Code signing is not configured, and outbound email is queued in the outbox (Settings) rather than delivered — SMTP is not wired up.
