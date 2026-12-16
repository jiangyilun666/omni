/**
 * Preload bridge — the only surface the renderer may use to reach the OS.
 *
 * Everything is enumerated on purpose: no `require`, no raw IPC channel names, no
 * filesystem access. If a capability is missing here, the renderer must degrade
 * gracefully (which is exactly the §2.6 "unreachable entry" behaviour).
 */
const { contextBridge, ipcRenderer } = require('electron');

const listeners = new Map();

function on(channel, handler) {
  const wrapped = (_event, ...args) => handler(...args);
  ipcRenderer.on(channel, wrapped);
  listeners.set(handler, { channel, wrapped });
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
    listeners.delete(handler);
  };
}

contextBridge.exposeInMainWorld('omni', {
  isDesktop: true,
  platform: () => ipcRenderer.invoke('omni:platform'),
  registerHotkey: (accelerator) => ipcRenderer.invoke('omni:register-hotkey', accelerator),
  reportState: (state) => ipcRenderer.invoke('omni:state', state),
  trayAvailable: () => ipcRenderer.invoke('omni:tray-available'),
  window: (action) => ipcRenderer.invoke('omni:window', action),
  quit: () => ipcRenderer.invoke('omni:quit'),
  keychain: (operation, payload) => ipcRenderer.invoke('omni:keychain', operation, payload),
  openExternal: (url) => ipcRenderer.invoke('omni:open-external', url),
  setAutostart: (enabled) => ipcRenderer.invoke('omni:autostart', enabled),
  reportActivity: (count) => ipcRenderer.invoke('omni:activity', count),
  openInMain: (route) => ipcRenderer.invoke('omni:open-in-main', route),
  reportLocale: (locale) => ipcRenderer.invoke('omni:locale', locale),
  openApp: (app) => ipcRenderer.invoke('omni:open-app', app),
  writeClipboard: (text) => ipcRenderer.invoke('omni:clipboard-write', text),
  verifyModelFile: (input) => ipcRenderer.invoke('omni:model-verify', input ?? {}),
  downloadModel: (input) => ipcRenderer.invoke('omni:model-download', input ?? {}),
  saveTextFile: (input) => ipcRenderer.invoke('omni:save-text-file', input ?? {}),
  notify: (input) => ipcRenderer.invoke('omni:notify', input ?? {}),
  auditRead: () => ipcRenderer.invoke('omni:audit-read'),
  auditAppend: (event) => ipcRenderer.invoke('omni:audit-append', event ?? {}),

  onEstop: (handler) => on('omni:estop', handler),
  onQuitRequest: (handler) => on('omni:quit-request', handler),
  onNavigate: (handler) => on('omni:navigate', handler),
  onHideMini: (handler) => on('omni:hide-mini', handler),
  // The shell surfaced the main window (tray, mini expand): the renderer reconciles its
  // window state, otherwise a visible window can paint the backdrop.
  onShowMain: (handler) => on('omni:show-main', handler),
  onMiniBlur: (handler) => on('omni:mini-blur', handler),
  onEmergencyRecovered: (handler) => on('omni:emergency-recovered', handler),
});
