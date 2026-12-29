const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("aiwmDesktop", {
  ...(process.argv.includes("--aiwm-installed-updates") && {
    update: (action, version) => ipcRenderer.invoke("aiwm-update", action, version),
  }),
  pickDirectory: () => ipcRenderer.invoke("aiwm-pick-directory"),
  loginItem: (enabled, silent) => ipcRenderer.invoke("aiwm-login-item", enabled, silent),
  preferences: (patch) => ipcRenderer.invoke("aiwm-app-preferences", patch),
  onPreferencesChange: (callback) => {
    const listener = (_event, prefs) => callback(prefs);
    ipcRenderer.on("aiwm-preferences-changed", listener);
    return () => ipcRenderer.removeListener("aiwm-preferences-changed", listener);
  },
  storage: (action) => ipcRenderer.invoke("aiwm-app-storage", action),
  onLoginItemChange: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("aiwm-login-item-changed", listener);
    return () => ipcRenderer.removeListener("aiwm-login-item-changed", listener);
  },
  widget: (action, value) => ipcRenderer.invoke("aiwm-widget", action, value),
  pet: (action, value) => ipcRenderer.invoke("aiwm-pet", action, value),
  onPetState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("aiwm-pet-state", listener);
    return () => ipcRenderer.removeListener("aiwm-pet-state", listener);
  },
  onPetTalk: (callback) => {
    const listener = (_event, place) => callback(place);
    ipcRenderer.on("aiwm-pet-talk", listener);
    return () => ipcRenderer.removeListener("aiwm-pet-talk", listener);
  },
  onPetMotion: (callback) => {
    const listener = (_event, motion) => callback(motion);
    ipcRenderer.on("aiwm-pet-motion", listener);
    return () => ipcRenderer.removeListener("aiwm-pet-motion", listener);
  },
  onPetGreet: (callback) => {
    const listener = (_event, meeting) => callback(meeting);
    ipcRenderer.on("aiwm-pet-greet", listener);
    return () => ipcRenderer.removeListener("aiwm-pet-greet", listener);
  },
  onWidgetError: (callback) => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on("aiwm-widget-error", listener);
    return () => ipcRenderer.removeListener("aiwm-widget-error", listener);
  },
});
