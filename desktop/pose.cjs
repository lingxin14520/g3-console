const { createSocket } = require("node:dgram");

function openPoseReceiver(port, onMessage) {
  const socket = createSocket("udp4");
  let bound = false;
  let latest;
  let lastSample = 0;
  let timer;

  function close() {
    clearInterval(timer);
    try { socket.close(); } catch { /* The socket is already closed. */ }
  }

  return new Promise((resolve, reject) => {
    socket.on("error", error => {
      close();
      if (!bound) {
        reject(error);
      } else {
        onMessage({ type: "error", message: "头追监听已中断，请重新启动监听。" });
      }
    });
    socket.on("message", packet => {
      if (packet.length !== 48) return;
      const pose = Array.from({ length: 6 }, (_, index) => packet.readDoubleLE(index * 8));
      if (!pose.every(Number.isFinite)) return;
      lastSample = Date.now();
      latest = { type: "sample", angles: pose.slice(3) };
    });
    socket.bind({ port, address: "127.0.0.1", exclusive: true }, () => {
      bound = true;
      timer = setInterval(() => {
        if (latest) {
          onMessage(latest);
          latest = undefined;
        } else if (lastSample && Date.now() - lastSample > 1500) {
          lastSample = 0;
          onMessage({ type: "idle" });
        }
      }, 50);
      resolve({ close, port: socket.address().port });
    });
  });
}

module.exports = { openPoseReceiver };
