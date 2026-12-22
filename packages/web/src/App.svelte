<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { AssistantClient } from '@assistant/protocol/client';
  import { httpsLink, isTerminal, pairingCodePattern, profileSchema, type AgentModel, type Approval, type ApprovalReply, type BuiltInSpeechStatus, type CommandInput, type Envelope, type EventPayloads, type SpeechCatalog, type ModularSettings, type OpenCodeInstance, type OpenCodeInstanceInput, type OpenCodeSession, type OpenCodeSessionHistory, type OpenCodeSessionPage, type OpenCodeSessionRef, type PairingCode, type Profile, type ProjectAgents, type ProviderInfo, type SpeechProviderInput, type Task } from '@assistant/protocol';
  import Icon from './Icon.svelte';
  import Picker from './Picker.svelte';
  import SessionBrowser from './SessionBrowser.svelte';
  import PairingInvite from './PairingInvite.svelte';
  import OpenCodeConnectionForm from './OpenCodeConnectionForm.svelte';
  import SpeechProviderForm from './SpeechProviderForm.svelte';
  import Waveform from './Waveform.svelte';
  import ApprovalCard from './ApprovalCard.svelte';
  import TaskCard from './TaskCard.svelte';
  import { androidPhoneInputs, BrowserAudio } from './audio';
  import { PlaybackQueue } from './playback-queue';
  import { createPlatform, type PlatformAdapter, type Theme } from './platform';
  import type { AssistantState, AudioFeatures } from './visualization';

  type View = 'overview' | 'transcript' | 'tasks' | 'settings';
  type SettingsPage = 'profile' | 'audio' | 'opencode' | 'devices';
  type Device = { id: string; name: string; createdAt: number; revoked: number | null };
  type ProfileItem = { id: string; profile: Profile };
  type Bootstrap = { defaultAgents?: Record<string, string>; defaultModels?: Record<string, AgentModel>; projectInstances?: Record<string, string>; instances?: OpenCodeInstance[]; deviceId: string; tasks: Task[]; profiles: ProfileItem[]; projects: string[]; providers: ProviderInfo[]; devices: Device[]; builtInSpeech?: boolean };
  type Line = { id: string; speaker: 'assistant' | 'user'; text: string };
  type ConversationView = { session: EventPayloads['session.started']; lines: Line[]; partial: string; approvals: Approval[]; working: boolean };
  const tokenKey = 'assistant.device-token';
  const speakerVolumeKey = 'assistant.speaker-volume';
  const defaultSpeakerVolume = 70;
  const initialToken = localStorage.getItem(tokenKey) ?? '';
  let token = $state(initialToken);
  let view = $state<View>('overview');
  let connection = $state<'connecting' | 'connected' | 'disconnected' | 'unpaired'>(initialToken ? 'connecting' : 'unpaired');
  let platform: PlatformAdapter | undefined = $state();
  const isDesktopCompanion = /\bFhoneDesktop\/\d/.test(navigator.userAgent);
  let isWidget = $derived(isDesktopCompanion || (platform?.capabilities().activation ?? false));
  const phoneViewport = matchMedia('(max-width: 780px) and (pointer: coarse)');
  const isAndroid = /\bAndroid\b/i.test(navigator.userAgent);
  let isPhoneViewport = $state(phoneViewport.matches);
  let compactVoiceLayout = $derived(isPhoneViewport || isWidget);
  const canRequestFullscreen = document.fullscreenEnabled && matchMedia('(pointer: coarse)').matches
    && !matchMedia('(display-mode: fullscreen)').matches;
  let fullscreen = $state(Boolean(document.fullscreenElement));
  let tasks = $state<Task[]>([]);
  let profiles = $state<ProfileItem[]>([]);
  let profileOptions = $derived(profiles.map(({ id, profile }) => ({ value: id, label: profile.name })));
  let providers = $state<ProviderInfo[]>([]);
  let instances = $state<OpenCodeInstance[]>([]);
  let projectInstances = $state<Record<string, string>>({});
  let projects = $state<string[]>([]);
  let devices = $state<Device[]>([]);
  let deviceId = $state('');
  let profileId = $state(localStorage.getItem('assistant.profile') ?? 'default');
  let selected = $derived(profiles.find((item) => item.id === profileId)?.profile ?? profiles[0]?.profile);
  let activeProfile = $state<Profile>();
  let edit = $state<Profile>();
  let voiceInput = $state('');
  let provider = $derived(providers.find((item) => item.id === selected?.voice.provider));
  let editProvider = $derived(providers.find((item) => item.id === edit?.voice.provider));
  let editedProject = $derived(edit?.delegation.defaultProject ?? '');
  let routeProfile = $derived(activeProfile ?? selected);
  let chosenSession = $state<OpenCodeSession>();
  let sessionBrowser = $state<SessionBrowser>();
  let routeProject = $derived(routeProfile?.delegation.defaultProject ?? '');
  let configuredAgents = $state<Record<string, string>>({});
  let configuredModels = $state<Record<string, AgentModel>>({});
  let routeInstanceId = $derived(chosenSession?.instanceId ?? routeProfile?.delegation.instanceId ?? projectInstances[routeProject]);
  let routeInstance = $derived(instances.find((item) => item.id === routeInstanceId));
  let needsSetup = $derived(Boolean(selected && (!provider || (provider.defaults && !routeInstance))));
  let projectDefaults = $derived(!routeProfile?.delegation.instanceId || routeInstanceId === projectInstances[routeProject]);
  let routeAgent = $derived(chosenSession ? chosenSession.agent : routeProfile?.delegation.agents?.[routeProject] ?? (projectDefaults ? configuredAgents[routeProject] : undefined));
  let routeModel = $derived(chosenSession ? chosenSession.model : routeProfile?.delegation.models?.[routeProject] ?? (projectDefaults ? configuredModels[routeProject] : undefined));
  let editInstance = $derived(instances.find((item) => item.id === (edit?.delegation.instanceId ?? projectInstances[editedProject])));
  let addingInstance = $state(false);
  let addingSpeech = $state(false);
  let builtInSpeechSupported = $state(false);
  let builtInSpeech = $state<BuiltInSpeechStatus>();
  let enablingSpeech = $state(false);
  let builtInTarget: Profile | undefined;
  let editSpeech = $derived(edit?.voice.models?.speechModel || editProvider?.defaults?.speechModel || '');
  const modelFields: { key: 'transcriptionModel' | 'speechModel'; label: string; kind: 'transcription' | 'speech' }[] = [
    { key: 'transcriptionModel', label: 'Transcription model', kind: 'transcription' },
    { key: 'speechModel', label: 'Speech model', kind: 'speech' }
  ];
  let editId = $state('default');
  let settingsPage = $state<SettingsPage>('profile');
  const wideSettings = matchMedia('(min-width: 701px)');
  let verticalSettingsTabs = $state(wideSettings.matches);
  let agents = $state<ProjectAgents>();
  let speechModels = $state<SpeechCatalog>();
  let voiceOptions = $derived(speechModels?.voices[editSpeech] ?? editProvider?.voices ?? []);
  let fixedVoices = $derived(editProvider?.builtIn || (speechModels?.allowCustomVoices === false && editSpeech === editProvider?.defaults?.speechModel));
  let voiceSampleUrl = $state('');
  let voiceSampleBusy = $state(false);
  let voiceSamplePlayer = $state<HTMLAudioElement>();
  let discardingAudio = false;
  let pageError = $state('');
  let settingsNotice = $state('');
  let pairCode = $state('');
  let deviceName = $state(isDesktopCompanion ? 'fhone desktop' : 'This browser');
  let issuedCode = $state<PairingCode>();
  let input = $state('');
  let inputDevice = $state(localStorage.getItem('assistant.input-device') ?? '');
  let outputDevice = $state(localStorage.getItem('assistant.output-device') ?? '');
  const savedSpeakerVolume = Number(localStorage.getItem(speakerVolumeKey) ?? defaultSpeakerVolume);
  let speakerVolume = $state(savedSpeakerVolume >= 0 && savedSpeakerVolume <= 100 ? savedSpeakerVolume : defaultSpeakerVolume);
  let audioDevices = $state<MediaDeviceInfo[]>([]);
  let phoneInputs = $derived(androidPhoneInputs(isAndroid && !isWidget ? audioDevices : []));
  let audioInputLabel = $derived(phoneInputs.speaker ? 'Phone audio route' : 'Microphone');
  let pendingAudioInput = $state<string>();
  let switchingInput = $derived(pendingAudioInput !== undefined);
  let displayedInput = $derived(pendingAudioInput ?? inputDevice);
  let playbackLevel = $derived(phoneInputs.speaker && inputDevice === phoneInputs.speaker ? speakerVolume / 100 : 1);
  let phoneOutputOptions = $derived([
    ...(phoneInputs.speaker ? [{ value: phoneInputs.speaker, label: 'Speaker', icon: 'speaker' }] : []),
    ...(phoneInputs.earpiece ? [{ value: phoneInputs.earpiece, label: 'Earpiece', icon: 'earpiece' }] : [])
  ]);
  let lines = $state<Line[]>([]);
  let partial = $state('');
  let conversationApprovals = $state<Approval[]>([]);
  let audio = $state<AudioFeatures>({});
  let active = $state(false);
  let opening = $state(false);
  let voice = $state(false);
  let muted = $state(false);
  let listening = $state(false);
  let speaking = $state(false);
  let playing = $state(false);
  let busyProfiles = $state<string[]>([]);
  let busy = $derived(busyProfiles.includes(profileId));
  let processing = $state(false);
  let currentConversation = $state('');
  let endingConversation = '';
  let handoffEvent = '';
  let nativeSessionId = $state<string>();
  let activeProvider = $state<ProviderInfo>();
  let issue = $state<{ url: string; id?: string; taskId?: string }>();
  let taskFilter = $state<'all' | 'active' | 'completed'>('all');
  let client: AssistantClient | undefined;
  let player = $state.raw<BrowserAudio>();
  let queuedPlayback = $state(false);
  let replyTarget = $state<string>();
  let waitingReplies = $state(0);
  const conversations = new Map<string, ConversationView>();
  let conversationProfiles = $state<Record<string, string>>({});
  const playback = new PlaybackQueue({
    send: (command) => client?.send(command) ?? false,
    play: (samples, rate) => player?.play(samples, rate),
    stop: () => player?.interrupt(),
    changed: (target, waiting) => { replyTarget = target; waitingReplies = waiting; },
    started: (id) => { if (!opening) followConversation(id); }
  });
  let replyName = $derived(profiles.find(({ id }) => id === conversationProfiles[replyTarget ?? ''])?.profile.name);
  let pending: string[] = [];
  let scrollPanel = $state<HTMLElement>();
  let startTimeout: ReturnType<typeof setTimeout> | undefined;
  let epochs = 0;

  let currentProvider = $derived(activeProvider ?? provider);
  let activeCount = $derived(tasks.filter((task) => !isTerminal(task.status)).length);
  let visibleTasks = $derived(tasks.filter((task) => taskFilter === 'all' || (taskFilter === 'active' ? !isTerminal(task.status) : isTerminal(task.status))));
  let visualState: AssistantState = $derived(
    connection !== 'connected' || currentProvider?.available === false ? 'disconnected'
      : listening && (speaking || playing) ? 'overlap' : speaking || playing ? 'speaking'
      : muted ? 'muted' : processing ? 'processing' : active && voice ? 'listening' : 'idle'
  );
  let phaseText = $derived(
    connection !== 'connected' ? connection === 'connecting' ? 'Connecting' : 'Disconnected'
      : currentProvider?.available === false ? 'Provider unavailable' : opening ? 'Starting'
      : visualState === 'overlap' ? 'Both speaking' : visualState === 'speaking' ? 'Assistant speaking'
      : conversationApprovals.length ? 'Needs your response' : muted ? 'Microphone muted' : processing ? 'Processing' : active && voice ? 'Listening' : ''
  );
  let canEndTextSession = $derived(active && !voice && !opening);
  let canInterrupt = $derived(!conversationApprovals.length && active && (playing || speaking || processing));
  let voiceAction = $derived.by(() => {
    if (connection === 'disconnected') return { label: 'Reconnect to gateway', text: 'Reconnect', icon: 'reload', run: connect };
    if (busy && !active && !opening) return { label: 'Take over', icon: 'mic', run: toggleVoice };
    if (!active && needsSetup && !opening && connection === 'connected') return { label: 'Set up assistant', icon: 'settings', run: setupAssistant };
    if ((active && voice) || opening) return { label: 'End conversation', icon: 'stop', run: toggleVoice, end: true };
    return { label: active ? 'Enable microphone' : 'Start conversation', icon: 'mic', run: toggleVoice, disabled: connection !== 'connected' };
  });

  const viewFocus: Record<View, string> = {
    overview: 'voice-controls', transcript: 'transcript-title', tasks: 'tasks-title', settings: 'settings-title'
  };
  const settingsPages: { id: SettingsPage; label: string }[] = [
    { id: 'profile', label: 'Profile' },
    { id: 'audio', label: 'Audio' },
    { id: 'opencode', label: 'OpenCode' },
    { id: 'devices', label: 'Devices' }
  ];

  function setTheme(theme: Theme) {
    if (typeof theme.accent === 'string' && CSS.supports('color', theme.accent)) {
      document.documentElement.style.setProperty('--focus', theme.accent);
    }
    if (/^#[0-9a-f]{6}$/i.test(theme.background ?? '')) {
      const red = parseInt(theme.background.slice(1, 3), 16);
      const green = parseInt(theme.background.slice(3, 5), 16);
      const blue = parseInt(theme.background.slice(5, 7), 16);
      document.documentElement.dataset.theme = 0.2126 * red + 0.7152 * green + 0.0722 * blue < 128 ? 'dark' : 'light';
    }
  }

  onMount(() => {
    readPairingLink();
    if (isDesktopCompanion) document.documentElement.dataset.host = 'widget';
    let disposed = false;
    let cleanup = () => {};
    void createPlatform().then(async (adapter) => {
      if (disposed) return;
      platform = adapter;
      if (adapter.capabilities().activation) deviceName = 'KDE widget';
      setTheme(await adapter.getTheme());
      const theme = adapter.onTheme(setTheme);
      const activate = adapter.onActivate((startOnly) => { if (!startOnly || (!active && !opening)) void toggleVoice(); });
      cleanup = () => { theme(); activate(); };
    });
    if (token) void connect();
    void refreshAudioDevices();
    navigator.mediaDevices?.addEventListener('devicechange', refreshAudioDevices);
    const updateFullscreen = () => { fullscreen = Boolean(document.fullscreenElement); };
    const updatePhoneViewport = () => { isPhoneViewport = phoneViewport.matches; };
    const updateSettingsOrientation = () => { verticalSettingsTabs = wideSettings.matches; };
    document.addEventListener('fullscreenchange', updateFullscreen);
    window.addEventListener('hashchange', readPairingLink);
    phoneViewport.addEventListener('change', updatePhoneViewport);
    wideSettings.addEventListener('change', updateSettingsOrientation);
    return () => {
      disposed = true;
      cleanup();
      client?.close();
      player?.close();
      navigator.mediaDevices?.removeEventListener('devicechange', refreshAudioDevices);
      document.removeEventListener('fullscreenchange', updateFullscreen);
      window.removeEventListener('hashchange', readPairingLink);
      phoneViewport.removeEventListener('change', updatePhoneViewport);
      wideSettings.removeEventListener('change', updateSettingsOrientation);
    };
  });

  $effect(() => {
    player?.setOutputLevel(playbackLevel);
  });

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    } catch {
      pageError = 'Full screen is unavailable in this browser.';
    }
  }

  $effect(() => {
    if ((view === 'overview' || view === 'transcript') && (lines.length || partial || conversationApprovals.length)) queueMicrotask(() => scrollPanel?.scrollTo({ top: scrollPanel.scrollHeight }));
  });

  $effect(() => {
    const project = editedProject;
    const instanceId = edit?.delegation.instanceId;
    const directory = edit?.delegation.directory?.trim();
    if (view !== 'settings' || !project || !token) return;
    let current = true;
    agents = undefined;
    const params = new URLSearchParams({ project });
    if (instanceId) params.set('instanceId', instanceId);
    if (directory?.startsWith('/')) params.set('directory', directory);
    void api<ProjectAgents>(`/project-agents?${params}`).then((value) => {
      if (current) agents = value;
    }).catch(() => undefined);
    return () => { current = false; };
  });
  $effect(() => {
    const chosen = editProvider;
    if (view !== 'settings' || !chosen?.defaults || !token) return;
    let current = true;
    speechModels = undefined;
    void api<SpeechCatalog>(`/speech-models?provider=${encodeURIComponent(chosen.id)}`).then((value) => {
      if (current) speechModels = value;
    }).catch(() => undefined);
    return () => { current = false; };
  });
  $effect(() => {
    if (view !== 'settings' || settingsPage !== 'audio' || !builtInSpeechSupported || !token) return;
    const delay = builtInSpeech?.state === 'preparing' ? 800 : undefined;
    if (builtInSpeech && delay === undefined) return;
    const request = new AbortController();
    const timer = setTimeout(() => {
      void api<BuiltInSpeechStatus>('/voice-providers/built-in', { signal: request.signal })
        .then((status) => { if (!request.signal.aborted && !enablingSpeech) updateBuiltIn(status); })
        .catch((error) => {
          if (!request.signal.aborted && !enablingSpeech) updateBuiltIn({ state: 'failed', message: error.message });
        });
    }, delay ?? 0);
    return () => { clearTimeout(timer); request.abort(); };
  });

  function changeModel<K extends keyof ModularSettings>(field: K, value: ModularSettings[K]) {
    if (edit) edit.voice.models = { ...edit.voice.models, [field]: value };
  }

  function applyInstance(profile: Profile, value: string) {
    const fallback = projectInstances[profile.delegation.defaultProject];
    const current = profile.delegation.instanceId ?? fallback;
    const next = value || fallback;
    profile.delegation.instanceId = value || undefined;
    if (current === next) return;
    profile.delegation.agents = undefined;
    profile.delegation.models = undefined;
    profile.delegation.directory = undefined;
  }

  function changeInstance(value: string) {
    if (edit) applyInstance(edit, value);
  }

  async function addInstance(connection: OpenCodeInstanceInput) {
    const instance = await api<OpenCodeInstance>('/opencode-instances', { method: 'POST', body: JSON.stringify(connection) });
    instances = [...instances, instance];
    return instance;
  }

  async function registerInstance(connection: OpenCodeInstanceInput) {
    const target = edit;
    pageError = '';
    try {
      const instance = await addInstance(connection);
      if (edit === target) changeInstance(instance.id);
      return true;
    } catch (error) { showError(error); return false; }
  }

  function changeVoiceProvider(value: string) {
    if (!edit || !value) return;
    builtInTarget = undefined;
    clearVoiceSample();
    edit.voice = { provider: value, voice: 'default' };
    voiceInput = '';
  }

  function updateBuiltIn(status: BuiltInSpeechStatus) {
    builtInSpeech = status;
    if (status.state === 'ready') {
      providers = [...providers.filter(({ id }) => id !== status.provider.id), status.provider];
      if (edit && edit === builtInTarget && view === 'settings' && settingsPage === 'audio') changeVoiceProvider(status.provider.id);
    }
    if (status.state !== 'preparing') builtInTarget = undefined;
  }

  async function enableBuiltInSpeech() {
    builtInTarget = edit;
    enablingSpeech = true;
    pageError = '';
    try { updateBuiltIn(await api<BuiltInSpeechStatus>('/voice-providers/built-in', { method: 'POST' })); }
    catch (error) {
      builtInTarget = undefined;
      showError(error);
    } finally { enablingSpeech = false; }
  }

  async function addSpeech(connection: SpeechProviderInput) {
    const provider = await api<ProviderInfo>('/voice-providers', { method: 'POST', body: JSON.stringify(connection) });
    providers = [...providers, provider];
    return provider;
  }

  async function registerSpeech(connection: SpeechProviderInput) {
    const target = edit;
    pageError = '';
    try {
      const provider = await addSpeech(connection);
      if (edit === target) changeVoiceProvider(provider.id);
      return true;
    } catch (error) {
      showError(error);
      return false;
    }
  }

  function changeAgent(value: string) {
    if (!edit || !editedProject) return;
    const choices = { ...edit.delegation.agents };
    const choice = value.trim();
    if (choice) choices[editedProject] = choice;
    else delete choices[editedProject];
    edit.delegation.agents = choices;
  }

  function changeAgentModel(value: string) {
    if (!edit || !editedProject) return;
    const choices = { ...edit.delegation.models };
    const model = value.trim();
    if (model) {
      const slash = model.indexOf('/');
      choices[editedProject] = { providerID: slash > 0 ? model.slice(0, slash) : ' ', id: slash > 0 ? model.slice(slash + 1) : model };
    } else delete choices[editedProject];
    edit.delegation.models = choices;
  }

  function go(next: View) {
    if (next === view) return;
    clearVoiceSample();
    view = next;
    if (next === 'settings') {
      prepareEdit(profileId);
      void refreshAudioDevices();
    }
    void tick().then(() => {
      if (view === next) document.getElementById(viewFocus[next])?.focus({ preventScroll: true });
    });
  }
  function showSettingsPage(page: SettingsPage) {
    if (page !== settingsPage) clearVoiceSample();
    settingsPage = page;
  }
  function navigateSettingsTabs(event: KeyboardEvent, index: number) {
    const previous = verticalSettingsTabs ? 'ArrowUp' : 'ArrowLeft';
    const next = verticalSettingsTabs ? 'ArrowDown' : 'ArrowRight';
    const count = settingsPages.length;
    let destination: number;
    if (event.key === previous) destination = (index - 1 + count) % count;
    else if (event.key === next) destination = (index + 1) % count;
    else if (event.key === 'Home') destination = 0;
    else if (event.key === 'End') destination = count - 1;
    else return;
    event.preventDefault();
    const { id } = settingsPages[destination];
    showSettingsPage(id);
    document.getElementById(`settings-tab-${id}`)?.focus();
  }
  function setupAssistant() {
    go('settings');
    showSettingsPage(routeInstance ? 'audio' : 'opencode');
  }
  function prepareEdit(id: string) {
    clearVoiceSample();
    editId = id;
    addingInstance = false;
    addingSpeech = false;
    settingsNotice = '';
    const profile = profiles.find((item) => item.id === id)?.profile ?? selected;
    edit = profile ? JSON.parse(JSON.stringify(profile)) as Profile : undefined;
    voiceInput = profile?.voice.voice === 'default' ? '' : profile?.voice.voice ?? '';
  }
  function changeVoice(value: string) {
    clearVoiceSample();
    voiceInput = value;
  }
  function clearVoiceSample() {
    if (!voiceSampleUrl) return;
    voiceSamplePlayer?.pause();
    URL.revokeObjectURL(voiceSampleUrl);
    voiceSampleUrl = '';
  }
  async function sampleProfileVoice(importing: boolean) {
    const local = window.fhoneLocalVoice;
    const builtin = editProvider?.builtIn;
    if ((!builtin && !local) || (builtin && importing) || !fixedVoices || voiceSampleBusy) return;
    const profile = edit;
    const previousVoice = voiceInput;
    clearVoiceSample();
    pageError = '';
    voiceSampleBusy = true;
    try {
      const id = voiceOptions.includes(voiceInput) ? voiceInput : editProvider?.voices[0] ?? 'default';
      const result = builtin
        ? await api<{ audio?: string; issue?: string; voice?: undefined }>('/voice-providers/built-in/sample', { method: 'POST', body: JSON.stringify({ voice: id }) })
        : await (importing ? local!.choose() : local!.preview(id));
      if (edit !== profile || voiceInput !== previousVoice || view !== 'settings' || settingsPage !== 'profile') return;
      if (result.voice && speechModels) {
        const { id, label } = result.voice;
        speechModels = { ...speechModels, voices: { ...speechModels.voices, [editSpeech]: [...voiceOptions, id] },
          voiceLabels: { ...speechModels.voiceLabels, [id]: label } };
        changeVoice(id);
      }
      if (result.audio) {
        const bytes = Uint8Array.from(atob(result.audio), (byte) => byte.charCodeAt(0));
        voiceSampleUrl = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
        await tick();
        await voiceSamplePlayer?.play().catch(() => {});
      }
      if (result.issue) pageError = result.issue;
    } catch (error) {
      showError(error);
    } finally {
      voiceSampleBusy = false;
    }
  }
  function profileDraft(profile: Profile): Profile {
    return { ...profile, spokenName: profile.spokenName?.trim() || undefined,
      voice: { ...profile.voice, voice: voiceInput.trim() || 'default' } };
  }
  async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
    const headers = new Headers(options.headers);
    if (token) headers.set('Authorization', `Bearer ${token}`);
    if (options.body) headers.set('Content-Type', 'application/json');
    const result = await fetch(`/api${path}`, { ...options, headers, cache: 'no-store' });
    const data = await result.json();
    if (!result.ok) throw new Error(data.issues?.join(' · ') ?? data.error ?? 'Gateway request failed');
    return data as T;
  }

  async function pair(event: SubmitEvent) {
    event.preventDefault();
    pageError = '';
    try { await pairBrowser(pairCode, deviceName); }
    catch (error) { showError(error); }
  }

  async function pairBrowser(code: string, name: string) {
    const paired = await api<{ token: string }>('/pair', { method: 'POST', body: JSON.stringify({ code, name }) });
    localStorage.setItem(tokenKey, paired.token);
    token = paired.token;
    pairCode = '';
    await connect();
  }

  async function connect() {
    if (!token) return;
    client?.close();
    const epoch = ++epochs;
    connection = 'connecting';
    try {
      const result = await api<Bootstrap>('/bootstrap');
      if (epoch !== epochs) return;
      ({ deviceId, tasks, profiles, projects, providers, devices } = result);
      builtInSpeechSupported = result.builtInSpeech === true;
      builtInSpeech = undefined;
      instances = result.instances ?? [];
      projectInstances = result.projectInstances ?? {};
      configuredAgents = result.defaultAgents ?? {};
      configuredModels = result.defaultModels ?? {};
      if (!profiles.some((item) => item.id === profileId)) profileId = profiles[0]?.id ?? 'default';
      if (view === 'settings') prepareEdit(profileId);
      const cursorKey = `assistant.cursor.${deviceId}`;
      const saved = localStorage.getItem(cursorKey);
      client = new AssistantClient({
        token, cursor: saved ? JSON.parse(saved) : undefined,
        onCursor: (value) => localStorage.setItem(cursorKey, JSON.stringify(value)),
        onConnection: (next) => {
          if (next === 'unpaired') { unpair(); return; }
          connection = next;
          if (next === 'disconnected') resetSession();
        },
        onEvent: applyEvent,
        onAudio: (samples, playbackId) => {
          if (playbackId) playback.audio(playbackId, samples);
          else if (!queuedPlayback && !discardingAudio && !listening) player?.play(samples, currentProvider?.outputRate ?? 24_000);
        }
      });
      client.connect();
    } catch (error) {
      if (epoch !== epochs) return;
      if (error instanceof Error && error.message === 'Pair this device first') unpair();
      else { connection = 'disconnected'; showError(error); }
    }
  }

  function unpair() {
    ++epochs;
    client?.close();
    resetSession();
    localStorage.removeItem(tokenKey);
    connection = 'unpaired';
    token = '';
    issuedCode = undefined;
  }

  function setProfileBusy(id: string | undefined, busy: boolean) {
    if (!id) return;
    if (!busy) busyProfiles = busyProfiles.filter((profile) => profile !== id);
    else if (!busyProfiles.includes(id)) busyProfiles = [...busyProfiles, id];
  }

  function showConversation(id: string) {
    const entry = conversations.get(id);
    if (currentConversation !== id) handoffEvent = '';
    currentConversation = entry ? id : '';
    active = Boolean(entry);
    chosenSession = entry?.session.nativeSession;
    nativeSessionId = entry?.session.nativeSessionId;
    activeProvider = entry?.session.provider;
    activeProfile = entry ? profiles.find(({ id }) => id === entry.session.profileId)?.profile : undefined;
    lines = entry?.lines ?? [];
    partial = entry?.partial ?? '';
    conversationApprovals = entry?.approvals ?? [];
    processing = entry?.working ?? false;
  }

  function followConversation(id: string) {
    if (currentConversation === id) return;
    const entry = conversations.get(id);
    if (!entry) return;
    showConversation(id);
    if (entry.session.profileId) rememberProfile(entry.session.profileId);
  }

  function startQueuedConversation(event: Envelope<'session.started'>) {
    const id = event.conversationId;
    if (!id) return;
    const session = event.payload;
    const sameHistory = chosenSession && chosenSession.id === session.nativeSession?.id && chosenSession.instanceId === session.nativeSession.instanceId;
    if (!conversations.has(id)) conversations.set(id, { session, lines: sameHistory ? lines : [], partial: '', approvals: [], working: false });
    else conversations.get(id)!.session = session;
    if (session.profileId) {
      conversationProfiles = { ...conversationProfiles, [id]: session.profileId };
      rememberProfile(session.profileId);
    }
    queuedPlayback = true;
    voice = session.audio;
    showConversation(id);
    playback.focus(id);
    opening = false;
    clearTimeout(startTimeout);
    player?.inputRate(session.provider.inputRate);
    if ((session.handoff || (session.resumed && !sameHistory)) && session.nativeSession) {
      handoffEvent = event.id;
      void restoreHandoffHistory(session.nativeSession, event.id);
    }
    for (const text of pending.splice(0)) send({ type: 'input.text', text, conversationId: id });
  }

  function endQueuedConversation(id: string) {
    if (!conversations.delete(id)) return;
    const { [id]: removed, ...remaining } = conversationProfiles;
    conversationProfiles = remaining;
    playback.removeConversation(id);
    if (!conversations.size && !opening) { resetSession(); return; }
    if (currentConversation !== id) return;
    const next = conversations.entries().next().value;
    if (next) {
      showConversation(next[0]);
      if (next[1].session.profileId) rememberProfile(next[1].session.profileId);
      if (!replyTarget) playback.focus(next[0]);
    } else showConversation('');
  }

  function applyEvent(event: Envelope, replaying: boolean) {
    if (event.type.startsWith('task.')) {
      const payload = event.payload as Task;
      const previous = tasks.find((task) => task.id === payload.id);
      if (!previous || previous.updatedAt <= payload.updatedAt) {
        tasks = [payload, ...tasks.filter((task) => task.id !== payload.id)].sort((left, right) => right.updatedAt - left.updatedAt);
      }
      if (event.type === 'task.completed' && !replaying && !active && payload.result) {
        void platform?.notify({ title: 'Task completed', detail: payload.result.spoken, url: payload.result.links[0] }).catch(() => undefined);
      }
      return;
    }
    switch (event.type) {
      case 'hello.accepted':
      case 'replay.ready':
        busyProfiles = event.payload.busyProfiles ?? (event.payload.activeElsewhere ? [profileId] : []);
        break;
      case 'session.started':
        if (replaying) break;
        setProfileBusy(event.payload.profileId, event.payload.deviceId !== deviceId);
        if (event.payload.deviceId !== deviceId) break;
        if (event.payload.queuedPlayback) { startQueuedConversation(event); break; }
        if (currentConversation !== event.conversationId || event.payload.handoff) {
          const native = event.payload.nativeSession;
          if (event.payload.handoff || !native || native.id !== chosenSession?.id || native.instanceId !== chosenSession.instanceId) lines = [];
          chosenSession = native;
          partial = '';
          conversationApprovals = [];
          if (event.payload.profileId) rememberProfile(event.payload.profileId);
          activeProfile = selected;
        }
        currentConversation = event.conversationId ?? '';
        nativeSessionId = event.payload.nativeSessionId;
        opening = false;
        clearTimeout(startTimeout);
        active = true;
        voice = event.payload.audio;
        activeProvider = event.payload.provider;
        player?.inputRate(event.payload.provider.inputRate);
        if (event.payload.handoff && event.payload.nativeSession) {
          handoffEvent = event.id;
          void restoreHandoffHistory(event.payload.nativeSession, event.id);
        }
        for (const text of pending.splice(0)) send({ type: 'input.text', text });
        break;
      case 'session.ended':
        if (replaying) break;
        setProfileBusy(event.payload.profileId, false);
        if (event.payload.deviceId === deviceId) {
          if (queuedPlayback && event.conversationId) { endQueuedConversation(event.conversationId); break; }
          if (event.conversationId === endingConversation) {
            endingConversation = '';
            break;
          }
          if (currentConversation && event.conversationId !== currentConversation) break;
          resetSession();
        }
        break;
      case 'conversation.approvals':
        if (!replaying) {
          const entry = conversations.get(event.conversationId ?? '');
          if (entry) entry.approvals = event.payload.approvals;
          if (event.conversationId === currentConversation) conversationApprovals = event.payload.approvals;
        }
        break;
      case 'conversation.working':
        if (!replaying) {
          const entry = conversations.get(event.conversationId ?? '');
          if (entry) entry.working = event.payload.working;
          if (event.conversationId === currentConversation) processing = event.payload.working;
        }
        break;
      case 'speech.queued': if (!replaying && queuedPlayback && conversations.has(event.payload.conversationId)) playback.add(event.payload); break;
      case 'speech.removed': if (!replaying && queuedPlayback) playback.remove(event.payload.responseId); break;
      case 'speech.output.ended': if (!replaying && queuedPlayback) playback.ended(event.payload.playbackId); break;
      case 'speech.input.resolved':
        if (!replaying && queuedPlayback) {
          const { utteranceId, accepted, targetConversationId } = event.payload;
          const target = targetConversationId && conversations.has(targetConversationId) ? targetConversationId : undefined;
          if (target) followConversation(target);
          playback.inputResolved(utteranceId, accepted, target);
          listening = playback.listening;
        }
        break;
      case 'speech.started':
        if (!replaying) {
          listening = true;
          processing = false;
          if (queuedPlayback && event.conversationId && event.payload.utteranceId) playback.speechStarted(event.conversationId, event.payload.utteranceId);
          else player?.interrupt();
        }
        break;
      case 'speech.stopped':
        if (!replaying) {
          if (queuedPlayback && event.payload.utteranceId) {
            playback.speechStopped(event.payload.utteranceId);
            listening = playback.listening;
          } else { listening = false; processing = true; }
        }
        break;
      case 'assistant.speaking': if (!replaying) { speaking = event.payload.speaking; if (speaking && !nativeSessionId) processing = false; } break;
      case 'assistant.interrupted':
        if (!replaying && !queuedPlayback) {
          speaking = false;
          partial = '';
          discardingAudio = false;
          player?.interrupt();
        }
        break;
      case 'transcript.partial':
        if (!replaying) {
          const entry = conversations.get(event.conversationId ?? '');
          if (entry) entry.partial = event.payload.text;
          if (!queuedPlayback || event.conversationId === currentConversation) partial = event.payload.text;
        }
        break;
      case 'transcript.final':
        if (!replaying) {
          const line = { id: event.id, ...event.payload };
          const entry = conversations.get(event.conversationId ?? '');
          if (entry) { entry.lines = [...entry.lines.slice(-179), line]; entry.partial = ''; }
          if (currentConversation && event.conversationId === currentConversation) {
            lines = entry?.lines ?? [...lines.slice(-179), line];
            partial = '';
            if (event.payload.speaker === 'assistant' && !nativeSessionId) processing = false;
          }
        }
        break;
      case 'provider.status':
        if (event.payload.deviceId !== deviceId || replaying) break;
        if (activeProvider?.id === event.payload.provider) activeProvider = { ...activeProvider, available: event.payload.available };
        providers = providers.map((entry) => entry.id === event.payload.provider ? { ...entry, available: event.payload.available } : entry);
        if (!event.payload.available || event.payload.message) {
          processing = false;
          pageError = event.payload.message ?? 'Lab voice service unavailable';
        }
        break;
      case 'action.confirmation':
        if (!replaying && event.payload.deviceId === deviceId) issue = { url: event.payload.url, id: event.id, taskId: event.payload.taskId };
        break;
      case 'action.requested': {
        if (event.payload.deviceId !== deviceId || !httpsLink(event.payload.url) || replaying) break;
        if (platform?.capabilities().nativeLinks) void completeAction(event.payload.url, event.id);
        else issue = { url: event.payload.url, id: event.id, taskId: event.taskId };
        break;
      }
      case 'error':
        if (replaying) break;
        if (event.payload.code === 'session.busy') {
          setProfileBusy(event.payload.profileId ?? profileId, true);
          if (queuedPlayback && conversations.size) { opening = false; clearTimeout(startTimeout); }
          else resetSession();
        }
        if (event.payload.code === 'session.start_failed' && opening) {
          if (queuedPlayback && conversations.size) { opening = false; clearTimeout(startTimeout); }
          else resetSession();
        }
        pageError = event.payload.message;
        break;
    }
  }

  function resetSession() {
    playback.reset();
    conversations.clear();
    conversationProfiles = {};
    queuedPlayback = false;
    player?.close();
    player = undefined;
    clearTimeout(startTimeout);
    active = opening = voice = muted = listening = speaking = playing = processing = false;
    activeProvider = undefined;
    activeProfile = undefined;
    currentConversation = '';
    handoffEvent = '';
    nativeSessionId = undefined;
    conversationApprovals = [];
    pending = [];
    discardingAudio = false;
  }

  function send(command: CommandInput) {
    const ok = client?.send(command);
    if (!ok) pageError = 'Connect to your gateway first.';
    return ok;
  }

  async function openSession(withAudio: boolean, takeover = false, initialText?: string, preserve = false) {
    if (opening || !selected || !client || connection !== 'connected') return;
    if (!takeover && !active && needsSetup) { setupAssistant(); return; }
    if (provider?.location === 'cloud' && !window.confirm('Start a cloud voice session?')) return;
    pageError = '';
    const enablingMic = active && withAudio && !voice && Boolean(nativeSessionId);
    if (active && !enablingMic && !preserve) endConversation();
    opening = true;
    try {
      if (withAudio && !player) {
        player = new BrowserAudio((pcm) => {
          if (!voice) return;
          const target = queuedPlayback ? playback.inputFrame(pcm) : undefined;
          if (!queuedPlayback || target) client?.audio(pcm, target);
        }, (direction, pcm) => { audio = { ...audio, [direction]: pcm }; }, (value) => {
          playing = value;
          if (queuedPlayback) { if (!value) playback.drained(); }
          else if (voice) client?.send({ type: 'audio.playback', playing: value });
        });
        await player.start(inputDevice || undefined, outputDevice || undefined, isAndroid && !isWidget);
        if (player) void refreshAudioDevices();
      }
      if (!opening) return;
      if (initialText) pending.push(initialText);
      const resume = !takeover && chosenSession ? { instanceId: chosenSession.instanceId, id: chosenSession.id } : undefined;
      if (!send({ type: 'session.start', audio: withAudio, profileId, takeover, cloud: provider?.location === 'cloud', resume,
        ...(withAudio && provider?.defaults ? { queuedPlayback: true } : {}) })) {
        resetSession();
      } else {
        startTimeout = setTimeout(() => {
          if (!opening) return;
          if (preserve) opening = false;
          else { send({ type: 'session.end' }); resetSession(); }
          pageError = 'The gateway did not start the conversation.';
        }, 28_000);
      }
    } catch (error) {
      if (enablingMic) {
        player?.close();
        player = undefined;
        opening = false;
      } else resetSession();
      showError(error);
    }
  }

  function endConversation() {
    endingConversation = currentConversation;
    send({ type: 'session.end' });
    resetSession();
  }

  async function toggleVoice() {
    if (!token || connection !== 'connected') return;
    if (queuedPlayback && active && voice && currentConversation && !opening) {
      send({ type: 'session.end', conversationId: currentConversation });
    } else if (opening || (active && voice)) endConversation();
    else await openSession(true, busy, undefined, queuedPlayback);
  }
  function interruptPlayback() {
    if (!active) return;
    if (queuedPlayback) playback.interrupt();
    else {
      discardingAudio = Boolean(send({ type: 'input.interrupt' }));
      player?.interrupt();
    }
    speaking = false;
    processing = false;
    partial = '';
  }
  function toggleMute() {
    if (!voice) return;
    muted = !muted;
    player?.mute(muted);
    send({ type: 'input.mute', muted });
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();
    const value = input.trim();
    if (!value) return;
    pageError = '';
    if (active) {
      if (send({ type: 'input.text', text: value, conversationId: queuedPlayback ? currentConversation : undefined })) { input = ''; processing = true; }
    } else if (!opening && connection === 'connected') {
      if (needsSetup) { setupAssistant(); return; }
      input = '';
      void openSession(queuedPlayback, false, value, queuedPlayback);
    }
  }

  async function completeAction(url: string, id?: string, gesture = false) {
    if (!httpsLink(url)) return;
    const response = await platform?.openUrl(url, gesture);
    if (id) send({ type: 'action.result', actionId: id, outcome: response?.outcome ?? 'blocked' });
    if (response?.outcome === 'opened') issue = undefined;
    else issue = { url, id };
  }
  function openTaskLink(taskId: string, url: string) {
    if (!httpsLink(url)) return;
    if (platform?.capabilities().nativeLinks) send({ type: 'action.open', url, taskId });
    else void completeAction(url, undefined, true);
  }

  async function refreshAudioDevices() {
    audioDevices = await navigator.mediaDevices?.enumerateDevices().catch(() => []) ?? [];
  }
  function saveDeviceOptions() {
    localStorage.setItem('assistant.input-device', inputDevice);
    localStorage.setItem('assistant.output-device', outputDevice);
  }
  async function chooseAudioInput(value: string) {
    if (value === inputDevice || (isAndroid && (opening || switchingInput))) return;
    pendingAudioInput = value;
    pageError = '';
    const audioPlayer = player;
    try {
      if (isAndroid && voice) await audioPlayer?.switchInput(value || undefined);
      if (player && player !== audioPlayer && isAndroid) return;
      inputDevice = value;
      saveDeviceOptions();
    } catch (error) {
      pageError = error instanceof Error ? `Could not switch phone audio. ${error.message}` : 'Could not switch phone audio.';
    } finally {
      pendingAudioInput = undefined;
    }
  }
  function showError(error: unknown) { pageError = error instanceof Error ? error.message : 'The operation failed.'; }
  async function writeProfile(id: string | undefined, profile: Profile) {
    const response = await api<ProfileItem>(id ? `/profiles/${id}` : '/profiles', {
      method: id ? 'PUT' : 'POST', body: JSON.stringify(profile)
    });
    profiles = [...profiles.filter((entry) => entry.id !== response.id), response];
    selectProfile(response.id);
    return response;
  }

  function readPairingLink() {
    if (isDesktopCompanion && token && location.hash === '#devices') {
      history.replaceState(history.state, '', location.pathname + location.search);
      go('settings');
      showSettingsPage('devices');
      return;
    }
    const params = new URLSearchParams(location.hash.slice(1));
    const invite = params.get('pair');
    const path = location.pathname + location.search;
    if (invite === null) return;
    history.replaceState(history.state, '', path);
    if (token) return;
    const valid = pairingCodePattern.test(invite);
    pairCode = valid ? invite.toUpperCase() : '';
    pageError = valid ? '' : 'This pairing link is invalid. Enter a pairing code.';
  }

  async function saveProfile(asNew: boolean) {
    if (!edit) return;
    pageError = '';
    try {
      const response = await writeProfile(asNew ? undefined : editId, profileDraft(edit));
      prepareEdit(response.id);
      const changedRoute = activeProfile && (activeProfile.voice.provider !== response.profile.voice.provider ||
        JSON.stringify(activeProfile.delegation) !== JSON.stringify(response.profile.delegation));
      settingsNotice = active && changedRoute ? 'Saved. OpenCode and provider changes apply to the next conversation.' : 'Profile saved.';
    } catch (error) { showError(error); }
  }
  function selectProfile(id: string) {
    if (id === profileId || opening) return;
    const next = profiles.find((entry) => entry.id === id)?.profile;
    if (queuedPlayback && providers.some((entry) => entry.id === next?.voice.provider && entry.defaults)) {
      const found = [...conversations].find(([, entry]) => entry.session.profileId === id);
      showConversation(found?.[0] ?? '');
      rememberProfile(id);
      if (found) playback.focus(found[0]);
      else if (!busyProfiles.includes(id)) void openSession(true, false, undefined, true);
      return;
    }
    newConversation();
    rememberProfile(id);
  }
  function rememberProfile(id: string) {
    profileId = id;
    localStorage.setItem('assistant.profile', id);
  }
  function newConversation() {
    if (active || opening) endConversation();
    chosenSession = undefined;
    lines = [];
    partial = '';
  }
  function clearTranscript() {
    lines = [];
    partial = '';
    const entry = conversations.get(currentConversation);
    if (entry) { entry.lines = []; entry.partial = ''; }
  }
  function compatibleProfiles(instanceId: string) {
    return profiles.filter(({ profile }) => providers.find((item) => item.id === profile.voice.provider)?.defaults &&
      (profile.delegation.instanceId ?? projectInstances[profile.delegation.defaultProject]) === instanceId)
      .map(({ id, profile }) => ({ value: id, label: profile.name }));
  }
  function listSessions(instanceId: string, cursor?: string) {
    const query = cursor ? `?${new URLSearchParams({ cursor })}` : '';
    return api<OpenCodeSessionPage>(`/opencode-instances/${instanceId}/sessions${query}`);
  }
  function sessionHistory(session: OpenCodeSessionRef) {
    return api<OpenCodeSessionHistory>(`/opencode-instances/${session.instanceId}/sessions/${session.id}`);
  }
  async function restoreHandoffHistory(session: OpenCodeSessionRef, eventId: string) {
    const conversation = currentConversation;
    const entry = conversations.get(conversation);
    try {
      const { session: native, lines: history } = await sessionHistory(session);
      if (entry ? conversations.get(conversation) !== entry : handoffEvent !== eventId) return;
      // A live transcript can arrive while the same messages are being fetched.
      const live = entry?.lines ?? lines;
      let overlap = Math.min(history.length, live.length);
      while (overlap && !history.slice(-overlap).every((line, index) =>
        line.speaker === live[index].speaker && line.text === live[index].text)) overlap--;
      const merged = [...history, ...live.slice(overlap)].slice(-180);
      if (entry) entry.lines = merged;
      if (currentConversation === conversation) {
        chosenSession = native;
        lines = merged;
      }
    } catch { /* The live conversation can continue without the transcript fetch. */ }
  }
  function chooseSession({ session, lines: history }: OpenCodeSessionHistory, profile: string) {
    if (queuedPlayback) {
      const found = [...conversations].find(([, entry]) => entry.session.nativeSession?.id === session.id &&
        entry.session.nativeSession.instanceId === session.instanceId);
      showConversation(found?.[0] ?? '');
      chosenSession = session;
      rememberProfile(profile);
      if (found) playback.focus(found[0]);
      else {
        lines = history;
        if (!busyProfiles.includes(profile)) void openSession(true, false, undefined, true);
      }
      go('overview');
      return;
    }
    if (!active || session.instanceId !== chosenSession?.instanceId || session.id !== chosenSession.id) {
      if (active || opening) endConversation();
      lines = history;
      partial = '';
    }
    chosenSession = session;
    rememberProfile(profile);
    go('overview');
  }
  function exportProfile() {
    if (!edit) return;
    const parsed = profileSchema.safeParse(profileDraft(edit));
    if (!parsed.success) { pageError = 'Fix the invalid profile fields before exporting.'; return; }
    const url = URL.createObjectURL(new Blob([JSON.stringify(parsed.data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'assistant-profile.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function importProfile(event: Event) {
    const field = event.currentTarget as HTMLInputElement;
    const file = field.files?.[0];
    if (!file) return;
    pageError = '';
    try {
      if (file.size > 32_768) throw new Error('Profile file is too large.');
      const profile = profileSchema.parse(JSON.parse(await file.text()));
      const response = await api<ProfileItem>('/profiles', { method: 'POST', body: JSON.stringify(profile) });
      profiles = [...profiles, response];
      selectProfile(response.id);
      prepareEdit(response.id);
      settingsNotice = 'Profile imported.';
    } catch (error) { showError(error); }
    finally { field.value = ''; }
  }
  function issuePairingCode() {
    return api<PairingCode>('/devices/pairing', { method: 'POST' });
  }
  async function makeCode() {
    try { issuedCode = await issuePairingCode(); }
    catch (error) { showError(error); }
  }
  async function revoke(id: string) {
    try {
      await api(`/devices/${id}`, { method: 'DELETE' });
      if (id === deviceId) unpair();
      else devices = await api<Device[]>('/devices');
    } catch (error) { showError(error); }
  }
  const cancel = (id: string) => send({ type: 'task.cancel', taskId: id });
  const amend = (id: string, instruction: string) => send({ type: 'task.amend', taskId: id, instruction });
  const answer = (id: string, approvalId: string, reply: ApprovalReply) => send({ type: 'approval.answer', taskId: id, approvalId, reply });
</script>

{#snippet assistantPicker()}
  {#if profiles.length}
    <Picker class="assistant-picker" label="Assistant" value={profileId} options={profileOptions}
      disabled={opening} onChange={selectProfile} />
  {/if}
{/snippet}

{#snippet sessionPicker(inDeck: boolean)}
  {#if instances.length}
    <button class={inDeck ? 'deck-settings' : 'icon-button'} aria-label="Browse OpenCode sessions"
      title={chosenSession?.title ? `OpenCode sessions · ${chosenSession.title}` : 'OpenCode sessions'} disabled={opening}
      onclick={() => sessionBrowser?.show(routeInstanceId)}>
      <Icon name="clock" size={17} />
    </button>
  {/if}
{/snippet}

{#snippet voiceSettings()}
  <button class="deck-settings voice-settings" aria-label="Settings" title="Settings" onclick={() => go('settings')}>
    <Icon name="settings" size={17} />
  </button>
{/snippet}

{#snippet compactVoiceFooter()}
  <div class="deck-footer">
    {#if phoneInputs.speaker || voice || canEndTextSession || canInterrupt}
      <div class="deck-extra-actions">
        {#if phoneInputs.speaker}
          <div class="phone-output" role="group" aria-label="Phone audio">
            {#each phoneOutputOptions as option (option.value)}
              <button type="button" aria-label={option.label} title={option.label} aria-pressed={inputDevice === option.value}
                disabled={opening || switchingInput} onclick={() => chooseAudioInput(option.value)}><Icon name={option.icon} size={18} /></button>
            {/each}
          </div>
        {/if}
        <div class="deck-session-actions">
          {@render voiceSecondaryControls()}
          {@render voiceMuteControl()}
        </div>
      </div>
    {/if}
    <div class="deck-actions">
      {@render voiceSettings()}
      {@render voiceTranscriptControl()}
      <div class="deck-session-actions">
        {@render sessionPicker(true)}
        {@render assistantPicker()}
        {@render voicePrimaryControl(true)}
      </div>
    </div>
  </div>
{/snippet}

{#snippet voiceHeaderActions()}
  <div class="deck-actions">
    {@render assistantPicker()}
    {@render sessionPicker(true)}
    {@render voiceSettings()}
  </div>
{/snippet}

{#snippet voiceRoute()}
  <dl class="route-strip">
    <div><dt>Conversation</dt><dd title={routeInstance?.url ?? ''}>{routeInstance?.name ?? provider?.id ?? '—'}</dd></div>
    <div><dt>Agent</dt><dd title={routeModel ? `${routeModel.providerID}/${routeModel.id}` : ''}>{routeAgent ?? (routeInstance ? 'Instance default' : '—')}</dd></div>
  </dl>
{/snippet}

{#snippet voiceMuteControl()}
  {#if voice}
    <button class="deck-button" aria-label={muted ? 'Unmute microphone' : 'Mute microphone'} title={muted ? 'Unmute microphone' : 'Mute microphone'} aria-pressed={muted} onclick={toggleMute}>
      <Icon name={muted ? 'muted' : 'mic'} size={18}/>
    </button>
  {/if}
{/snippet}

{#snippet voicePrimaryControl(iconOnly: boolean)}
  <button class="talk-button" class:end-button={voiceAction.end} aria-label={voiceAction.label} title={voiceAction.label}
    disabled={voiceAction.disabled} onclick={voiceAction.run}>
    <Icon name={voiceAction.icon} size={voiceAction.icon === 'mic' ? 20 : 17} />
    {#if !iconOnly}<span>{voiceAction.text ?? voiceAction.label}</span>{/if}
  </button>
{/snippet}

{#snippet voiceSecondaryControls()}
  {#if canEndTextSession}
    <button class="deck-button" aria-label="End conversation" title="End conversation" onclick={endConversation}><Icon name="stop" size={17}/></button>
  {/if}
  {#if canInterrupt}
    <button class="deck-button stop-playback" aria-label="Interrupt playback" title="Interrupt OpenCode or playback" onclick={interruptPlayback}><Icon name="interrupt" size={18}/></button>
  {/if}
{/snippet}

{#snippet voiceTranscriptControl()}
  {#if view === 'overview' || conversationApprovals.length}
    <button class="deck-button" class:stop-playback={conversationApprovals.length > 0}
      aria-label={conversationApprovals.length ? 'Review OpenCode request' : 'Open transcript'}
      title={conversationApprovals.length ? 'Review OpenCode request' : 'Open transcript'} onclick={() => go('transcript')}>
      <Icon name={conversationApprovals.length ? 'alert' : 'chat'} size={18} />
    </button>
  {/if}
{/snippet}

{#if !token}
  <main class="pair-page">
    <section class="pair-card">
      <div class="brand-symbol"><Icon name="wave" size={25}/></div>
      <h1>Pair your device</h1>
      <p>Use a code from the gateway or a paired device.</p>
      <form onsubmit={pair}>
        <label class="field-label">Device name<input bind:value={deviceName} maxlength="80" required /></label>
        <label class="field-label">Pairing code<input class="pair-code" bind:value={pairCode} placeholder="10-character code" maxlength="10" spellcheck="false" autocomplete="one-time-code" required /></label>
        {#if pageError}<p class="error" role="alert">{pageError}</p>{/if}
        <button class="primary">Pair device <Icon name="chevron" size={16}/></button>
      </form>
    </section>
  </main>
{:else}
  <div class="shell" class:widget={isWidget} class:compact-voice={compactVoiceLayout} data-view={view}>
    <SessionBrowser bind:this={sessionBrowser} {instances} profiles={profileOptions} selected={chosenSession} compatible={compatibleProfiles}
      list={listSessions} history={sessionHistory} onChoose={chooseSession} onNew={newConversation} />

    {#if pageError}
      <div class="banner error" role="alert"><Icon name="alert" size={18}/><span>{pageError}</span>
        <button class="icon-button" aria-label="Dismiss error" onclick={() => pageError = ''}><Icon name="close" size={17}/></button>
      </div>
    {/if}
    {#if issue}
      <div class="banner action-banner"><Icon name="link" size={18}/><span>Task result</span>
        <button class="primary small" onclick={() => issue && completeAction(issue.url, issue.id, true)}>Open issue</button>
        <button class="icon-button" aria-label="Dismiss link" onclick={() => { if (issue?.id) send({ type: 'action.result', actionId: issue.id, outcome: 'dismissed' }); issue = undefined; }}><Icon name="close" size={17}/></button>
      </div>
    {/if}

    <main class="workspace">
      {#if view === 'overview' || view === 'transcript'}
        <div class="studio">
          <section id="voice-controls" class="voice-deck" aria-label="Voice controls" tabindex="-1"
            style:--input-wave={selected?.appearance.inputColor} style:--output-wave={selected?.appearance.outputColor}>
            <div class="deck-heading">
              <div class="deck-kicker"><span class="live-light" class:live={voice && !muted}></span>
                <span>{voice ? muted ? 'Mic muted' : 'Mic live' : 'Mic off'}</span>
                {#if replyName && voice && !muted}<span class="reply-target" title={`Replying to ${replyName}`}>Replying to {replyName}</span>{/if}
                {#if waitingReplies}<span class="reply-count" aria-label={`${waitingReplies} responses queued`}>{waitingReplies} queued</span>{/if}
              </div>
              {#if compactVoiceLayout}{@render voiceRoute()}{:else}{@render voiceHeaderActions()}{/if}
            </div>
            <span class="sr-only" role="status">{phaseText}</span>
            <div class="scope">
              <Waveform phase={visualState} mode={selected?.appearance.visualization ?? 'dual-waveform'} input={selected?.appearance.inputColor ?? '#43cbb4'} output={selected?.appearance.outputColor ?? '#ae9cf5'} {audio} />
              {#if compactVoiceLayout}
                {#if !voiceAction.end && !voiceAction.disabled}
                  <p class="scope-action">{voiceAction.text ?? voiceAction.label}</p>
                {/if}
              {:else}
                <div class="scope-labels"><span><i></i> You</span><span><i></i> Assistant</span></div>
              {/if}
            </div>
            {#if compactVoiceLayout}
              {@render compactVoiceFooter()}
            {:else}
              <div class="voice-transport">
                {@render voiceMuteControl()}
                {@render voicePrimaryControl(false)}
                {@render voiceSecondaryControls()}
                {@render voiceTranscriptControl()}
              </div>
              {@render voiceRoute()}
            {/if}
          </section>

          <section class="transcript-card" aria-label="Transcript">
            <div class="section-heading">
              <div class="heading-with-back">
                {#if view === 'transcript'}
                  <button class="icon-button back-button" aria-label="Back to voice" title="Back to voice" onclick={() => go('overview')}>
                    <Icon name="back" size={17} />
                  </button>
                {/if}
                <h2 id="transcript-title" tabindex="-1">Transcript</h2>
              </div>
              <div class="transcript-actions">
                <div class="transcript-picker">{@render assistantPicker()}</div>
                {@render sessionPicker(false)}
                {#if lines.length}
                  <button class="text-button small clear-transcript" aria-label="Clear view" title="Clear view"
                    onclick={clearTranscript}>
                    <span>Clear view</span><Icon name="close" size={15} />
                  </button>
                {/if}
              </div>
            </div>
            <div class="transcript" role="log" aria-relevant="additions" bind:this={scrollPanel}>
              {#each lines as line (line.id)}
                <div class="line" class:from-user={line.speaker === 'user'}>
                  <strong>{line.speaker === 'user' ? 'You' : 'Assistant'}</strong><p>{line.text}</p>
                </div>
              {/each}
              {#if partial}<div class="line partial" aria-hidden="true"><strong>Assistant</strong><p>{partial}</p></div>{/if}
              {#each conversationApprovals as approval (approval.id)}
                <ApprovalCard {approval} onAnswer={(approvalId, reply) => send({ type: 'conversation.approval.answer', approvalId, reply,
                  conversationId: queuedPlayback ? currentConversation : undefined })} />
              {/each}
              {#if !lines.length && !partial && !conversationApprovals.length}
                <div class="empty-transcript"><Icon name="chat" size={25}/><p>Your conversation appears here as you speak or type.</p></div>
              {/if}
            </div>
            <form class="composer" onsubmit={submit}>
              <button class="icon-button task-history-button" type="button" aria-label="Task history" title="Task history" onclick={() => go('tasks')}>
                <Icon name="tasks" size={17} />
                {#if activeCount}<span class="task-count" aria-hidden="true">{activeCount}</span>{/if}
              </button>
              <input aria-label="Message" bind:value={input} maxlength="12000" placeholder="Type a message…" />
              {#if connection === 'disconnected'}
                <button class="icon-button" type="button" aria-label="Reconnect to gateway" title="Reconnect to gateway" onclick={() => void connect()}><Icon name="reload" size={17}/></button>
              {:else if !active && needsSetup && connection === 'connected'}
                <button class="icon-button" type="button" aria-label="Set up assistant" title="Set up assistant" onclick={setupAssistant}><Icon name="settings" size={17}/></button>
              {:else}
                <button class="primary icon-button" type="submit" aria-label="Send message" disabled={!input.trim() || connection !== 'connected' || opening}><Icon name="send" size={18}/></button>
              {/if}
            </form>
          </section>
        </div>
      {:else if view === 'tasks'}
        <section class="work-page">
          <div class="page-heading">
            <div class="heading-with-back">
              <button class="icon-button back-button" aria-label="Back to transcript" title="Back to transcript" onclick={() => go('transcript')}>
                <Icon name="back" size={17} />
              </button>
              <h1 id="tasks-title" tabindex="-1">Task history</h1>
            </div>
            <div class="button-row">
              <Picker label="Filter tasks" value={taskFilter} onChange={(value) => taskFilter = value as typeof taskFilter}
                options={[{ value: 'all', label: 'All tasks' }, { value: 'active', label: 'Active' }, { value: 'completed', label: 'Finished' }]} />
            </div>
          </div>
          <div class="body-scroll task-list">
            {#each visibleTasks as task (task.id)}
              <TaskCard {task} onCancel={cancel} onAmend={amend} onAnswer={answer} onOpen={openTaskLink} />
            {:else}
              <div class="empty-tasks"><Icon name="tasks" size={24}/><h2>{taskFilter === 'all' ? 'No tasks yet' : 'No matching tasks'}</h2></div>
            {/each}
          </div>
        </section>
      {:else}
        <section class="work-page settings" aria-labelledby="settings-title">
          <div class="page-heading settings-heading">
            <div class="heading-with-back">
              <button class="icon-button back-button" aria-label="Back to voice" title="Back to voice" onclick={() => go('overview')}>
                <Icon name="back" size={17} />
              </button>
              <h1 id="settings-title" tabindex="-1">Settings</h1>
            </div>
          </div>

          <div class="settings-layout">
            <div class="settings-nav" role="tablist" aria-label="Settings sections"
              aria-orientation={verticalSettingsTabs ? 'vertical' : 'horizontal'}>
              {#each settingsPages as page, index (page.id)}
                <button type="button" role="tab" id={`settings-tab-${page.id}`} aria-controls={`settings-panel-${page.id}`}
                  aria-selected={settingsPage === page.id} tabindex={settingsPage === page.id ? 0 : -1}
                  onkeydown={(event) => navigateSettingsTabs(event, index)}
                  onclick={() => showSettingsPage(page.id)}>{page.label}</button>
              {/each}
            </div>

            <div class="settings-panels">
              {#each settingsPages as page (page.id)}
                <div class="settings-panel" id={`settings-panel-${page.id}`} role="tabpanel"
                  aria-labelledby={`settings-tab-${page.id}`} hidden={settingsPage !== page.id}>
                  {#if settingsPage === page.id}
                    {@render settingsContent()}
                  {/if}
                </div>
              {/each}
            </div>
          </div>
        </section>
      {/if}
    </main>
  </div>
{/if}

{#snippet settingsContent()}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users can focus and scroll the settings pane.) -->
  <div class="body-scroll settings-content" role="region" aria-label="Settings content" tabindex="0">
    {#if settingsPage === 'devices'}
      <section class="settings-section">
        <h2>Paired devices</h2>
        <div class="button-row"><button class="secondary small" onclick={makeCode}>Generate pairing code</button></div>
        {#if issuedCode}
          {#key issuedCode.code}<PairingInvite invite={issuedCode} />{/key}
        {/if}
        {#each devices.filter((entry) => !entry.revoked) as entry (entry.id)}
          <div class="device-row">
            <Icon name="device" size={18}/>
            <span>{entry.name}{#if entry.id === deviceId}<small>This device</small>{/if}</span>
            <button class="text-button small" aria-label={`Revoke ${entry.name}`} onclick={() => revoke(entry.id)}>Revoke</button>
          </div>
        {/each}
      </section>
      {#if isWidget || canRequestFullscreen || 'Notification' in window}
        <section class="settings-section">
          <h2>On this device</h2>
          <div class="button-row">
            {#if canRequestFullscreen && !isWidget}
              <button class="secondary small" onclick={toggleFullscreen}>{fullscreen ? 'Exit full screen' : 'Full screen'}</button>
            {/if}
            {#if isWidget}
              <button class="secondary small" onclick={() => platform?.reload()}><Icon name="reload" size={15} />Reload Assistant</button>
            {:else if 'Notification' in window}
              <button class="secondary small" onclick={() => Notification.requestPermission().then((permission) => settingsNotice = permission === 'granted' ? 'Notifications enabled.' : 'Notification permission was not granted.')}>Enable notifications</button>
            {/if}
          </div>
        </section>
      {/if}
    {:else if edit}
      <div class="settings-context">
        <label class="field-label">Active profile
          <Picker label="Active profile" value={editId} options={profileOptions}
            onChange={(value) => { selectProfile(value); prepareEdit(value); }} />
        </label>
      </div>
      <form id="profile-settings" onsubmit={(event) => { event.preventDefault(); void saveProfile(false); }}>
        {#if settingsPage === 'profile'}
          <section class="settings-section settings-identity">
            <h2>Assistant identity</h2>
            <div class="settings-fields profile-basics">
              <label class="field-label">Name<input bind:value={edit.name} maxlength="80" required /></label>
              <label class="field-label">Language<input bind:value={edit.persona.language} maxlength="40" placeholder="en-US" /></label>
            </div>
            <label class="field-label">Spoken names (optional)
              <input bind:value={edit.spokenName} maxlength="240" placeholder={edit.name} />
              <small>Separate alternate spellings with commas.</small>
            </label>
          </section>
          <section class="settings-section">
            <h2>Voice &amp; persona</h2>
            {#if editProvider?.defaults && !fixedVoices}
              <label class="field-label">Voice ID
                <Picker label="Voice ID" editable listId="voice-suggestions" value={voiceInput} placeholder="Model default"
                  options={voiceOptions.map((value) => ({ value }))}
                  onInput={changeVoice} onChange={changeVoice} />
              </label>
            {:else}
              <label class="field-label">Voice
                <Picker label="Voice" value={voiceOptions.includes(voiceInput) ? voiceInput : 'default'}
                  options={[{ value: 'default', label: 'Provider default' }, ...voiceOptions.filter((name) => name !== 'default')
                    .map((value) => ({ value, label: speechModels?.voiceLabels?.[value] }))]}
                  onChange={changeVoice} />
              </label>
            {/if}
            {#if fixedVoices && (editProvider?.builtIn || window.fhoneLocalVoice)}
              <div class="button-row">
                {#if !editProvider?.builtIn}<button class="secondary small" type="button" disabled={voiceSampleBusy} onclick={() => sampleProfileVoice(true)}>Import voice</button>{/if}
                <button class="secondary small" type="button" disabled={voiceSampleBusy || editProvider?.available === false} onclick={() => sampleProfileVoice(false)}>Play sample</button>
              </div>
              {#if voiceSampleBusy}<p class="field-help" role="status">Preparing your voice sample…</p>{/if}
              {#if voiceSampleUrl}<audio bind:this={voiceSamplePlayer} src={voiceSampleUrl} controls aria-label="Local voice sample"></audio>{/if}
            {/if}
            <label class="field-label">Persona prompt<textarea bind:value={edit.persona.style} maxlength="2000" rows="2"></textarea></label>
          </section>
          <section class="settings-section settings-disclosure">
            <details>
              <summary><h2>Appearance</h2></summary>
              <div>
                <label class="field-label">Visualization
                  <Picker label="Visualization" value={edit.appearance.visualization}
                    options={[{ value: 'dual-waveform', label: 'Dual waveform' }, { value: 'minimal', label: 'Minimal icon' }, { value: 'portrait', label: 'Portrait' }]}
                    onChange={(value) => { if (edit) edit.appearance.visualization = value as Profile['appearance']['visualization']; }} />
                </label>
                <div class="button-row colors"><label class="field-label">Input color<input type="color" bind:value={edit.appearance.inputColor}/></label><label class="field-label">Output color<input type="color" bind:value={edit.appearance.outputColor}/></label></div>
              </div>
            </details>
          </section>
          <section class="settings-section">
            <h2>Profile files</h2>
            <div class="button-row">
              <button class="secondary small" type="button" onclick={exportProfile}>Export JSON</button>
              <label class="secondary small import">Import JSON<input type="file" accept=".json,application/json" onchange={importProfile} /></label>
            </div>
          </section>
        {:else if settingsPage === 'audio'}
          <section class="settings-section">
            <h2>Speech models</h2>
            <label class="field-label">Voice provider
              <Picker label="Voice provider" value={editProvider?.id ?? ''}
                options={[...(!editProvider ? [{ value: '', label: 'Choose or add a speech connection' }] : []),
                  ...providers.map((entry) => ({ value: entry.id, label: entry.name ?? `${entry.id} · ${entry.location}` }))]}
                onChange={changeVoiceProvider} />
            </label>
            {#if addingSpeech}
              <SpeechProviderForm onAdd={registerSpeech} onCancel={() => addingSpeech = false} />
            {:else}
              <div class="button-row">
                {#if builtInSpeechSupported && builtInSpeech?.state !== 'ready'}
                  <button class="secondary small" type="button" disabled={enablingSpeech || builtInSpeech?.state === 'preparing'}
                    onclick={enableBuiltInSpeech}>{builtInSpeech?.state === 'failed' ? 'Retry built-in speech' : 'Enable built-in speech'}</button>
                {/if}
                <button class="secondary small" type="button" onclick={() => addingSpeech = true}>Add speech endpoints</button>
              </div>
              {#if builtInSpeechSupported && builtInSpeech?.state !== 'ready'}
                <p class="field-help" role="status">{builtInSpeech?.state === 'preparing'
                  ? builtInSpeech.message || 'Preparing the speech models on the gateway…'
                  : builtInSpeech?.message || 'Downloads English transcription and Pocket TTS to the gateway. No speech API key required.'}</p>
              {/if}
            {/if}
            {#if editProvider?.builtIn}
              <p class="field-help">Built-in speech uses Moonshine for English transcription and Pocket TTS for replies.</p>
              <div><button type="button" class="secondary small" onclick={() => showSettingsPage('profile')}>Choose a voice</button></div>
            {:else if editProvider?.defaults}
              <div class="settings-fields">
                {#each modelFields as field (field.key)}
                  <label class="field-label">{field.label}
                    <Picker label={field.label} editable listId={field.key} value={edit.voice.models?.[field.key] ?? ''}
                      placeholder={editProvider.defaults[field.key]}
                      options={(speechModels?.[field.kind] ?? [editProvider.defaults[field.key]]).flatMap((model) => model ? [{ value: model }] : [])}
                      onChange={(value) => changeModel(field.key, value.trim() || undefined)} />
                  </label>
                {/each}
              </div>
            {/if}
          </section>
          {#if editProvider?.defaults}
            <section class="settings-section">
              <h2>Turn detection</h2>
              <div class="settings-fields">
                <label class="field-label">End-of-turn pause (ms)
                  <input type="number" min="200" max="3000" step="1" value={edit.voice.models?.endSilenceMs ?? ''} placeholder={String(editProvider.defaults.endSilenceMs)}
                    onchange={(event) => changeModel('endSilenceMs', event.currentTarget.value === '' ? undefined : event.currentTarget.valueAsNumber)} />
                </label>
                <label class="field-label">Speech needed to interrupt (ms)
                  <input type="number" min="64" max="1000" step="1" value={edit.voice.models?.minSpeechMs ?? ''} placeholder={String(editProvider.defaults.minSpeechMs)}
                    onchange={(event) => changeModel('minSpeechMs', event.currentTarget.value === '' ? undefined : event.currentTarget.valueAsNumber)} />
                </label>
              </div>
            </section>
          {/if}
        {:else}
          <section class="settings-section">
            <h2>Connection</h2>
            <label class="field-label">OpenCode instance
              <Picker label="OpenCode instance" value={edit.delegation.instanceId ?? ''} onChange={changeInstance}
                options={[{ value: '', label: projectInstances[editedProject]
                  ? `${instances.find((item) => item.id === projectInstances[editedProject])?.name ?? 'Project'} (project default)` : 'Choose an OpenCode instance' },
                  ...instances.map(({ id, name }) => ({ value: id, label: name }))]} />
              {#if editInstance}<small class="instance-url">{editInstance.url}</small>{/if}
            </label>
            {#if addingInstance}
              <OpenCodeConnectionForm onAdd={registerInstance} onCancel={() => addingInstance = false} />
            {:else}
              <div><button class="secondary small" type="button" onclick={() => addingInstance = true}>Add OpenCode instance</button></div>
            {/if}
            <label class="field-label">Default project
              <Picker label="Default project" value={edit.delegation.defaultProject} options={projects.map((value) => ({ value }))}
                onChange={(value) => { if (edit) edit.delegation.defaultProject = value; }} />
            </label>
            {#if editInstance}
              <label class="field-label">Working directory
                <input value={edit.delegation.directory ?? ''} placeholder={agents?.directory ?? 'Instance default'} spellcheck="false" maxlength="500"
                  onchange={(event) => { if (edit) edit.delegation.directory = event.currentTarget.value.trim() || undefined; }} />
              </label>
            {/if}
          </section>
          <section class="settings-section">
            <h2>Agent defaults</h2>
            <label class="field-label">Agent ID
              <Picker label="Agent ID" editable listId="agent-suggestions" value={edit.delegation.agents?.[editedProject] ?? ''}
                placeholder={agents?.defaultAgent ?? (editInstance ? 'Instance default' : configuredAgents[editedProject] ?? 'Project default')}
                onChange={changeAgent} disabled={agents?.type === 'guardian'}
                options={(agents?.agents ?? []).map((entry) => ({ value: entry.id, label: entry.model ? `${entry.name} · ${entry.model}` : entry.name }))} />
            </label>
            {#if editInstance}
              {@const model = edit.delegation.models?.[editedProject]}
              {@const defaultModel = agents?.defaultModel}
              <label class="field-label">Agent model
                <Picker label="Agent model" editable listId="agent-models" describedBy="agent-model-help"
                  value={model ? model.providerID.trim() ? `${model.providerID}/${model.id}` : model.id : ''}
                  placeholder={defaultModel ? `${defaultModel.providerID}/${defaultModel.id}` : 'Agent default'}
                  options={(agents?.models ?? []).map((entry) => ({ value: `${entry.providerID}/${entry.id}`, label: entry.name }))}
                  onChange={changeAgentModel} />
                <small id="agent-model-help">OpenCode uses this model for new conversations and tasks.</small>
              </label>
            {/if}
            {#if agents?.type === 'guardian'}<p class="field-help">The Guardian credential selects the agent and its model.</p>{:else if agents && !agents.available}<p class="field-help">The project agent catalog is offline.</p>{/if}
            {#if !editProvider?.defaults}
              <label class="field-label">Task announcements
                <Picker label="Task announcements" value={edit.delegation.progressUpdates}
                  options={[{ value: 'meaningful', label: 'Progress and results' }, { value: 'results', label: 'Results' }]}
                  onChange={(value) => { if (edit) edit.delegation.progressUpdates = value as Profile['delegation']['progressUpdates']; }} />
              </label>
            {/if}
          </section>
        {/if}
      </form>
      {#if settingsPage === 'audio'}
        <section class="settings-section">
          <h2>Microphone &amp; speakers</h2>
          <p class="field-help">Changes here apply to this device immediately.</p>
          <label class="field-label">{audioInputLabel}
            <Picker label={audioInputLabel} value={displayedInput} disabled={isAndroid && (opening || switchingInput)}
              options={[{ value: '', label: 'System default' }, ...audioDevices.filter((item) => item.kind === 'audioinput' && item.deviceId && (!phoneInputs.speaker || item.deviceId !== 'default'))
                .map((item, index) => ({ value: item.deviceId, label: item.deviceId === phoneInputs.earpiece ? 'Phone earpiece' : item.label || `Microphone ${index + 1}` }))]}
              onChange={chooseAudioInput} />
          </label>
          {#if isAndroid && !phoneInputs.speaker}
            <small>{voice ? 'Android is managing the audio route.' : 'Start a voice conversation to load the phone’s audio routes.'}</small>
          {/if}
          {#if isAndroid && !isWidget}
            <div class="speaker-volume">
              <label class="field-label">
                <span class="speaker-volume-label">Speaker volume <span aria-hidden="true">{speakerVolume}%</span></span>
                <input type="range" min="0" max="100" step="1" value={speakerVolume}
                  aria-valuetext={`${speakerVolume}%`} aria-describedby="speaker-volume-hint"
                  oninput={(event) => {
                    speakerVolume = event.currentTarget.valueAsNumber;
                    localStorage.setItem(speakerVolumeKey, String(speakerVolume));
                  }} />
              </label>
              <small id="speaker-volume-hint">Applies in Speaker mode.</small>
            </div>
          {/if}
          <label class="field-label">Speakers
            <Picker label="Speakers" value={outputDevice}
              options={[{ value: '', label: 'System default' }, ...audioDevices.filter((item) => item.kind === 'audiooutput' && item.deviceId)
                .map((item, index) => ({ value: item.deviceId, label: item.label || `Speakers ${index + 1}` }))]}
              onChange={(value) => { outputDevice = value; saveDeviceOptions(); }} />
          </label>
        </section>
      {/if}
    {:else}
      <p class="settings-section field-help">{connection === 'connecting' ? 'Loading profiles…' : 'No assistant profile is available.'}</p>
    {/if}
  </div>
  <p role="status" class="settings-status">{settingsNotice}</p>
  {#if edit && settingsPage !== 'devices'}
    <footer class="settings-actions button-row">
      <button class="primary small" type="submit" form="profile-settings">Save profile</button>
      <button class="secondary small" type="button" onclick={() => saveProfile(true)}>Save as new</button>
    </footer>
  {/if}
{/snippet}
