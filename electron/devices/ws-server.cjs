/**
 * Small WebSocket server (RFC 6455) on Node's http module.
 *
 * The project adds no npm libraries. This server handles the parts the
 * gateway needs: text messages, ping/pong, close and fragmented text frames.
 * Binary frames are ignored.
 */
const crypto = require("crypto");

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_MESSAGE = 1024 * 1024;

function encodeFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload || ""), "utf8");
  const len = data.length;
  let head;
  if (len < 126) {
    head = Buffer.alloc(2);
    head[0] = 0x80 | opcode;
    head[1] = len;
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, data]);
}

function attachWebSocketServer(server, { path = "/gateway", onConnection, log = () => {} }) {
  const clients = new Set();

  server.on("upgrade", (req, socket, head) => {
    let pathname = "";
    try {
      pathname = new URL(req.url || "/", "http://localhost").pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname !== path) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }
    const key = req.headers["sec-websocket-key"];
    if (!key || String(req.headers.upgrade || "").toLowerCase() !== "websocket") {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }
    const accept = crypto.createHash("sha1").update(String(key) + GUID).digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "\r\n",
      ].join("\r\n"),
    );

    const state = {
      buffer: Buffer.alloc(0),
      fragments: [],
      fragmentBytes: 0,
      closed: false,
      notified: false,
    };

    const notifyClose = () => {
      if (state.notified) return;
      state.notified = true;
      if (ws.onClose) ws.onClose();
    };

    const ws = {
      remoteAddress: socket.remoteAddress || "",
      closed: false,
      send(text) {
        if (ws.closed) return false;
        try {
          socket.write(encodeFrame(0x1, text));
          return true;
        } catch {
          return false;
        }
      },
      close(code = 1000, reason = "") {
        if (ws.closed) return;
        ws.closed = true;
        state.closed = true;
        try {
          const body = Buffer.alloc(2 + Buffer.byteLength(reason));
          body.writeUInt16BE(code, 0);
          body.write(reason, 2);
          socket.write(encodeFrame(0x8, body));
        } catch {
          /* socket already gone */
        }
        socket.end();
        clients.delete(ws);
      },
      onMessage: null,
      onClose: null,
    };

    function fail() {
      ws.close(1002, "protocol error");
    }

    function consume() {
      while (!state.closed && state.buffer.length >= 2) {
        const b0 = state.buffer[0];
        const b1 = state.buffer[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (state.buffer.length < 4) return;
          len = state.buffer.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (state.buffer.length < 10) return;
          const big = state.buffer.readBigUInt64BE(2);
          if (big > BigInt(MAX_MESSAGE)) return fail();
          len = Number(big);
          offset = 10;
        }
        if (len > MAX_MESSAGE) return fail();
        const maskOffset = offset;
        if (masked) offset += 4;
        if (state.buffer.length < offset + len) return;

        let payload = state.buffer.subarray(offset, offset + len);
        if (masked) {
          const mask = state.buffer.subarray(maskOffset, maskOffset + 4);
          payload = Buffer.from(payload);
          for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
        }
        state.buffer = state.buffer.subarray(offset + len);

        if (opcode === 0x8) {
          ws.close(1000, "");
          notifyClose();
          return;
        }
        if (opcode === 0x9) {
          try {
            socket.write(encodeFrame(0xa, payload));
          } catch {
            /* ignore */
          }
          continue;
        }
        if (opcode === 0xa) continue;
        if (opcode === 0x0) {
          state.fragments.push(payload);
          state.fragmentBytes += payload.length;
          if (state.fragmentBytes > MAX_MESSAGE) return fail();
          if (fin) {
            const full = Buffer.concat(state.fragments).toString("utf8");
            state.fragments = [];
            state.fragmentBytes = 0;
            if (ws.onMessage) ws.onMessage(full);
          }
          continue;
        }
        if (opcode === 0x1) {
          if (fin) {
            if (ws.onMessage) ws.onMessage(payload.toString("utf8"));
          } else {
            state.fragments = [payload];
            state.fragmentBytes = payload.length;
          }
          continue;
        }
        // Binary frames are not part of this protocol. Ignore them.
      }
    }

    const onData = (chunk) => {
      state.buffer = Buffer.concat([state.buffer, chunk]);
      try {
        consume();
      } catch (err) {
        log(`websocket frame error: ${err.message}`);
        fail();
      }
    };
    const onGone = () => {
      if (!ws.closed) {
        ws.closed = true;
        state.closed = true;
        clients.delete(ws);
      }
      notifyClose();
    };

    socket.on("data", onData);
    socket.on("error", onGone);
    socket.on("close", onGone);
    socket.on("end", onGone);
    try {
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 30000);
    } catch {
      /* ignore */
    }
    if (head && head.length) onData(head);
    clients.add(ws);
    if (onConnection) onConnection(ws, req);
  });

  return {
    close() {
      for (const ws of [...clients]) {
        try {
          ws.close(1001, "server closing");
        } catch {
          /* ignore */
        }
      }
      clients.clear();
    },
  };
}

module.exports = { attachWebSocketServer };
