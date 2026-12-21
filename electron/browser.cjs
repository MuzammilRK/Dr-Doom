const { BrowserWindow, shell } = require("electron");

/**
 * Victor's own browser window.
 *
 * It uses a separate profile, so the user signs in there once and Victor never
 * touches the cookies of the everyday browser. Page scripts cannot call these
 * functions; only the skill layer can.
 */

let win = null;

function ensure() {
  if (win && !win.isDestroyed()) return win;
  win = new BrowserWindow({
    width: 1180,
    height: 820,
    show: true,
    title: "Victor browser",
    backgroundColor: "#12100e",
    autoHideMenuBar: true,
    webPreferences: {
      partition: "persist:radha-browser",
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.on("closed", () => {
    win = null;
  });
  return win;
}

function attach() {
  const window = ensure();
  const dbg = window.webContents.debugger;
  if (!dbg.isAttached()) dbg.attach("1.3");
  return dbg;
}

async function open(url) {
  try {
    const window = ensure();
    await window.loadURL(url);
    window.focus();
    return { ok: true, detail: `Opened ${url} in the Victor browser.` };
  } catch (err) {
    return { ok: false, error: `The page did not open: ${err.message}` };
  }
}

async function evaluate(expression) {
  const dbg = attach();
  const res = await dbg.sendCommand("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.text || "Page script failed.");
  return res.result?.value;
}

async function click(text) {
  const safe = JSON.stringify(String(text || ""));
  const found = await evaluate(`(() => {
    const wanted = ${safe}.trim().toLowerCase();
    const nodes = [...document.querySelectorAll('a,button,[role="button"],input[type="submit"],label,summary')];
    const hit = nodes.find((n) => ((n.innerText || n.value || n.getAttribute('aria-label') || '') + '').trim().toLowerCase().includes(wanted) && n.offsetParent !== null);
    if (!hit) return null;
    hit.scrollIntoView({ block: 'center' });
    hit.click();
    return (hit.innerText || hit.getAttribute('aria-label') || 'element').trim().slice(0, 60);
  })()`);
  return found
    ? { ok: true, detail: `Clicked “${found}”.` }
    : { ok: false, error: `I could not find a button or link with “${text}”.` };
}

async function typeText(text) {
  const safe = JSON.stringify(String(text || ""));
  const done = await evaluate(`(() => {
    const el = document.activeElement;
    if (!el || !('value' in el)) return false;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${safe});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  return done
    ? { ok: true, detail: "Typed into the page." }
    : { ok: false, error: "No text field is selected in the Victor browser. Click the field first." };
}

async function uploadFile(filePath) {
  try {
    const dbg = attach();
    const { root } = await dbg.sendCommand("DOM.getDocument", { depth: -1 });
    const { nodeId } = await dbg.sendCommand("DOM.querySelector", {
      nodeId: root.nodeId,
      selector: 'input[type="file"]',
    });
    if (!nodeId) return { ok: false, error: "This page has no file field that Victor can see." };
    await dbg.sendCommand("DOM.setFileInputFiles", { nodeId, files: [filePath] });
    return { ok: true, detail: "File added to the page. Check the page, then press its send button." };
  } catch (err) {
    return { ok: false, error: `Upload failed: ${err.message}` };
  }
}

function status() {
  const open = !!(win && !win.isDestroyed());
  return { open, url: open ? win.webContents.getURL() : "" };
}

function close() {
  if (win && !win.isDestroyed()) win.close();
}

module.exports = { open, click, typeText, uploadFile, status, close, evaluate };
