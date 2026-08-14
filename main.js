/**
 * DeepSeek Harness desktop wrapper (Electron main).
 *
 * Lifecycle:
 * - If something already listens on 127.0.0.1:PORT (e.g. a `dsh web` started
 *   by the start-dsh launcher), the window loads that server and the wrapper
 *   never owns it — closing the window leaves it running.
 * - Otherwise the wrapper spawns the dsh web server as a hidden child
 *   (`node --import tsx/esm apps/cli/src/bin.ts web` from the repo root),
 *   waits for the port, and owns it: closing the window kills the child.
 *
 * Env overrides: DSH_PORT (default 3080), DSH_NODE (default `node` on PATH),
 * DSH_DEVTOOLS=1 opens the DevTools on start. DSH_UPDATE_URL overrides the
 * baked update feed (generic provider), DSH_AUTO_INSTALL=1 installs a
 * downloaded update without asking (automated tests).
 */
const { app, BrowserWindow, dialog, shell, nativeImage } = require('electron')
const { autoUpdater } = require('electron-updater')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')

const PORT = Number(process.env.DSH_PORT ?? 3080)
const URL = `http://127.0.0.1:${PORT}`
const STARTUP_TIMEOUT_MS = 180_000

/**
 * Locate the harness checkout the packaged/launched app boots.
 * Priority: $DSH_REPO env -> dsh-repo.txt beside the executable -> the repo
 * root in dev mode -> the default checkout path on this machine.
 */
function resolveRepo() {
  const envRepo = process.env.DSH_REPO
  if (envRepo) return envRepo
  const sidecar = path.join(path.dirname(process.execPath), 'dsh-repo.txt')
  try {
    const fromFile = fs.readFileSync(sidecar, 'utf8').trim()
    if (fromFile) return fromFile
  } catch {
    // no sidecar file
  }
  if (app.isPackaged) return 'E:\\deepseek-harness'
  return path.resolve(__dirname, '..')
}

const REPO = resolveRepo()

let serverProc
let serverOwned = false

/** Probe the harness port; resolves true when something accepts connections. */
function portOpen(timeoutMs = 1200) {
  return new Promise((resolve) => {
    const socket = new net.Socket()
    const done = (ok) => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
    socket.connect(PORT, '127.0.0.1')
  })
}

/** Reuse an existing server or spawn and wait for one. */
async function ensureServer() {
  if (await portOpen()) {
    console.log(`[desktop] reusing server at ${URL}`)
    return
  }
  const node = process.env.DSH_NODE || 'node'
  console.log(`[desktop] repo: ${REPO}`)
  console.log(`[desktop] spawning dsh web server (node: ${node})`)
  serverProc = spawn(node, ['--import', 'tsx/esm', 'apps/cli/src/bin.ts', 'web'], {
    cwd: REPO,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  serverOwned = true
  serverProc.stdout.on('data', (chunk) => process.stdout.write(`[dsh] ${chunk}`))
  serverProc.stderr.on('data', (chunk) => process.stderr.write(`[dsh] ${chunk}`))
  serverProc.on('exit', (code, signal) => {
    console.log(`[dsh] server exited (code=${code} signal=${signal})`)
    if (serverOwned) app.quit()
  })
  const deadline = Date.now() + STARTUP_TIMEOUT_MS
  for (;;) {
    if (await portOpen()) {
      console.log(`[desktop] server is up at ${URL}`)
      return
    }
    if (serverProc.exitCode !== null) {
      throw new Error('dsh web server exited before listening')
    }
    if (Date.now() > deadline) {
      throw new Error('dsh web server did not open the port in time')
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
}

function createWindow() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'whale.png'))
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 600,
    title: 'DeepSeek Harness',
    autoHideMenuBar: true,
    icon: icon.isEmpty() ? undefined : icon,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  win.webContents.on('did-finish-load', () => {
    console.log(`[desktop] window loaded ${win.webContents.getURL()}`)
  })
  win.webContents.on('did-fail-load', (_event, code, description) => {
    console.error(`[desktop] window load failed (${code}): ${description}`)
  })
  if (process.env.DSH_DEVTOOLS === '1') win.webContents.openDevTools({ mode: 'detach' })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(URL)) {
      win.loadURL(url)
    } else {
      shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  win.loadURL(URL)
  return win
}

/**
 * Wire electron-updater for the NSIS install: check on start, download in the
 * background, and offer a restart-install once downloaded. Portable builds
 * cannot self-update (electron-builder marks them via
 * PORTABLE_EXECUTABLE_FILE) and skip the updater entirely.
 */
function setupAutoUpdater() {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE) {
    console.log('[update] disabled (dev run or portable build)')
    return
  }
  const logFile = path.join(app.getPath('userData'), 'updater.log')
  const log = (level, message) => {
    const line = `[${new Date().toISOString()}] [${level}] ${message}\n`
    console.log(`[update] ${message}`)
    try {
      fs.appendFileSync(logFile, line)
    } catch {
      // logging must never break the app
    }
  }
  autoUpdater.logger = {
    info: (message) => log('info', message),
    warn: (message) => log('warn', message),
    error: (message) => log('error', message),
    debug: (message) => log('debug', message),
  }
  if (process.env.DSH_UPDATE_URL) {
    autoUpdater.setFeedURL({ provider: 'generic', url: process.env.DSH_UPDATE_URL })
  }
  autoUpdater.autoDownload = true
  autoUpdater.on('update-available', (info) => log('info', `update available: ${info.version}`))
  autoUpdater.on('update-not-available', () => log('info', 'no update available'))
  autoUpdater.on('download-progress', (progress) => log('info', `download ${Math.round(progress.percent)}%`))
  autoUpdater.on('update-downloaded', (info) => {
    log('info', `update downloaded: ${info.version}`)
    if (process.env.DSH_AUTO_INSTALL === '1') {
      autoUpdater.quitAndInstall(false, true)
      return
    }
    const win = BrowserWindow.getAllWindows()[0]
    const options = {
      type: 'info',
      title: 'DeepSeek Harness 更新',
      message: `新版本 ${info.version} 已下载,是否立即重启安装?`,
      buttons: ['立即重启', '稍后'],
      defaultId: 0,
      cancelId: 1,
    }
    const ask = win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)
    ask
      .then(({ response }) => {
        if (response === 0) autoUpdater.quitAndInstall()
      })
      .catch((error) => log('error', `dialog failed: ${error.message}`))
  })
  autoUpdater.on('error', (error) => log('error', error.message))
  autoUpdater.checkForUpdatesAndNotify().catch((error) => log('error', `check failed: ${error.message}`))
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.setAppUserModelId('com.deepseek.dsh.desktop')
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })
  app.whenReady().then(async () => {
    try {
      await ensureServer()
    } catch (error) {
      console.error(`[desktop] ${error.message}`)
      app.quit()
      return
    }
    createWindow()
    setupAutoUpdater()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
  app.on('window-all-closed', () => {
    app.quit()
  })
  app.on('before-quit', () => {
    if (serverOwned && serverProc) serverProc.kill()
  })
}
