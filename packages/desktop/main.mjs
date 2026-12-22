import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, screen, shell, systemPreferences, Tray } from 'electron';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { gatewayInvitation, gatewayOrigin, matchesOrigin, phoneGatewayOrigin, readSettings, writeSettings } from './settings.mjs';
import { enrollDesktop, localOpenCode, openCodeSetup, setupLink, speechConnection } from './opencode-setup.mjs';
import { ManagedOpenCode, managedSpeech } from './managed-opencode.mjs';
const { LocalSpeech } = await import(app.isPackaged ? './speech/local-speech.mjs' : '../gateway/src/speech/local-speech.mjs');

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
let localSpeech;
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
let setupPreviewResult;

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
  setupPreviewResult = undefined;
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
  configurePermissions(contents, url => contents.mainFrame.url === setupPageUrl &&
    [setupPageUrl, 'file://', 'file:'].includes(url), false);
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
      setupPreviewResult = undefined;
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

function configurePermissions(contents, matches, allowSpeakers = true) {
  const trusted = (sender, frame, url) => sender === contents && !contents.isDestroyed() &&
    frame && matches(url);
  contents.session.setPermissionCheckHandler((sender, permission, requestingOrigin, details) => {
    if (!trusted(sender, details.isMainFrame, requestingOrigin)) return false;
    if (permission === 'speaker-selection') return allowSpeakers;
    return permission === 'media' && details.mediaType === 'audio' &&
      (!isMac || systemPreferences.getMediaAccessStatus('microphone') === 'granted');
  });
  contents.session.setPermissionRequestHandler((sender, permission, respond, details) => {
    if (!trusted(sender, details.isMainFrame, details.requestingUrl)) return respond(false);
    if (permission === 'speaker-selection') return respond(allowSpeakers);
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

function localVoiceAccess(origin) {
  return Boolean(origin && localSpeech?.active && ['127.0.0.1', '[::1]', 'localhost'].includes(new URL(origin).hostname));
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
      ...(localVoiceAccess(origin) ? { preload: fileURLToPath(new URL('./assistant-preload.cjs', import.meta.url)) } : {}),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });
  assistant = window;
  const contents = window.webContents;
  configurePermissions(contents, url => matchesOrigin(url, origin));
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
  const { checkRequirements, checkServices, findFholdGateways, installWidget, pairFholdGateway, provision, startLocalOpenCode } = await provisioner;
  app.userAgentFallback += ` FhoneDesktop/${app.getVersion()}`;
  if (isMac) void app.dock?.hide();
  if (process.platform === 'win32') app.setAppUserModelId('dev.fwdslsh.fhone.desktop');
  Menu.setApplicationMenu(isMac ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]) : null);
  const path = app.getPath('userData');
  mkdirSync(path, { recursive: true });
  settingsFile = join(path, 'gateway.json');
  settings = readSettings(settingsFile);
  localSpeech = new LocalSpeech(join(path, 'speech'), { loadRuntime: async () => (await import('sherpa-onnx-node')).default });
  await localSpeech.restore().catch(() => {
    dialog.showErrorBox('Local speech is unavailable', 'Open Gateway setup to restore the local speech models, or check that the speech port is available.');
  });
  dedicated = new ManagedOpenCode({
    directory: join(path, 'managed'),
    binary: join(source, app.isPackaged ? 'opencode-runtime' : 'packages/desktop/build-resources/opencode',
      process.platform === 'win32' ? 'opencode.exe' : 'opencode'),
    plugin: services.plugin,
    policy: join(source, app.isPackaged ? 'opencode-policy.json' : 'packages/desktop/opencode-policy.json'),
    onExit: () => {
      if (!quitting && settings.managed && assistant) gatewayFailed(assistant, 'Dedicated OpenCode stopped. Reopen fhone to start it again.');
    }
  });

  ipcMain.handle('gateway:read', async (event) => {
    ensureSetupSender(event);
    return { origin: settings.origin, managed: settings.managed, phoneOrigin: settings.phoneOrigin, issue: setupIssue || settings.issue,
      handoff: Boolean(setupInstance), kde: process.platform === 'linux', localVoices: await localSpeech.voices() };
  });
  ipcMain.handle('gateway:detect', async (event) => {
    ensureSetupSender(event);
    if (await localOpenCode().catch(() => undefined)) return 'running';
    if ((await checkRequirements('opencode', services)).ok) return 'installed';
  });
  const downloadProgress = (window) => (message) => {
    if (!window.isDestroyed()) window.webContents.send('gateway:progress', message);
  };
  const allowsLocalSpeech = (mode) => (mode === 'managed' && !setupInstance) ||
    (mode === 'opencode' && (setupConnection?.local === true || (!setupInstance && !setupConnection)));
  const speechChecks = () => import(pathToFileURL(join(services.root, 'packages/gateway/src/setup-check.mjs')).href);
  async function previewLocalVoice(voice, progress) {
    const speech = await localSpeech.connection(voice === 'default' ? undefined : voice, progress);
    const { setupVoicePreview } = await speechChecks();
    return setupVoicePreview(speech);
  }
  async function chooseLocalVoice(window, progress) {
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      title: 'Import voice', properties: ['openFile'], filters: [{ name: 'WAV audio', extensions: ['wav'] }]
    });
    if (canceled || window.isDestroyed()) return {};
    const voice = await localSpeech.importVoice(filePaths[0]);
    return { voice, ...await previewLocalVoice(voice.id, progress).catch(error => ({ issue: error.message })) };
  }
  let localVoiceBusy = false;
  for (const [channel, action] of [['local-voice:choose', (window) => chooseLocalVoice(window)],
    ['local-voice:preview', (_window, id) => previewLocalVoice(id)]]) {
    ipcMain.handle(channel, async (event, id) => {
      const window = assistant;
      const origin = settings.origin;
      if (!window?.isVisible() || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame ||
          !localVoiceAccess(origin) || event.senderFrame?.origin !== origin) {
        return { issue: 'Open the desktop app on the computer running local speech to manage its voices.' };
      }
      if (setupBusy || localVoiceBusy) return { issue: 'Wait for the current voice operation to finish.' };
      localVoiceBusy = true;
      try {
        const gateway = dedicated.origin === origin ? origin : (await openCodeSetup().catch(() => undefined))?.url;
        if (!matchesOrigin(gateway, origin) || assistant !== window || event.senderFrame?.origin !== origin) {
          return { issue: 'Open the desktop app on the computer running local speech to manage its voices.' };
        }
        return await action(window, id);
      } catch (error) {
        return { issue: error.message };
      } finally {
        localVoiceBusy = false;
      }
    });
  }
  ipcMain.handle('gateway:local-speech', async (event, mode) => {
    ensureSetupSender(event);
    if (setupBusy || !allowsLocalSpeech(mode)) return 'Local speech is available for OpenCode on this computer.';
    setupBusy = true;
    try {
      await localSpeech.prepare(downloadProgress(setup));
    } catch (error) {
      return error.message;
    } finally {
      setupBusy = false;
    }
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
    setupPreviewResult = undefined;
    if (mode === 'fhold' && !setupInstance) {
      try {
        const assistants = await findFholdGateways();
        const ok = assistants.some(({ state, canEnable }) => state === 'ready' || canEnable);
        return { ok, assistants, message: assistants.length ? ''
          : 'No running fHold Assistants were found on this computer.' };
      } catch (error) {
        return { ok: false, assistants: [], message: error.message };
      }
    }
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
        return { ...status, localSpeech: status.ok, proxyTarget: dedicated.origin, savedKeys: keys?.choices };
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
        setupConnection = { mode, connection, local: true };
        return { ...setupStatus(status, 'Dedicated OpenCode is ready on this computer.'), localSpeech: true };
      }
      const connected = await openCodeSetup(instance).catch(() => undefined);
      if (setup !== window || probe !== setupProbe) return;
      if (connected) {
        setupConnection = { mode, connection: connected, local: true };
        return { ...setupStatus(connected), localSpeech: true };
      }
      setupConnection = undefined;
      if (instance) return { ok: false, remote: true, message: 'Enter the OpenCode address and password for the server that opened setup.' };
    }
    const status = await checkRequirements(mode, services);
    return { ...status, localSpeech: mode === 'opencode' && status.ok };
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
  async function managedModel(input) {
    const imported = input?.credentialId ? await setupKeys?.read(input.credentialId) : undefined;
    if (input?.credentialId && !imported) return { issue: 'Choose a saved key or enter an API key.' };
    const provider = imported?.provider ?? input?.modelProvider;
    if (provider && !['opencode', 'opencode-go', 'openai'].includes(provider)) return { issue: 'Choose a supported model provider.' };
    if (!input?.localSpeech && !input?.customSpeech && provider !== 'opencode') {
      return { issue: 'Choose an OpenCode Console key for Console speech, or use another speech service.' };
    }
    const key = imported?.key ?? input?.modelKey;
    const checked = await dedicated.checkModel(key, provider);
    return checked.issue ? checked : { model: checked.model, key };
  }
  ipcMain.handle('gateway:check', async (event, { mode, action, input }) => {
    ensureSetupSender(event);
    if (setupBusy || localVoiceBusy) return { issue: 'A setup operation is already running.' };
    const window = setup;
    setupBusy = true;
    try {
      if (action === 'voice-preview' || action === 'voice-import') {
        if (!allowsLocalSpeech(mode)) return { issue: 'Local speech needs an OpenCode server on this computer.' };
        return action === 'voice-import' ? await chooseLocalVoice(window, downloadProgress(window))
          : await previewLocalVoice(input?.voice, downloadProgress(window));
      }
      const managed = mode === 'managed' && !setupInstance;
      const connection = managed ? await startDedicated() : mode === setupConnection?.mode ? setupConnection?.connection : undefined;
      if (managed && action === 'model') {
        return { issue: (await managedModel(input)).issue };
      }
      if (action === 'preview' && (connection || (mode === 'opencode' && allowsLocalSpeech(mode) && (input?.localSpeech || input?.utterance)))) {
        setupPreviewResult = undefined;
        const offline = input?.localSpeech === true;
        if (offline && !allowsLocalSpeech(mode)) return { issue: 'Local speech needs an OpenCode server on this computer.' };
        let speech;
        let model;
        let consoleKey;
        if (managed) {
          const checked = await managedModel(input);
          if (checked.issue) return { issue: checked.issue, modelIssue: true };
          model = checked.model;
          if (!offline && !input?.customSpeech) {
            consoleKey = checked.key;
            speech = managedSpeech({ modelKey: consoleKey });
          }
        }
        speech ??= offline ? await localSpeech.connection(input?.voice, downloadProgress(window)) : speechConnection(input);
        let result;
        if (connection) {
          result = await connection.check({ action, connection: speech, model, utterance: input?.utterance });
        } else {
          let opencode = await localOpenCode().catch(() => undefined);
          if (!opencode) {
            await startLocalOpenCode(services);
            opencode = await localOpenCode().catch(() => undefined);
          }
          if (!opencode) return { issue: 'Could not reach the local OpenCode service. Open OpenCode and try again.' };
          const { setupPreview } = await speechChecks();
          result = await setupPreview({ ...speech, opencode, utterance: input?.utterance });
          if (result.audio && result.transcript && !result.openCodeIssue && !result.transcriptionIssue && !result.speechIssue) {
            result.verification = crypto.randomUUID();
          }
        }
        if (result.verification && setup === window) {
          setupPreviewResult = { mode, verification: result.verification, offline, credentialId: input?.credentialId,
            model, consoleKey, localVoice: offline ? speech.voice : undefined };
        }
        return result;
      }
      if (connection) {
        if (action === 'catalog') return await connection.check({
          action, target: input?.target,
          endpoint: { url: input?.endpoint?.url?.trim(), model: input?.endpoint?.model?.trim() || undefined,
            token: input?.endpoint?.token?.trim() || undefined }
        });
        return { issue: 'Choose a setup check.' };
      }
      if (setupInstance || mode === 'opencode-remote') return { issue: 'Connect to the OpenCode instance first.' };
      return await checkServices(mode, services, action, input, downloadProgress(window));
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
      const offline = choice.config?.localSpeech === true;
      const preview = setupPreviewResult?.mode === choice.mode &&
        setupPreviewResult?.verification === choice.verification ? setupPreviewResult : undefined;
      if (choice.config && (dedicatedChoice || offline) && (!preview || preview.offline !== offline ||
          preview.credentialId !== choice.config.credentialId ||
          (offline && (!allowsLocalSpeech(choice.mode) || preview.localVoice !== choice.config.voice)))) {
        return 'Test the current model and voice settings before finishing setup.';
      }
      const local = offline ? await localSpeech.connection(choice.config.voice) : undefined;
      if (local) await localSpeech.activate();
      if (connection) {
        const config = choice.config;
        const speech = config && (local ?? ((dedicatedChoice && managedSpeech({ ...config, modelKey: preview?.consoleKey ?? config.modelKey })) || speechConnection(config)));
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
      } else if (choice?.mode === 'fhold') {
        const paired = await pairFholdGateway(choice.assistant, choice.enable === true ? async (name) => {
          if (quitting || setup !== window || window.isDestroyed()) return false;
          const { response } = await dialog.showMessageBox(window, {
            type: 'question', message: `Enable the fhone gateway on ${name}?`,
            detail: 'fHold will restart this instance to apply the change. This may interrupt active work.',
            buttons: ['Cancel', 'Enable and restart'], defaultId: 0, cancelId: 0, noLink: true
          });
          if (response !== 1 || quitting || setup !== window || window.isDestroyed()) return false;
          downloadProgress(window)('Enabling the gateway and restarting the Assistant…');
          return true;
        } : undefined);
        if (!paired) return;
        origin = gatewayOrigin(paired.url);
        enrollmentCode = paired.code;
      } else {
        const result = await provision(choice?.mode, services, local ?? choice?.config, downloadProgress(window));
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
    localSpeech?.close();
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
