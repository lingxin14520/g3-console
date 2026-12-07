// DUML adb-enable over WebUSB for the DJI Goggles 3.
// Protocol ported from toolya (https://toolya.dev) — core/src/lib.rs + cli/src/usb.rs.
// The goggles expose an 8-interface vendor layout in DUML mode; the data pipe is the
// alternate setting that carries bulk OUT 0x04 / bulk IN 0x85. The enable command is
// cmd_set 0x07 / cmd_id 0x64 with payload [0x01]; other firmware builds need the
// 0x60–0x6F scan below. After the command lands the goggles re-enumerate with the
// Android ADB interface — the disconnect itself is the success signal.
import { T8, T16 } from "./duml-tables";

const VENDOR_ID = 0x2ca3;
const PRODUCT_ID = 0x0020;

const HOST = 0x2a;
const WMS = 0x1b;
const CMDSET_WMS = 0x07;

export interface DumlPort {
  iface: number;
  out: number;
  in: number;
}

export interface EnablePlan {
  handshake: Uint8Array<ArrayBuffer>[];
  initCount: number;
  enable: Uint8Array<ArrayBuffer>;
  candidates: Uint8Array<ArrayBuffer>[];
  expect: Uint8Array<ArrayBuffer>;
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function crc8(data: Uint8Array): number {
  let c = 0x77;
  for (const b of data) c = T8[(c ^ b) & 0xff];
  return c;
}

function crc16(data: Uint8Array): number {
  let c = 0x3692;
  for (const b of data) c = (T16[(c ^ b) & 0xff] ^ (c >>> 8)) & 0xffff;
  return c;
}

function frame(body: readonly number[]): Uint8Array<ArrayBuffer> {
  const length = body.length + 6;
  const header = [0x55, length & 0xff, ((length >> 8) & 3) | 4];
  header.push(crc8(Uint8Array.from(header)));
  const packet = new Uint8Array(new ArrayBuffer(header.length + body.length + 2));
  packet.set(header, 0);
  packet.set(body, header.length);
  const crc = crc16(packet.subarray(0, header.length + body.length));
  packet[packet.length - 2] = crc & 0xff;
  packet[packet.length - 1] = (crc >> 8) & 0xff;
  return packet;
}

function makePacket(dst: number, cmdSet: number, cmdId: number, payload: readonly number[], ack: number, seq: number): Uint8Array<ArrayBuffer> {
  return frame([HOST, dst, seq & 0xff, (seq >> 8) & 0xff, ack, cmdSet, cmdId, ...payload]);
}

/** Build the adb-enable packet plan (handshake + primary command + fallback scan). */
export function buildEnablePlan(): EnablePlan {
  const init: number[][] = [
    [0x2a, 0x1f, 0x10, 0x27, 0x40, 0x00, 0x01],
    [0x2a, 0x5c, 0x11, 0x27, 0x40, 0x00, 0x51, 0x04],
    [0x2a, 0x9c, 0x12, 0x27, 0x42, 0x00, 0x32, 0x00],
    [0x2a, 0x9c, 0x13, 0x27, 0x42, 0x00, 0x32, 0x31, 0x31, 0x00, 0x00, 0x00],
  ];
  const handshake = init.map(frame);
  for (let i = 0; i < 24; i++) {
    handshake.push(frame([0x2a, 0xbc, 0x14 + i, 0x27, 0x40, 0x00, 0x4f, 0x01, 0x00, i, 0x00, 0x00, 0xe8, 0x03, 0x00, 0x00]));
  }
  const candidates = [0x64, 0x65, 0x66, 0x63, 0x67, 0x60, 0x61, 0x62, 0x68, 0x69, 0x6a, 0x6b, 0x6c, 0x6d, 0x6e, 0x6f]
    .map((cmdId, index) => makePacket(WMS, CMDSET_WMS, cmdId, [0x01], 0x40, 0x2711 + index));
  const enable = makePacket(WMS, CMDSET_WMS, 0x64, [0x01], 0x40, 0x2711);
  // Verified against toolya's test vector; a mismatch means the framing tables are wrong.
  const expected = "550e04662a1b112740076401349d";
  const actual = Array.from(enable, b => b.toString(16).padStart(2, "0")).join("");
  if (actual !== expected) throw new Error("DUML 帧自检失败，已中止。");
  const expect = new Uint8Array(new ArrayBuffer(6));
  expect.set([0x3c, 0x2f, 0x64, 0x6a, 0x69, 0x3e]); // "</dji>"
  return { handshake, initCount: 4, enable, candidates, expect };
}

function contains(haystack: Uint8Array, needle: Uint8Array): boolean {
  if (needle.length === 0 || haystack.length < needle.length) return false;
  const last = haystack.length - needle.length;
  for (let i = 0; i <= last; i++) {
    let hit = true;
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) { hit = false; break; }
    if (hit) return true;
  }
  return false;
}

/** The alternate setting that actually exposes the DUML bulk pair. */
export function findDumlPort(device: USBDevice): DumlPort | undefined {
  const configuration = device.configuration;
  if (!configuration) return undefined;
  for (const iface of configuration.interfaces) {
    for (const alternate of iface.alternates) {
      const out = alternate.endpoints.find(e => e.direction === "out" && e.endpointNumber === 0x04);
      const incoming = alternate.endpoints.find(e => e.direction === "in" && e.endpointNumber === 0x05);
      if (out && incoming) return { iface: iface.interfaceNumber, out: out.endpointNumber, in: incoming.endpointNumber };
    }
  }
  return undefined;
}

/** Continuous IN reader: WebUSB has no transfer timeout, so reads are queued and the
 *  buffer is polled instead. A rejected transfer means the device re-enumerated. */
class DumlReader {
  private buffer: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(0));
  gone = false;
  failure?: string;

  constructor(private readonly device: USBDevice, private readonly endpoint: number) {}

  start() {
    void this.loop();
  }

  private async loop() {
    while (!this.gone) {
      try {
        const result = await this.device.transferIn(this.endpoint, 65536);
        const data = result.data;
        if (result.status === "ok" && data && data.byteLength > 0) {
          const chunk = new Uint8Array(new ArrayBuffer(data.byteLength));
          for (let i = 0; i < data.byteLength; i++) chunk[i] = data.getUint8(i);
          const merged = new Uint8Array(new ArrayBuffer(this.buffer.length + chunk.length));
          merged.set(this.buffer, 0);
          merged.set(chunk, this.buffer.length);
          // Keep only the tail — the handshake reply is a few KB.
          this.buffer = merged.length > 262144 ? merged.slice(merged.length - 262144) : merged;
        }
      } catch (error) {
        this.gone = true;
        this.failure = error instanceof Error ? error.message : String(error);
      }
    }
  }

  has(needle: Uint8Array) {
    return contains(this.buffer, needle);
  }
}

async function pickGoggles(): Promise<USBDevice> {
  if (!navigator.usb) throw new Error("当前浏览器无法访问 USB，请用 Windows 的 Chrome 或 Edge 打开本页。");
  const granted = (await navigator.usb.getDevices()).find(d => d.vendorId === VENDOR_ID && d.productId === PRODUCT_ID);
  if (granted) return granted;
  return navigator.usb.requestDevice({ filters: [{ vendorId: VENDOR_ID, productId: PRODUCT_ID }] });
}

async function waitGone(reader: DumlReader, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (reader.gone) return true;
    await sleep(100);
  }
  return reader.gone;
}

/**
 * Send the DUML adb-enable command through WebUSB.
 * Resolves once the goggles drop off the bus (they re-enumerate with the ADB interface).
 */
export async function enableAdbOverDuml(log: (message: string) => void): Promise<void> {
  const device = await pickGoggles();
  await device.open();
  try {
    if (!device.configuration) await device.selectConfiguration(1);
    const port = findDumlPort(device);
    if (!port) throw new Error("没有找到 DUML 数据接口 —— 眼镜可能已经开着 ADB，直接点「连接设备」即可。");
    await device.claimInterface(port.iface);

    const reader = new DumlReader(device, port.in);
    reader.start();
    const plan = buildEnablePlan();

    log(`DUML 已连通（接口 ${port.iface}），正在握手…`);
    for (let i = 0; i < plan.handshake.length; i++) {
      await device.transferOut(port.out, plan.handshake[i]);
      await sleep(i < plan.initCount ? 50 : 60);
      if (reader.has(plan.expect)) break;
    }
    if (!reader.has(plan.expect)) {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && !reader.has(plan.expect) && !reader.gone) await sleep(100);
    }
    if (!reader.has(plan.expect)) {
      throw new Error("DUML 握手没有应答。请确认眼镜已开机、线插好，并且处于未开 ADB 的状态。");
    }

    log("握手成功，正在发送 ADB 开启指令…");
    await sleep(200);
    await device.transferOut(port.out, plan.enable);
    let switched = await waitGone(reader, 6000);

    if (!switched) {
      log("0x64 未触发，开始 0x60–0x6F 扫描…");
      for (const packet of plan.candidates) {
        if (reader.gone) { switched = true; break; }
        try { await device.transferOut(port.out, packet); }
        catch { switched = true; break; }
        if (await waitGone(reader, 1200)) { switched = true; break; }
      }
    }
    if (!switched) throw new Error("指令已发送，但眼镜没有重新枚举。请拔插 USB 后重试。");
    log("ADB 已开启，眼镜正在重新枚举…");
  } finally {
    try { await device.close(); } catch { /* device already re-enumerated */ }
  }
}
