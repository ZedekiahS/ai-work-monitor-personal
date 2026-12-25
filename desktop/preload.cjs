const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("aiwmDesktop", {
  pickDirectory: () => ipcRenderer.invoke("aiwm-pick-directory"),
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
