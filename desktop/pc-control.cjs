// Windows native input controller for operating PC from DJI Goggles 3
// (5-way joystick + BACK button + optional head-tracking air mouse).
// Uses a persistent PowerShell child process with inline user32.dll P/Invoke — zero native npm deps.

const { spawn } = require("node:child_process");

const PS_SCRIPT = `
Add-Type @"
using System;
using System.Runtime.InteropServices;

public static class G3WinInput {
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }

  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT pt);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

  public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  public const uint MOUSEEVENTF_LEFTUP = 0x0004;
  public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
  public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
  public const uint MOUSEEVENTF_WHEEL = 0x0800;
  public const uint KEYEVENTF_KEYUP = 0x0002;

  public static void MoveBy(int dx, int dy) {
    POINT pt;
    if (GetCursorPos(out pt)) SetCursorPos(pt.X + dx, pt.Y + dy);
  }
  public static void MoveAbsNorm(double nx, double ny) {
    int w = GetSystemMetrics(0);
    int h = GetSystemMetrics(1);
    int x = (int)Math.Max(0, Math.Min(w - 1, Math.Round(nx * (w - 1))));
    int y = (int)Math.Max(0, Math.Min(h - 1, Math.Round(ny * (h - 1))));
    SetCursorPos(x, y);
  }
  public static void LeftDown() { mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero); }
  public static void LeftUp() { mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero); }
  public static void LeftClick() {
    mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
    mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
  }
  public static void RightClick() {
    mouse_event(MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, UIntPtr.Zero);
    mouse_event(MOUSEEVENTF_RIGHTUP, 0, 0, 0, UIntPtr.Zero);
  }
  public static void Wheel(int delta) {
    mouse_event(MOUSEEVENTF_WHEEL, 0, 0, delta, UIntPtr.Zero);
  }
  public static void TapKey(byte vk) {
    keybd_event(vk, 0, 0, UIntPtr.Zero);
    keybd_event(vk, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
  }
  public static void AltKey(byte vk) {
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    keybd_event(vk, 0, 0, UIntPtr.Zero);
    keybd_event(vk, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    keybd_event(0x12, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
  }
}
"@
[Console]::Out.WriteLine("READY")
[Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $parts = $line.Split(" ")
  switch ($parts[0]) {
    "MOVE"   { [G3WinInput]::MoveBy([int]$parts[1], [int]$parts[2]) }
    "ABS"    { [G3WinInput]::MoveAbsNorm([double]$parts[1], [double]$parts[2]) }
    "LDOWN"  { [G3WinInput]::LeftDown() }
    "LUP"    { [G3WinInput]::LeftUp() }
    "CLICK"  { [G3WinInput]::LeftClick() }
    "RCLICK" { [G3WinInput]::RightClick() }
    "WHEEL"  { [G3WinInput]::Wheel([int]$parts[1]) }
    "KEY"    { [G3WinInput]::TapKey([byte][int]$parts[1]) }
    "ALTKEY" { [G3WinInput]::AltKey([byte][int]$parts[1]) }
    "QUIT"   { break }
  }
}
`;

class PcInputController {
  constructor() {
    this.proc = null;
    this.ready = false;
    this.enabled = false;
    this.mode = "mouse"; // "mouse" | "scroll"
    this.headMouse = false;
    this.lastPose = null;
    this.moveTimer = null;
    this.holdDir = { dx: 0, dy: 0 };
  }

  start(opts = {}) {
    if (process.platform !== "win32") {
      return { error: "当前电脑端远程操控仅支持 Windows 系统。" };
    }
    this.mode = opts.mode === "scroll" ? "scroll" : "mouse";
    this.headMouse = Boolean(opts.headMouse);
    this.enabled = true;
    this.lastPose = null;
    this.ensureWorker();
    return { ok: true };
  }

  updateConfig(opts = {}) {
    if (opts.mode === "mouse" || opts.mode === "scroll") this.mode = opts.mode;
    if (typeof opts.headMouse === "boolean") {
      this.headMouse = opts.headMouse;
      this.lastPose = null;
    }
    return { ok: true, enabled: this.enabled, mode: this.mode, headMouse: this.headMouse };
  }

  stop() {
    this.enabled = false;
    this.stopHoldLoop();
    this.lastPose = null;
    return { ok: true };
  }

  dispose() {
    this.stop();
    if (this.proc) {
      try { this.proc.stdin.write("QUIT\n"); } catch { /* ignore */ }
      try { this.proc.kill(); } catch { /* ignore */ }
      this.proc = null;
      this.ready = false;
    }
  }

  ensureWorker() {
    if (this.proc && !this.proc.killed) return;
    this.ready = false;
    const encoded = Buffer.from(PS_SCRIPT, "utf16le").toString("base64");
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    this.proc = child;
    child.stdout.on("data", chunk => {
      if (chunk.toString("utf8").includes("READY")) this.ready = true;
    });
    child.on("exit", () => {
      if (this.proc === child) {
        this.proc = null;
        this.ready = false;
      }
    });
  }

  send(cmd) {
    if (!this.enabled || !this.proc || !this.ready) return;
    try { this.proc.stdin.write(`${cmd}\n`); } catch { /* ignore */ }
  }

  startHoldLoop(dx, dy) {
    this.holdDir = { dx, dy };
    if (this.moveTimer) return;
    this.moveTimer = setInterval(() => {
      if (!this.enabled || (this.holdDir.dx === 0 && this.holdDir.dy === 0)) {
        this.stopHoldLoop();
        return;
      }
      if (this.mode === "mouse") {
        this.send(`MOVE ${this.holdDir.dx * 16} ${this.holdDir.dy * 16}`);
      } else if (this.holdDir.dy !== 0) {
        this.send(`WHEEL ${-this.holdDir.dy * 120}`);
      }
    }, 30);
  }

  stopHoldLoop() {
    this.holdDir = { dx: 0, dy: 0 };
    if (this.moveTimer) {
      clearInterval(this.moveTimer);
      this.moveTimer = null;
    }
  }

  /** Handle a decoded Goggles 3 joystick event string (e.g. "上 · 按下", "确认 · 长按", "摇杆回中"). */
  handleStickEvent(eventText) {
    if (!this.enabled || typeof eventText !== "string") return;
    if (eventText === "摇杆回中" || eventText.endsWith("· 松开")) {
      this.stopHoldLoop();
      return;
    }

    const isPress = eventText.endsWith("· 按下") || eventText.endsWith("· 拨动");
    const isHold = eventText.endsWith("· 长按");

    if (eventText.startsWith("上")) {
      if (this.mode === "mouse") { this.send("MOVE 0 -22"); this.startHoldLoop(0, -1); }
      else { this.send("WHEEL 240"); this.startHoldLoop(0, -1); }
    } else if (eventText.startsWith("下")) {
      if (this.mode === "mouse") { this.send("MOVE 0 22"); this.startHoldLoop(0, 1); }
      else { this.send("WHEEL -240"); this.startHoldLoop(0, 1); }
    } else if (eventText.startsWith("左")) {
      if (this.mode === "mouse") { this.send("MOVE -22 0"); this.startHoldLoop(-1, 0); }
      else if (isPress) { this.send("ALTKEY 37"); } // Alt+Left (Browser Back)
    } else if (eventText.startsWith("右")) {
      if (this.mode === "mouse") { this.send("MOVE 22 0"); this.startHoldLoop(1, 0); }
      else if (isPress) { this.send("ALTKEY 39"); } // Alt+Right (Browser Forward)
    } else if (eventText.startsWith("确认")) {
      if (isPress) this.send("CLICK");
      else if (isHold) this.send("RCLICK");
    } else if (eventText.startsWith("返回")) {
      if (isPress) this.send("ALTKEY 37"); // Browser Back
      else if (isHold) this.send("KEY 27"); // Esc
    }
  }

  /** Optional head-tracking air-mouse: relative yaw/pitch deltas move PC cursor. */
  handlePoseSample(angles) {
    if (!this.enabled || !this.headMouse || !Array.isArray(angles) || angles.length < 2) return;
    const [yaw, pitch] = angles;
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
    if (!this.lastPose) {
      this.lastPose = [yaw, pitch];
      return;
    }
    let dYaw = yaw - this.lastPose[0];
    if (dYaw > 180) dYaw -= 360;
    if (dYaw < -180) dYaw += 360;
    const dPitch = pitch - this.lastPose[1];
    this.lastPose = [yaw, pitch];

    const dx = Math.round(dYaw * 24);
    const dy = Math.round(-dPitch * 24);
    if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
      this.send(`MOVE ${Math.max(-120, Math.min(120, dx))} ${Math.max(-120, Math.min(120, dy))}`);
    }
  }

  /** DJI RC Motion 3 absolute AR cursor (normalized 0..1 on 1920x1080 screen). */
  handleMotion3Pointer(nx, ny) {
    if (!this.enabled || !Number.isFinite(nx) || !Number.isFinite(ny)) return;
    const cx = Math.max(0, Math.min(1, nx));
    const cy = Math.max(0, Math.min(1, ny));
    this.send(`ABS ${cx.toFixed(4)} ${cy.toFixed(4)}`);
  }

  /** DJI RC Motion 3 trigger / wheel / key actions. */
  handleMotion3Action(action) {
    if (!this.enabled) return;
    if (action === "ldown") this.send("LDOWN");
    else if (action === "lup") this.send("LUP");
    else if (action === "click") this.send("CLICK");
    else if (action === "rclick") this.send("RCLICK");
    else if (action === "wheel_up") this.send("WHEEL 240");
    else if (action === "wheel_down") this.send("WHEEL -240");
    else if (action === "back") this.send("ALTKEY 37");
    else if (action === "esc") this.send("KEY 27");
  }
}

module.exports = { PcInputController };
