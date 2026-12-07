import { Adb, AdbDaemonTransport } from "@yume-chan/adb";
import { AdbDaemonWebUsbDeviceManager } from "@yume-chan/adb-daemon-webusb";
import AdbWebCredentialStore from "@yume-chan/adb-credential-web";

export async function connectAdb(): Promise<Adb> {
  const manager = AdbDaemonWebUsbDeviceManager.BROWSER;
  if (!manager) throw new Error("当前浏览器无法访问 USB。请在 Windows 的 Chrome 或 Edge 中打开此页面。");

  const filters = [{ vendorId: 0x2ca3, productId: 0x0020 }];
  const granted = await manager.getDevices({ filters });
  const device = granted.length === 1 ? granted[0] : await manager.requestDevice({ filters });
  if (!device) throw new Error("未选择 G3。请确认眼镜已通过 USB 提供可用的 ADB 接口。");

  const connection = await device.connect();
  try {
    const transport = await AdbDaemonTransport.authenticate({
      serial: device.serial,
      connection,
      credentialStore: new AdbWebCredentialStore("toolya"),
    });
    return new Adb(transport);
  } catch (error) {
    await connection.readable.cancel().catch(() => device.raw.close().catch(() => {}));
    throw error;
  }
}
