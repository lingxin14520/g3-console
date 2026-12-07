#!/usr/bin/env node
// pose-ws-relay — OpenTrack UDP → WebSocket bridge for the G3 控制台 web build.
//
// 浏览器不能绑定 UDP 端口，所以网页版的「头追姿态」需要一个本机中继：
//
//   1. 运行：  node tools/pose-ws-relay.mjs            （默认 UDP 4242 / WS 4242）
//              node tools/pose-ws-relay.mjs 4242 http://127.0.0.1:8771
//   2. OpenTrack 的输出指到 127.0.0.1:4242（协议：UDP，6 × float64 LE，
//      后三个是 yaw / pitch / roll）
//   3. 网页里点「监听头追」，端口填 4242
//
// 只要 UDP 与 WS 用同一个数字端口即可（一个 UDP、一个 TCP，不冲突）。
import { createSocket } from "node:dgram";
import { createServer } from "node:http";
import { createHash } from "node:crypto";

const [portArgument = "4242", website = "http://127.0.0.1:8771"] = process.argv.slice(2);
const port = Number(portArgument);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  console.error("端口需在 1024–65535 之间。");
  process.exit(1);
}
const origin = new URL(website);
if (website !== origin.origin || (origin.protocol !== "https:" &&
    (origin.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(origin.hostname)))) {
  console.error("网页来源需使用 HTTPS 或本机 HTTP，请传入不带路径的完整地址。");
  process.exit(1);
}

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const clients = new Set();

function encode(text) {
  const payload = Buffer.from(text, "utf8");
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.from([0x81, length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

function broadcast(payload) {
  const data = encode(JSON.stringify(payload));
  for (const socket of clients) {
    if (socket.writableNeedDrain) continue;
    try {
      socket.write(data);
    } catch {
      clients.delete(socket);
    }
  }
}

const server = createServer((request, response) => {
  response.writeHead(426, { "content-type": "text/plain; charset=utf-8" });
  response.end("头追中继：请用 WebSocket 连接 ws://127.0.0.1:" + port + "/\n");
});

server.on("upgrade", (request, socket) => {
  if (request.url !== "/" || request.headers.host !== `127.0.0.1:${port}` || request.headers.origin !== origin.origin) {
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    return;
  }
  const key = request.headers["sec-websocket-key"];
  if (typeof key !== "string" || !key) {
    socket.destroy();
    return;
  }
  const accept = createHash("sha1").update(key + GUID).digest("base64");
  socket.write([
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
    "",
    "",
  ].join("\r\n"));
  socket.setNoDelay(true);
  clients.add(socket);
  const drop = () => { clients.delete(socket); };
  socket.on("close", drop);
  socket.on("error", () => { drop(); socket.destroy(); });
  socket.on("data", () => { /* 客户端发来的帧忽略（只用于 close/ping） */ });
  console.log(`[relay] 浏览器已连接（当前 ${clients.size} 个）`);
});

let lastSample = 0;
const udp = createSocket("udp4");
udp.on("message", packet => {
  if (packet.length !== 48) return;
  const values = Array.from({ length: 6 }, (_, index) => packet.readDoubleLE(index * 8));
  if (!values.every(Number.isFinite)) return;
  lastSample = Date.now();
  broadcast({ yaw: values[3], pitch: values[4], roll: values[5] });
});
udp.on("error", error => {
  console.error(`[relay] UDP ${port} 监听失败：${error.code ?? error.message}`);
  process.exit(1);
});

setInterval(() => {
  if (lastSample && Date.now() - lastSample > 1500) {
    lastSample = 0;
    broadcast({ idle: true });
  }
}, 500).unref();

udp.bind(port, "127.0.0.1", () => {
  server.listen(port, "127.0.0.1", () => {
    console.log(`[relay] UDP ${port} ← OpenTrack　→　WS ws://127.0.0.1:${port}/`);
    console.log(`[relay] 只接受页面来源 ${origin.origin}；Ctrl+C 结束。`);
  });
});

server.on("error", error => {
  console.error(`[relay] WS ${port} 监听失败：${error.code ?? error.message}`);
  process.exit(1);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const socket of clients) socket.destroy();
    udp.close();
    server.close(() => process.exit(0));
  });
}
