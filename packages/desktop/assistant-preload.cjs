const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fhoneLocalVoice', {
  choose: () => ipcRenderer.invoke('local-voice:choose'),
  preview: (id) => ipcRenderer.invoke('local-voice:preview', id)
});
