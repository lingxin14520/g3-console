const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld("g3Telemetry", {
  startPose: port => ipcRenderer.invoke("pose:start", port),
  stopPose: () => ipcRenderer.invoke("pose:stop"),
  onPose: callback => subscribe("pose:update", callback),
  setStickActive: active => ipcRenderer.send("stick:active", active),
  // Remote PC / Phone / Via control from Goggles 3 joystick, headtrack & RC Motion 3
  sendStickEvent: text => ipcRenderer.send("control:stick", text),
  sendPoseSample: angles => ipcRenderer.send("control:pose", angles),
  sendMotion3Pointer: (nx, ny) => ipcRenderer.send("control:motion3-ptr", { nx, ny }),
  sendMotion3Action: action => ipcRenderer.send("control:motion3-act", action),
  startPcControl: opts => ipcRenderer.invoke("control:start", opts),
  updatePcControl: opts => ipcRenderer.invoke("control:config", opts),
  stopPcControl: () => ipcRenderer.invoke("control:stop"),
  // Phone-to-Goggles bridge (LAN + Android USB ADB)
  startPhoneLan: port => ipcRenderer.invoke("phone:lan-start", port),
  stopPhoneLan: () => ipcRenderer.invoke("phone:lan-stop"),
  listAndroidPhones: () => ipcRenderer.invoke("phone:usb-list"),
  startPhoneUsb: serial => ipcRenderer.invoke("phone:usb-start", serial),
  stopPhoneUsb: () => ipcRenderer.invoke("phone:usb-stop"),
  onPhoneFrame: callback => subscribe("phone:frame", callback),
  onPhoneStatus: callback => subscribe("phone:status", callback),
  // Via-style minimalist browser
  openVia: url => ipcRenderer.invoke("via:open", url),
  navigateVia: url => ipcRenderer.invoke("via:navigate", url),
  actionVia: name => ipcRenderer.invoke("via:action", name),
  startViaStream: (fps, quality) => ipcRenderer.invoke("via:stream-start", fps, quality),
  stopViaStream: () => ipcRenderer.invoke("via:stream-stop"),
  onViaFrame: callback => subscribe("via:frame", callback),
  onViaState: callback => subscribe("via:state", callback),
});
