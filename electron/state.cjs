/**
 * Small per-user working memory for follow-up commands inside one Victor
 * conversation: the last file search results and the last document Victor
 * wrote or read. Only paths and ids are kept.
 */
const sessions = new Map();

function get(userId) {
  const key = userId || "local";
  if (!sessions.has(key)) {
    sessions.set(key, { files: [], lastDoc: null, lastMessage: null, lastQuery: "", history: [] });
  }
  return sessions.get(key);
}

function setFiles(userId, files, query) {
  const s = get(userId);
  s.files = Array.isArray(files) ? files.slice(0, 20) : [];
  if (query !== undefined) s.lastQuery = String(query || "");
  return s;
}

function setDoc(userId, doc) {
  const s = get(userId);
  s.lastDoc = doc && doc.path ? { path: doc.path, name: doc.name || "", kind: doc.kind || "", text: String(doc.text || "") } : null;
  return s;
}

function setMessage(userId, message) {
  const s = get(userId);
  s.lastMessage = message || null;
  return s;
}

function remember(userId, entry) {
  const s = get(userId);
  s.history.unshift({ ts: Date.now(), ...entry });
  s.history = s.history.slice(0, 20);
}

function clear(userId) {
  sessions.delete(userId || "local");
}

module.exports = { get, setFiles, setDoc, setMessage, remember, clear };
