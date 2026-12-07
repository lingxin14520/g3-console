const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("g3Telemetry", {
  startPose: port => ipcRenderer.invoke("pose:start", port),
  stopPose: () => ipcRenderer.invoke("pose:stop"),
  onPose: callback => ipcRenderer.on("pose:update", (_event, message) => callback(message)),
  setStickActive: active => ipcRenderer.send("stick:active", active),
});
