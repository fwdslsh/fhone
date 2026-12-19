export type Theme = Record<string, string>;
export interface PlatformCapabilities { activation: boolean; nativeLinks: boolean; notifications: boolean }
export interface ActionResult { outcome: 'opened' | 'blocked' | 'dismissed' }
export interface AssistantNotification { title: string; detail: string; url?: string }
export interface PlatformAdapter {
  capabilities(): PlatformCapabilities;
  reload(): void;
  openUrl(url: string, userGesture?: boolean): Promise<ActionResult>;
  notify(notification: AssistantNotification): Promise<void>;
  getTheme(): Promise<Theme>;
  onActivate(handler: (startOnly: boolean) => void): () => void;
  onTheme(handler: (theme: Theme) => void): () => void;
}

interface Signal<T extends unknown[]> { connect(callback: (...args: T) => void): void; disconnect(callback: (...args: T) => void): void }
interface Bridge {
  reload?(): void;
  openUrl(url: string, callback: (opened: boolean) => void): void;
  notify(value: AssistantNotification): void;
  theme: Theme;
  themeChanged: Signal<[]>;
  activate: Signal<[boolean]>;
}
interface LocalVoiceResult { voice?: { id: string; label: string }; audio?: string; issue?: string }
declare global {
  interface Window {
    qt?: { webChannelTransport?: unknown };
    QWebChannel?: new (transport: unknown, ready: (channel: { objects: { assistant: Bridge } }) => void) => unknown;
    fhoneLocalVoice?: { choose(): Promise<LocalVoiceResult>; preview(id: string): Promise<LocalVoiceResult> };
  }
}

const browser: PlatformAdapter = {
  reload() { window.location.reload(); },
  capabilities: () => ({ activation: false, nativeLinks: false, notifications: 'Notification' in window }),
  async openUrl(url, gesture) {
    if (!gesture) return { outcome: 'blocked' };
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.click();
    return { outcome: 'opened' };
  },
  async notify({ title, detail }) {
    if ('Notification' in window && Notification.permission === 'granted') {
      const worker = await navigator.serviceWorker?.getRegistration();
      if (worker) await worker.showNotification(title, { body: detail, icon: '/icon-192.png' });
      else new Notification(title, { body: detail });
    }
  },
  async getTheme() { return {}; },
  onActivate: () => () => {},
  onTheme: () => () => {}
};

export async function createPlatform(): Promise<PlatformAdapter> {
  if (!window.qt?.webChannelTransport) return browser;
  const bridge = await new Promise<Bridge | undefined>((resolve) => {
    const deadline = setTimeout(() => resolve(undefined), 2500);
    const connect = () => {
      if (!window.QWebChannel) { clearTimeout(deadline); resolve(undefined); return; }
      new window.QWebChannel(window.qt!.webChannelTransport, (channel) => {
        clearTimeout(deadline);
        resolve(channel.objects.assistant);
      });
    };
    if (window.QWebChannel) connect();
    else {
      const script = document.createElement('script');
      script.src = 'qrc:///qtwebchannel/qwebchannel.js';
      script.onload = connect;
      script.onerror = () => { clearTimeout(deadline); resolve(undefined); };
      document.head.append(script);
    }
  });
  if (!bridge) return browser;
  document.documentElement.dataset.host = 'widget';
  return {
    capabilities: () => ({ activation: true, nativeLinks: true, notifications: true }),
    reload() { if (bridge.reload) bridge.reload(); else browser.reload(); },
    openUrl: (url) => new Promise((resolve) => bridge.openUrl(url, (opened) => resolve({ outcome: opened ? 'opened' : 'blocked' }))),
    notify: async (value) => { bridge.notify(value); },
    getTheme: async () => bridge.theme,
    onActivate(handler) { bridge.activate.connect(handler); return () => bridge.activate.disconnect(handler); },
    onTheme(handler) {
      const update = () => handler(bridge.theme);
      bridge.themeChanged.connect(update);
      return () => bridge.themeChanged.disconnect(update);
    }
  };
}
