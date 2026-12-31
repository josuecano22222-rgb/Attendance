// Desktop shell for the Attendance & Absence app.
// The same Node backend and web UI used in the browser run inside Electron.
// The server listens on 127.0.0.1 on a random free port; the window only talks to it.
import { app, BrowserWindow, shell, dialog } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(here, '..');

let httpServer = null;
let mainWindow = null;

// Optional override for the per-user data folder (used in restricted environments and tests).
if (process.env.ATTEND_USER_DATA) {
  app.setPath('userData', process.env.ATTEND_USER_DATA);
}

// One running copy only: a second launch focuses the first window.
if (!app.requestSingleInstanceLock()) {
  app.quit();
}
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

function dataFile() {
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'attendance.sqlite');
}

async function startBackend() {
  const { createServer } = await import(pathToFileURL(path.join(APP_ROOT, 'src', 'server.js')).href);
  const { server } = createServer({ dbFile: dataFile(), requireAuth: true });
  httpServer = server;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}

function createWindow(url) {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'Attendance and Absence',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  const allowed = new URL(url).origin;
  // Keep navigation inside the local app. External links open in the system browser.
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith('http')) shell.openExternal(target);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (new URL(target).origin !== allowed) {
      event.preventDefault();
      if (target.startsWith('http')) shell.openExternal(target);
    }
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.loadURL(url);
}

app.whenReady().then(async () => {
  try {
    const port = await startBackend();
    createWindow(`http://127.0.0.1:${port}/`);
  } catch (err) {
    dialog.showErrorBox('Attendance and Absence could not start', String(err?.message ?? err));
    app.quit();
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && httpServer) {
      createWindow(`http://127.0.0.1:${httpServer.address().port}/`);
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (httpServer) {
    httpServer.close();
    httpServer = null;
  }
});
