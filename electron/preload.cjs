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
});
