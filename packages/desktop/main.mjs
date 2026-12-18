import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, screen, shell, systemPreferences, Tray } from 'electron';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { gatewayInvitation, gatewayOrigin, matchesOrigin, phoneGatewayOrigin, readSettings, writeSettings } from './settings.mjs';
import { enrollDesktop, openCodeSetup, setupLink, speechConnection } from './opencode-setup.mjs';
import { ManagedOpenCode, managedSpeech } from './managed-opencode.mjs';

const isMac = process.platform === 'darwin';
const setupFile = fileURLToPath(new URL('./setup.html', import.meta.url));
const setupPageUrl = pathToFileURL(setupFile).href;
const assets = fileURLToPath(new URL('./assets/', import.meta.url));
const source = app.isPackaged ? process.resourcesPath : fileURLToPath(new URL('../../', import.meta.url));
const provisioner = import(pathToFileURL(join(source, app.isPackaged
  ? 'setup/provision.mjs' : 'packages/setup/provision.mjs')).href);
const services = {
  root: app.isPackaged ? join(source, 'gateway-source') : source,
  plugin: join(source, app.isPackaged ? 'opencode-plugin' : 'packages/opencode-plugin/dist/fhone-opencode-plugin'),
  project: process.env.COMPOSE_PROJECT_NAME || 'fhone'
};
const installLinks = new Map([
  ['docker', 'https://docs.docker.com/compose/install/'],
  ['opencode', 'https://opencode.ai/docs/#install'],
  ['plugin', 'https://github.com/fwdslsh/fhone/tree/main/packages/opencode-plugin'],
  ['console', 'https://opencode.ai/console'],
  ['phone', 'https://github.com/fwdslsh/fhone/blob/main/docs/desktop-phone-access.md']
]);
let settingsFile;
let settings;
let dedicated;
let tray;
let assistant;
let setup;
let setupIssue = '';
let setupBusy = false;
let quitting = false;
let promptingLink = false;
let pendingSetup = setupLink(process.argv);
let setupInstance;
let setupConnection;
let setupKeys;
let managedPreview;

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

function openSetup(issue = '', instance) {
  if (setup && (setupBusy || (!issue && (!instance || instance === setupInstance)))) {
    show(setup);
    return;
  }
  setupIssue = issue;
  setup?.destroy();
  setupInstance = instance;
  setupConnection = undefined;
  setupKeys = undefined;
  managedPreview = undefined;
  const parent = assistant?.isVisible() ? assistant : undefined;
  const window = new BrowserWindow({
    parent,
    title: 'Set up fhone',
    width: 560,
    height: 720,
    minWidth: 360,
    minHeight: 400,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      partition: 'fhone-setup',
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
  window.on('close', (event) => { if (setupBusy && !quitting) event.preventDefault(); });
  window.on('closed', () => {
    if (setup === window) {
      setup = undefined;
      setupInstance = undefined;
      setupConnection = undefined;
      setupKeys = undefined;
      managedPreview = undefined;
      if (!settings.managed) void dedicated.stop();
    }
  });
  window.once('ready-to-show', () => show(window));
  void window.loadFile(setupFile).catch((error) => {
    if (!quitting && setup === window) dialog.showErrorBox('fhone setup is unavailable', error.message);
  });
}

function ensureSetupSender(event) {
  if (!setup || event.sender !== setup.webContents || event.senderFrame !== event.sender.mainFrame ||
      event.senderFrame?.url !== setupPageUrl) throw new Error('This action is available from the gateway setup window.');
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

function startDedicated() {
  return dedicated.start(settings.managed ? settings.phoneOrigin : undefined);
}

function openAssistant(pairingLink, enrollmentCode) {
  if (!settings.origin) {
    openSetup(settings.issue);
    return;
  }
  if (settings.managed && dedicated.origin !== settings.origin) {
    const origin = settings.origin;
    void startDedicated().then(() => {
      if (quitting || settings.origin !== origin || !settings.managed) return;
      if (dedicated.origin !== origin) throw new Error('The dedicated gateway address changed. Select OpenCode included with fhone in Gateway setup to reconnect.');
      openAssistant(pairingLink, enrollmentCode);
    }).catch(error => {
      if (!quitting && settings.managed && settings.origin === origin) openSetup(error.message);
    });
    return;
  }
  if (assistant) {
    if (pairingLink || enrollmentCode) void loadGateway(assistant, pairingLink ?? settings.origin, enrollmentCode);
    else show(assistant);
    return;
  }

  const { origin, keepOnTop } = settings;
  const partition = `persist:fhone-${createHash('sha256').update(origin).digest('hex')}`;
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
  void loadGateway(window, pairingLink ?? origin, enrollmentCode);
}

function gatewayFailed(window, issue) {
  if (quitting || assistant !== window) return;
  window.destroy();
  openSetup(issue);
}

async function loadGateway(window, address, enrollmentCode) {
  try {
    await window.loadURL(address);
    if (enrollmentCode && assistant === window && !quitting) {
      if (await enrollDesktop(window.webContents, address, enrollmentCode)) await window.loadURL(address);
    }
    if (assistant === window && !quitting) show(window);
  } catch (error) {
    const issue = enrollmentCode ? 'Could not open and pair fhone. Reopen setup to try again.'
      : `Could not load the fhone gateway. Check the address and connection, then try again. (${error.code ?? 'Load failed'})`;
    gatewayFailed(window, issue);
  }
}

function reloadGateway() {
  if (!assistant) {
    openAssistant();
    return;
  }
  if (!assistant.webContents.isLoadingMainFrame()) void loadGateway(assistant, settings.origin);
}

function pairPhone() {
  if (!settings.origin) return;
  if (assistant) {
    show(assistant);
    void assistant.webContents.executeJavaScript(
      `if (location.origin === ${JSON.stringify(settings.origin)}) location.hash = 'devices'`
    ).catch(() => {});
  } else {
    openAssistant(new URL('/#devices', settings.origin).href);
  }
}

function keepOnTop(checked) {
  try {
    const updated = { ...settings, keepOnTop: checked };
    writeSettings(settingsFile, updated);
    settings = updated;
    assistant?.setAlwaysOnTop(checked);
  } catch {
    dialog.showErrorBox('Could not save the window setting', 'Check that fhone can write to its settings folder.');
  }
}

function trayMenu() {
  return Menu.buildFromTemplate([
    { label: 'Open fhone', click: () => openAssistant() },
    { label: 'Keep on top', type: 'checkbox', checked: settings.keepOnTop, enabled: Boolean(settings.origin),
      click: (item) => keepOnTop(item.checked) },
    { label: 'Gateway setup…', click: () => openSetup() },
    { label: 'Pair phone…', enabled: Boolean(settings.origin) && (!settings.managed || Boolean(settings.phoneOrigin)), click: pairPhone },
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

function openSetupLink(instance) {
  if (!instance || quitting) return;
  if (tray) openSetup('', instance);
  else pendingSetup = instance;
}

async function start() {
  const { checkRequirements, checkServices, installWidget, provision } = await provisioner;
  app.userAgentFallback += ` FhoneDesktop/${app.getVersion()}`;
  if (isMac) void app.dock?.hide();
  if (process.platform === 'win32') app.setAppUserModelId('dev.fwdslsh.fhone.desktop');
  Menu.setApplicationMenu(isMac ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]) : null);
  const path = app.getPath('userData');
  mkdirSync(path, { recursive: true });
  settingsFile = join(path, 'gateway.json');
  settings = readSettings(settingsFile);
  dedicated = new ManagedOpenCode({
    directory: join(path, 'managed'),
    binary: join(source, app.isPackaged ? 'opencode-runtime' : 'packages/desktop/build-resources/opencode',
      process.platform === 'win32' ? 'opencode.exe' : 'opencode'),
    plugin: services.plugin,
    onExit: () => {
      if (!quitting && settings.managed && assistant) gatewayFailed(assistant, 'Dedicated OpenCode stopped. Reopen fhone to start it again.');
    }
  });

  ipcMain.handle('gateway:read', (event) => {
    ensureSetupSender(event);
    return { origin: settings.origin, managed: settings.managed, phoneOrigin: settings.phoneOrigin, issue: setupIssue || settings.issue,
      handoff: Boolean(setupInstance), kde: process.platform === 'linux' };
  });
  function setupStatus(connection, message) {
    if (!connection || connection.setup === 'unavailable') {
      return { ok: false, message: 'This OpenCode instance cannot set up the current fhone profile.' };
    }
    return { ok: true, installed: connection.setup, message: message ?? `OpenCode connected at ${connection.openCodeOrigin}.` };
  }
  let setupProbe = 0;
  ipcMain.handle('gateway:requirements', async (event, mode) => {
    ensureSetupSender(event);
    const probe = ++setupProbe;
    setupConnection = undefined;
    setupKeys = undefined;
    managedPreview = undefined;
    if (mode === 'opencode-remote' && !setupInstance) {
      return { ok: false, remote: true };
    }
    if (mode === 'managed' && !setupInstance) {
      try {
        const window = setup;
        const connection = await startDedicated();
        const status = setupStatus(await connection.status(), 'Dedicated OpenCode is ready on this computer.');
        const keys = status.installed === 'configure' ? await dedicated.savedKeys() : undefined;
        if (setup !== window || probe !== setupProbe) return;
        setupKeys = keys;
        return { ...status, proxyTarget: dedicated.origin, savedKeys: keys?.choices };
      } catch (error) {
        return { ok: false, message: error.message };
      }
    }
    if (mode === 'opencode') {
      const window = setup;
      const instance = setupInstance;
      if (instance && dedicated.connection?.instanceId === instance) {
        const connection = dedicated.connection;
        const status = await connection.status();
        if (setup !== window || probe !== setupProbe) return;
        setupConnection = { mode, connection };
        return setupStatus(status, 'Dedicated OpenCode is ready on this computer.');
      }
      const connected = await openCodeSetup(instance).catch(() => undefined);
      if (setup !== window || probe !== setupProbe) return;
      if (connected) {
        setupConnection = { mode, connection: connected };
        return setupStatus(connected);
      }
      setupConnection = undefined;
      if (instance) return { ok: false, remote: true, message: 'Enter the OpenCode address and password for the server that opened setup.' };
    }
    return checkRequirements(mode, services);
  });
  ipcMain.handle('gateway:locate', async (event, remote) => {
    ensureSetupSender(event);
    if (setupBusy || typeof remote?.password !== 'string' || !remote.password || remote.password.length > 1000) {
      return { ok: false, remote: true, message: 'Enter the OpenCode address and password.' };
    }
    setupBusy = true;
    ++setupProbe;
    setupConnection = undefined;
    try {
      const connection = await openCodeSetup(setupInstance, remote);
      const status = setupStatus(connection);
      if (status.ok) setupConnection = { mode: setupInstance ? 'opencode' : 'opencode-remote', connection };
      return { ...status, remote: !status.ok };
    } catch (error) {
      return { ok: false, remote: true, message: error.message };
    } finally {
      setupBusy = false;
    }
  });
  ipcMain.handle('gateway:check', async (event, { mode, action, input }) => {
    ensureSetupSender(event);
    if (setupBusy) return { issue: 'Setup is already running.' };
    const window = setup;
    setupBusy = true;
    try {
      const managed = mode === 'managed' && !setupInstance;
      const connection = managed ? await startDedicated() : mode === setupConnection?.mode ? setupConnection?.connection : undefined;
      if (connection) {
        if (action === 'preview') {
          let speech;
          let model;
          let consoleKey;
          if (managed) {
            managedPreview = undefined;
            const imported = input?.credentialId ? await setupKeys?.read(input.credentialId) : undefined;
            if (input?.credentialId && !imported) return { issue: 'Choose a saved key or enter an API key.' };
            const customSpeech = input?.customSpeech === true;
            if (!customSpeech && imported && imported.provider !== 'opencode') return { issue: 'Add your speech services to use this key.' };
            const modelKey = imported?.key ?? input?.modelKey;
            speech = managedSpeech({ customSpeech, modelKey });
            const checked = await dedicated.checkModel(modelKey, customSpeech, imported?.provider);
            if (checked.issue) return { issue: checked.issue };
            model = checked.model;
            if (imported && !customSpeech) consoleKey = modelKey;
          }
          const result = await connection.check({ action, connection: speech ?? speechConnection(input), model });
          if (managed && result.verification && setup === window) {
            managedPreview = { verification: result.verification, credentialId: input?.credentialId, model, consoleKey };
          }
          return result;
        }
        if (action === 'catalog') return await connection.check({
          action, target: input?.target,
          endpoint: { url: input?.endpoint?.url?.trim(), model: input?.endpoint?.model?.trim() || undefined,
            token: input?.endpoint?.token?.trim() || undefined }
        });
        return { issue: 'Choose a setup check.' };
      }
      if (setupInstance || mode === 'opencode-remote') return { issue: 'Connect to the OpenCode instance first.' };
      return await checkServices(mode, services, action, input, message => {
        if (!window.isDestroyed()) window.webContents.send('gateway:progress', message);
      });
    } catch (error) {
      return { issue: error.message };
    } finally {
      setupBusy = false;
    }
  });
  ipcMain.handle('gateway:save', async (event, choice) => {
    ensureSetupSender(event);
    if (setupBusy) return 'Setup is already running.';
    const window = setup;
    let origin;
    let code;
    let enrollmentCode;
    const dedicatedChoice = choice?.mode === 'managed' && !setupInstance;
    let managed = dedicatedChoice;
    let rollbackPhone;
    setupBusy = true;
    try {
      const connection = dedicatedChoice ? await startDedicated()
        : choice?.mode === setupConnection?.mode ? setupConnection?.connection : undefined;
      const phoneOrigin = dedicatedChoice && choice.phoneOrigin !== undefined ? phoneGatewayOrigin(choice.phoneOrigin) : undefined;
      if (dedicatedChoice) await dedicated.checkPhoneAddress(phoneOrigin, net.fetch);
      if (connection) {
        const config = choice.config;
        const preview = dedicatedChoice && managedPreview?.verification === choice.verification && managedPreview;
        if (dedicatedChoice && config && (!preview || preview.credentialId !== config.credentialId)) {
          return 'Test the current model and voice settings before finishing setup.';
        }
        const speech = config && ((dedicatedChoice && managedSpeech({ ...config, modelKey: preview.consoleKey ?? config.modelKey })) || speechConnection(config));
        const result = await connection.check({
          action: 'finish', connection: speech, verification: choice.verification, model: preview?.model
        });
        if (result.issue) return result.issue;
        origin = gatewayOrigin(result.url);
        managed ||= connection === dedicated.connection;
        if (managed && origin !== dedicated.origin) return 'Dedicated OpenCode returned an unexpected gateway address.';
        enrollmentCode = result.code;
        if (!/^[0-9a-f]{10}$/i.test(enrollmentCode ?? '')) return 'OpenCode did not return a desktop pairing code.';
      } else if (setupInstance || choice?.mode === 'opencode-remote') {
        return 'Connect to the OpenCode instance first.';
      } else if (choice?.mode === 'connect') {
        ({ origin, code } = gatewayInvitation(choice.origin, choice.code));
      } else {
        const result = await provision(choice?.mode, services, choice?.config, message => {
          if (!window.isDestroyed()) window.webContents.send('gateway:progress', message);
        });
        origin = gatewayOrigin(result.url);
        code = result.code;
      }
      if (code && !/^[0-9a-f]{10}$/i.test(code)) return 'Enter the 10-character pairing code.';
      if (quitting || setup !== window) return;
      if (dedicatedChoice && dedicated.phoneOrigin !== phoneOrigin) {
        const previous = dedicated.phoneOrigin;
        await dedicated.setPhoneOrigin(phoneOrigin);
        rollbackPhone = () => dedicated.setPhoneOrigin(previous);
      }
      const shared = managed ? dedicated.phoneOrigin : undefined;
      const updated = { origin, keepOnTop: settings.keepOnTop, ...(managed ? { managed: true } : {}),
        ...(shared ? { phoneOrigin: shared } : {}) };
      try {
        writeSettings(settingsFile, updated);
      } catch {
        return 'The address could not be saved. Check that fhone can write to its settings folder.';
      }
      rollbackPhone = undefined;
      if (origin !== settings.origin) assistant?.destroy();
      settings = updated;
    } catch (error) {
      return error.message;
    } finally {
      if (rollbackPhone) await rollbackPhone().catch(() => {});
      setupBusy = false;
    }
    if (quitting || setup !== window) return;
    if (process.platform === 'linux') tray.setContextMenu(trayMenu());
    window.close();
    openAssistant(code ? new URL(`/#pair=${code}`, origin).href : undefined, enrollmentCode);
  });
  ipcMain.handle('gateway:widget', async (event) => {
    ensureSetupSender(event);
    if (setupBusy) return 'Setup is already running.';
    setupBusy = true;
    try {
      await installWidget(join(source, app.isPackaged ? 'kde-widget' : 'packages/kde/package'));
    } catch (error) {
      return error.message;
    } finally {
      setupBusy = false;
    }
  });
  ipcMain.handle('gateway:help', async (event, tool) => {
    ensureSetupSender(event);
    const link = installLinks.get(tool);
    if (link) await shell.openExternal(link);
  });

  const image = nativeImage.createFromPath(join(assets, isMac ? 'trayTemplate.png' : 'tray.png'));
  if (isMac) image.setTemplateImage(true);
  tray = new Tray(image);
  tray.setToolTip('fhone');
  tray.on('click', toggleAssistant);
  tray.on('right-click', () => tray.popUpContextMenu(trayMenu()));
  if (process.platform === 'linux') tray.setContextMenu(trayMenu());
  if (pendingSetup) openSetupLink(pendingSetup);
  else openAssistant();
  pendingSetup = undefined;
}

app.setName('fhone');
if (app.requestSingleInstanceLock()) {
  if (app.isPackaged && !isMac) app.setAsDefaultProtocolClient('fhone');
  app.on('before-quit', (event) => {
    quitting = true;
    if (dedicated?.active) {
      event.preventDefault();
      void dedicated.stop().finally(() => app.quit());
    }
  });
  app.on('window-all-closed', () => {});
  app.on('open-url', (event, url) => { event.preventDefault(); openSetupLink(setupLink([url])); });
  app.on('activate', () => { if (tray && !quitting) setup ? show(setup) : openAssistant(); });
  app.on('second-instance', (_event, args) => {
    const instance = setupLink(args);
    if (instance) openSetupLink(instance);
    else if (tray && !quitting) setup ? show(setup) : openAssistant();
  });
  void app.whenReady().then(start);
} else {
  app.quit();
}
