"use strict";

/**
 * Hidden microphone worker window for the main-process wake service.
 *
 * The main process owns this window. It loads the small worker page from
 * app://radha/__wake-worker.html, which captures mono 16 kHz audio and sends
 * PCM chunks back. Stopping destroys the window, so the Windows microphone
 * is released at once.
 *
 * This file needs Electron. It is loaded only by electron/main.cjs.
 */
const path = require("path");
const { BrowserWindow, ipcMain } = require("electron");

const START_TIMEOUT_MS = 9000;

function createWorkerHost({ onChunk, onError } = {}) {
  let workerWin = null;
  let pending = null;

  function destroyWorker() {
    const win = workerWin;
    workerWin = null;
    if (win && !win.isDestroyed()) {
      try {
        win.destroy();
      } catch {
        /* already gone */
      }
    }
  }

  function finishPending(err) {
    const p = pending;
    pending = null;
    if (!p) return;
    clearTimeout(p.timer);
    if (err) p.reject(err);
    else p.resolve();
  }

  function senderIsWorker(event) {
    return !!(workerWin && !workerWin.isDestroyed() && event.sender === workerWin.webContents);
  }

  ipcMain.on("wake-worker:chunk", (event, audio) => {
    if (!senderIsWorker(event)) return;
    if (typeof audio !== "string" || !audio) return;
    try {
      onChunk?.(audio);
    } catch {
      /* one bad chunk must not stop the service */
    }
  });

  ipcMain.on("wake-worker:ready", (event) => {
    if (!senderIsWorker(event)) return;
    finishPending(null);
  });

  ipcMain.on("wake-worker:error", (event, message) => {
    if (!senderIsWorker(event)) return;
    const text = String(message || "The microphone could not start.");
    if (pending) {
      finishPending(new Error(text));
      destroyWorker();
      return;
    }
    destroyWorker();
    try {
      onError?.(text);
    } catch {
      /* ignore */
    }
  });

  /** Open the hidden worker and resolve when the microphone is capturing. */
  function start(options = {}) {
    return new Promise((resolve, reject) => {
      destroyWorker();
      finishPending(new Error("The microphone worker restarted."));
      let win;
      try {
        win = new BrowserWindow({
          show: false,
          width: 2,
          height: 2,
          skipTaskbar: true,
          focusable: false,
          backgroundColor: "#000000",
          webPreferences: {
            preload: path.join(__dirname, "wake-worker-preload.cjs"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
            backgroundThrottling: false,
          },
        });
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      workerWin = win;
      const timer = setTimeout(() => {
        if (pending && pending.win === win) {
          finishPending(new Error("The microphone worker did not start in time."));
          destroyWorker();
        }
      }, START_TIMEOUT_MS);
      pending = { resolve, reject, timer, win };

      win.on("closed", () => {
        if (workerWin === win) workerWin = null;
        if (pending && pending.win === win) {
          finishPending(new Error("The microphone worker closed before the microphone started."));
        }
      });
      win.webContents.once("did-fail-load", (_e, code, desc) => {
        if (pending && pending.win === win) {
          finishPending(new Error(`The microphone worker did not load: ${desc || code}.`));
          destroyWorker();
        }
      });
      win.webContents.once("did-finish-load", () => {
        if (win.isDestroyed()) return;
        try {
          win.webContents.send("wake-worker:start", {
            deviceId: String(options.deviceId || ""),
            noiseSuppression: options.noiseSuppression !== false,
          });
        } catch {
          /* window closed between load and start */
        }
      });
      win.loadURL("app://radha/__wake-worker.html").catch(() => undefined);
    });
  }

  function stop() {
    if (pending) finishPending(new Error("The microphone stopped."));
    destroyWorker();
    return Promise.resolve();
  }

  function info() {
    return { running: !!workerWin && !workerWin.isDestroyed() };
  }

  return { start, stop, info };
}

module.exports = { createWorkerHost, START_TIMEOUT_MS };
