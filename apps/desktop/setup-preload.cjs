const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gatewaySetup', {
  read: () => ipcRenderer.invoke('gateway:read'),
  save: (origin) => ipcRenderer.invoke('gateway:save', origin)
});
