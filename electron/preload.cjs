'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronApp', {
  isDesktop: true,
  platform: process.platform,
  onSavingBeforeQuit: (callback) => {
    if (typeof callback !== 'function') {
      return () => {};
    }
    const listener = () => callback();
    ipcRenderer.on('app:saving-before-quit', listener);
    return () => ipcRenderer.removeListener('app:saving-before-quit', listener);
  },
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  /** Ouvre une nouvelle fenêtre indépendante partageant le backend et `data/inventory.db`. */
  openNewWindow: () => ipcRenderer.invoke('app:new-window'),
});
