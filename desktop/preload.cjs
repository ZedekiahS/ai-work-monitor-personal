const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("aiwmDesktop", {
  pickDirectory: () => ipcRenderer.invoke("aiwm-pick-directory"),
  claudeHandoffPrepare: preview => ipcRenderer.invoke("aiwm-claude-handoff-prepare", preview),
  claudeHandoffOpen: id => ipcRenderer.invoke("aiwm-claude-handoff-open", id),
  claudeHandoffResult: id => ipcRenderer.invoke("aiwm-claude-handoff-result", id),
  claudeHandoffLatest: () => ipcRenderer.invoke("aiwm-claude-handoff-latest"),
  runtimeList: () => ipcRenderer.invoke("aiwm-runtime-list"),
  runtimeStart: () => ipcRenderer.invoke("aiwm-runtime-start"),
  runtimeOpen: id => ipcRenderer.invoke("aiwm-runtime-open", id),
  runtimeRestart: id => ipcRenderer.invoke("aiwm-runtime-restart", id),
  runtimeStop: id => ipcRenderer.invoke("aiwm-runtime-stop", id),
  widget: (action, value) => ipcRenderer.invoke("aiwm-widget", action, value),
  onWidgetError: (callback) => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on("aiwm-widget-error", listener);
    return () => ipcRenderer.removeListener("aiwm-widget-error", listener);
  },
});
