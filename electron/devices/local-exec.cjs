/**
 * Local executor for tasks that the paired Android phone sends to this PC.
 *
 * Each handler is narrow. The phone cannot send a shell command or a free-form
 * path: it can only ask for a capability in shared/contracts/capabilities.json.
 */
function createLocalExecutor({ apps, brain, files, store, userId, version }) {
  function uid() {
    return typeof userId === "function" ? userId() : userId;
  }

  return async function executeLocal(task) {
    if (task.capability === "device.status") {
      return {
        ok: true,
        status: "done",
        detail: "Windows PC is online.",
        data: { platform: process.platform, appVersion: String(version || "") },
      };
    }
    if (task.capability === "app.open") {
      const wanted = String(task.parameters.app || "").trim();
      const found = await apps.resolve(wanted);
      if (!found.ok) {
        if (found.reason === "ambiguous" && found.options?.length) {
          return {
            ok: false,
            status: "failed",
            detail: `More than one app matches ${wanted}: ${found.options.join(", ")}.`,
          };
        }
        return { ok: false, status: "failed", detail: `I did not find ${wanted} on this PC.` };
      }
      const res = await apps.launch(found.app);
      return {
        ok: !!res.ok,
        status: res.ok ? "done" : "failed",
        detail: res.ok ? res.detail || `Opened ${found.app.title || wanted}` : res.error || "Windows could not start that app.",
        data: { app: found.app.title || found.app.name || wanted },
      };
    }
    if (task.capability === "file.search") {
      if (!files || typeof files.search !== "function") {
        return { ok: false, status: "failed", detail: "File search is not available on this PC." };
      }
      const user = uid();
      if (!user) return { ok: false, status: "failed", detail: "No user is signed in on this PC." };
      const query = String(task.parameters.query || "").trim();
      let res;
      try {
        res = await files.search(store, user, query, { limit: 10, content: false });
      } catch (err) {
        return { ok: false, status: "failed", detail: err instanceof Error ? err.message : "File search failed." };
      }
      if (!res || res.ok === false) {
        return { ok: false, status: "failed", detail: (res && res.error) || "File search failed." };
      }
      const hits = Array.isArray(res.files) ? res.files.slice(0, 8) : [];
      if (!hits.length) {
        return {
          ok: true,
          status: "done",
          detail: `No files match ${query} in the approved folders on this PC.`,
          data: { files: [] },
        };
      }
      return {
        ok: true,
        status: "done",
        detail: `${hits.length} files match ${query} on the PC: ${hits.map((h) => h.name).join(", ")}.`,
        data: { files: hits.map((h) => ({ name: h.name, dir: h.dir || "", ext: h.ext || "" })) },
      };
    }
    if (task.capability === "chat.ask") {
      const user = uid();
      if (!user) return { ok: false, status: "failed", detail: "No user is signed in on this PC." };
      const res = await brain.reply(store, user, String(task.parameters.text || ""));
      return { ok: true, status: "done", detail: String(res.reply || "").slice(0, 1200) };
    }
    return { ok: false, status: "failed", detail: "This PC does not support that capability." };
  };
}

module.exports = { createLocalExecutor };
