# Attendance and Absence

Attendance tracking, leave management and monthly sheets. It runs as a **web app** (Node 22+) and as a **desktop app** (Electron). Data is stored locally in SQLite. Nothing is sent over the network.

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

Desktop security settings: `contextIsolation`, `sandbox` and `nodeIntegration: false`. External links open in the system browser.

## Tests

    npm test     # Node 22 built-in test runner

## Status and placeholders

- The Linux AppImage and deb were built and the packaged app was launched and checked.
- The Windows and macOS builds are configured but were not produced here. The Windows build needs Windows or wine. The macOS DMG needs macOS.
- Replace the placeholder `homepage`, `author` and `maintainer` values in `package.json` before distributing.
- Code signing is not configured.
