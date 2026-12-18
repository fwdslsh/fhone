import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, screen, shell, systemPreferences, Tray } from 'electron';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { gatewayOrigin, matchesOrigin, readSettings, writeSettings } from './settings.mjs';

const isMac = process.platform === 'darwin';
const setupFile = fileURLToPath(new URL('./setup.html', import.meta.url));
const setupUrl = pathToFileURL(setupFile).href;
const assets = fileURLToPath(new URL('./assets/', import.meta.url));
let settingsFile;
let settings;
let tray;
let assistant;
let setup;
let setupIssue = '';
let quitting = false;
let promptingLink = false;

function show(window) {
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function windowBounds() {
  const anchor = tray.getBounds();
  const hasAnchor = anchor.width > 0 && anchor.height > 0;
  const display = hasAnchor ? screen.getDisplayMatching(anchor) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const area = display.workArea;
  const width = Math.min(390, area.width);
  const height = Math.min(535, area.height);
  const x = hasAnchor ? anchor.x + Math.round((anchor.width - width) / 2) : area.x + area.width - width;
  const below = hasAnchor && anchor.y < area.y + area.height / 2;
  const y = below ? anchor.y + anchor.height + 8 : anchor.y - height - 8;
  return {
    x: Math.min(Math.max(x, area.x), area.x + area.width - width),
    y: hasAnchor ? Math.min(Math.max(y, area.y), area.y + area.height - height) : area.y,
    width,
    height
  };
}

function openSetup(issue = '') {
  if (setup && !issue) {
    show(setup);
    return;
  }
  setupIssue = issue;
  setup?.destroy();
  const parent = assistant?.isVisible() ? assistant : undefined;
  const window = new BrowserWindow({
    parent,
    title: 'Connect fhone',
    width: 448,
    height: 390,
    minWidth: 330,
    minHeight: 340,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      partition: 'converse-setup',
      preload: fileURLToPath(new URL('./setup-preload.cjs', import.meta.url)),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  setup = window;
  const contents = window.webContents;
  contents.session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  contents.session.setPermissionCheckHandler(() => false);
  contents.on('will-frame-navigate', (event) => event.preventDefault());
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.on('closed', () => { if (setup === window) setup = undefined; });
  window.once('ready-to-show', () => show(window));
  void window.loadFile(setupFile).catch((error) => {
    if (!quitting && setup === window) dialog.showErrorBox('fhone setup is unavailable', error.message);
  });
}

function ensureSetupSender(event) {
  if (!setup || event.sender !== setup.webContents || event.senderFrame !== event.sender.mainFrame ||
      event.senderFrame?.url !== setupUrl) throw new Error('This action is available from the gateway setup window.');
}

function configurePermissions(contents, origin) {
  const trusted = (sender, frame, url) => sender === contents && !contents.isDestroyed() &&
    frame && matchesOrigin(url, origin);
  contents.session.setPermissionCheckHandler((sender, permission, requestingOrigin, details) => {
    if (!trusted(sender, details.isMainFrame, requestingOrigin)) return false;
    if (permission === 'speaker-selection') return true;
    return permission === 'media' && details.mediaType === 'audio' &&
      (!isMac || systemPreferences.getMediaAccessStatus('microphone') === 'granted');
  });
  contents.session.setPermissionRequestHandler((sender, permission, respond, details) => {
    if (!trusted(sender, details.isMainFrame, details.requestingUrl)) return respond(false);
    if (permission === 'speaker-selection') return respond(true);
    if (permission !== 'media' || details.mediaTypes?.length !== 1 || details.mediaTypes[0] !== 'audio') {
      return respond(false);
    }
    if (!isMac) return respond(true);
    const status = systemPreferences.getMediaAccessStatus('microphone');
    if (status !== 'not-determined') return respond(status === 'granted');
    void systemPreferences.askForMediaAccess('microphone').then(
      (allowed) => respond(allowed && trusted(sender, details.isMainFrame, details.requestingUrl)),
      () => respond(false)
    );
  });
  contents.session.setDisplayMediaRequestHandler((_request, respond) => respond({}));
}

async function confirmLink(window, value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return;
  }
  if (promptingLink || !window.isVisible() || url.protocol !== 'https:' || url.username || url.password) return;
  promptingLink = true;
  try {
    const result = await dialog.showMessageBox(window, {
      message: 'Open this link in your browser?',
      detail: url.origin,
      buttons: ['Cancel', 'Open link'],
      defaultId: 0,
      cancelId: 0
    });
    if (result.response === 1 && !quitting && !window.isDestroyed()) await shell.openExternal(url.href);
  } catch {
    if (!quitting && !window.isDestroyed()) dialog.showErrorBox('fhone could not open the link', 'Open it in your browser.');
  } finally {
    promptingLink = false;
  }
}

function openAssistant() {
  if (!settings.origin) {
    openSetup(settings.issue);
    return;
  }
  if (assistant) {
    show(assistant);
    return;
  }

  const { origin, keepOnTop } = settings;
  const partition = `persist:converse-${createHash('sha256').update(origin).digest('hex')}`;
  const window = new BrowserWindow({
    ...windowBounds(),
    title: 'fhone',
    minWidth: 320,
    minHeight: 300,
    show: false,
    backgroundColor: '#1d261f',
    autoHideMenuBar: true,
    skipTaskbar: !isMac,
    alwaysOnTop: keepOnTop,
    webPreferences: {
      partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });
  assistant = window;
  const contents = window.webContents;
  configurePermissions(contents, origin);
  const guardNavigation = (event) => {
    if (!matchesOrigin(event.url, origin)) event.preventDefault();
  };
  contents.on('will-frame-navigate', guardNavigation);
  contents.on('will-redirect', guardNavigation);
  contents.setWindowOpenHandler(({ url }) => {
    void confirmLink(window, url);
    return { action: 'deny' };
  });
  window.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    window.hide();
  });
  window.on('closed', () => { if (assistant === window) assistant = undefined; });
  window.on('page-title-updated', (event) => event.preventDefault());
  contents.on('render-process-gone', () => gatewayFailed(window, 'The fhone window stopped responding. Connect to reopen it.'));
  contents.on('did-navigate', (_event, _url, status) => {
    if (status >= 400) gatewayFailed(window, `The gateway returned HTTP ${status}. Check the address and try again.`);
  });
  void loadGateway(window, origin);
}

function gatewayFailed(window, issue) {
  if (quitting || assistant !== window) return;
  window.destroy();
  openSetup(issue);
}

async function loadGateway(window, origin) {
  try {
    await window.loadURL(origin);
    if (assistant === window && !quitting) show(window);
  } catch (error) {
    gatewayFailed(window, `Could not load the fhone gateway. Check the address and connection, then try again. (${error.code ?? 'Load failed'})`);
  }
}

function reloadGateway() {
  if (!assistant) {
    openAssistant();
    return;
  }
  if (!assistant.webContents.isLoadingMainFrame()) void loadGateway(assistant, settings.origin);
}

function keepOnTop(checked) {
  try {
    const updated = { origin: settings.origin, keepOnTop: checked };
    writeSettings(settingsFile, updated);
    settings = updated;
    assistant?.setAlwaysOnTop(checked);
  } catch {
    dialog.showErrorBox('Could not save the window setting', 'Check that fhone can write to its settings folder.');
  }
}

function trayMenu() {
  return Menu.buildFromTemplate([
    { label: 'Open fhone', click: openAssistant },
    { label: 'Keep on top', type: 'checkbox', checked: settings.keepOnTop, enabled: Boolean(settings.origin),
      click: (item) => keepOnTop(item.checked) },
    { label: 'Change gateway…', click: () => openSetup() },
    { label: 'Reload fhone', enabled: Boolean(settings.origin), click: reloadGateway },
    { type: 'separator' },
    { label: 'Quit fhone', click: () => app.quit() }
  ]);
}

function toggleAssistant() {
  if (setup?.isVisible()) {
    show(setup);
  } else if (assistant?.isVisible() && !assistant.isMinimized()) {
    assistant.hide();
  } else {
    openAssistant();
  }
}

function start() {
  app.userAgentFallback += ` ConverseDesktop/${app.getVersion()}`;
  if (isMac) void app.dock?.hide();
  if (process.platform === 'win32') app.setAppUserModelId('dev.fwdslsh.converse.desktop');
  Menu.setApplicationMenu(isMac ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]) : null);
  const path = app.getPath('userData');
  mkdirSync(path, { recursive: true });
  settingsFile = join(path, 'gateway.json');
  settings = readSettings(settingsFile);

  ipcMain.handle('gateway:read', (event) => {
    ensureSetupSender(event);
    return { origin: settings.origin, issue: setupIssue || settings.issue };
  });
  ipcMain.handle('gateway:save', (event, value) => {
    ensureSetupSender(event);
    let origin;
    try {
      origin = gatewayOrigin(value);
    } catch (error) {
      return error.message;
    }
    const updated = { origin, keepOnTop: settings.keepOnTop };
    try {
      writeSettings(settingsFile, updated);
    } catch {
      return 'The address could not be saved. Check that fhone can write to its settings folder.';
    }
    const changed = origin !== settings.origin;
    settings = updated;
    setup.close();
    if (changed) assistant?.destroy();
    openAssistant();
  });

  const image = nativeImage.createFromPath(join(assets, isMac ? 'trayTemplate.png' : 'tray.png'));
  if (isMac) image.setTemplateImage(true);
  tray = new Tray(image);
  tray.setToolTip('fhone');
  tray.on('click', toggleAssistant);
  tray.on('right-click', () => tray.popUpContextMenu(trayMenu()));
  if (process.platform === 'linux') tray.setContextMenu(trayMenu());
  openAssistant();
}

// Resolve the previous Electron data directory before changing the visible name.
// The persisted gateway partition inside this directory holds the device pairing.
app.setName('Converse');
app.setPath('userData', app.getPath('userData'));
app.setName('fhone');
if (app.requestSingleInstanceLock()) {
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => {});
  app.on('activate', () => { if (tray && !quitting) openAssistant(); });
  app.on('second-instance', () => { if (tray && !quitting) openAssistant(); });
  void app.whenReady().then(start);
} else {
  app.quit();
}
