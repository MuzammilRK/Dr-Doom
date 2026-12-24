"use strict";

/**
 * Narrow bridge for the hidden wake worker page. The page can only start
 * capture, send audio chunks and report ready or error.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("wakeWorkerBridge", {
  onStart: (cb) => {
    ipcRenderer.on("wake-worker:start", (_e, options) => {
      try {
        cb(options || {});
      } catch {
        /* ignore */
      }
    });
  },
  ready: () => ipcRenderer.send("wake-worker:ready"),
  chunk: (audio) => ipcRenderer.send("wake-worker:chunk", audio),
  failed: (message) => ipcRenderer.send("wake-worker:error", String(message || "")),
});
