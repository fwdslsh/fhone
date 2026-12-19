const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gatewaySetup', {
  read: () => ipcRenderer.invoke('gateway:read'),
  detect: () => ipcRenderer.invoke('gateway:detect'),
  requirements: (mode) => ipcRenderer.invoke('gateway:requirements', mode),
  locate: (remote) => ipcRenderer.invoke('gateway:locate', remote),
  check: (choice) => ipcRenderer.invoke('gateway:check', choice),
  prepareLocalSpeech: (mode) => ipcRenderer.invoke('gateway:local-speech', mode),
  save: (choice) => ipcRenderer.invoke('gateway:save', choice),
  installWidget: () => ipcRenderer.invoke('gateway:widget'),
  installHelp: (tool) => ipcRenderer.invoke('gateway:help', tool),
  onProgress: (callback) => { ipcRenderer.on('gateway:progress', (_event, message) => callback(message)); }
});
