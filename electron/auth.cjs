const crypto = require("crypto");

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return { salt, hash };
}

function verifyPassword(password, salt, hash) {
  try {
    const check = crypto.scryptSync(password, salt, 64).toString("hex");
    return crypto.timingSafeEqual(Buffer.from(check, "hex"), Buffer.from(hash, "hex"));
  } catch {
    return false;
  }
}

function register(store, { name, email, password }) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (!name || !cleanEmail || !password) return { ok: false, error: "Name, email and password are required." };
  if (String(password).length < 4) return { ok: false, error: "Use a password of at least 4 characters." };
  if (store.data.users.some((u) => u.email === cleanEmail)) {
    return { ok: false, error: "An account with this email already exists." };
  }
  const { salt, hash } = hashPassword(String(password));
  const user = {
    id: `u-${Date.now()}`,
    name: String(name).trim(),
    email: cleanEmail,
    salt,
    hash,
    createdAt: new Date().toISOString(),
  };
  store.data.users.push(user);
  store.data.sessionUserId = user.id;
  store.profile(user.id);
  store.addAudit({ userId: user.id, action: "account.created", status: "ok" });
  store.save();
  return { ok: true, user: safeUser(user) };
}

function login(store, { email, password }) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const user = store.data.users.find((u) => u.email === cleanEmail);
  if (!user || !verifyPassword(String(password || ""), user.salt, user.hash)) {
    return { ok: false, error: "Email or password is not correct." };
  }
  store.data.sessionUserId = user.id;
  store.addAudit({ userId: user.id, action: "account.login", status: "ok" });
  store.save();
  return { ok: true, user: safeUser(user) };
}

function guest(store) {
  const user = {
    id: `guest-${Date.now()}`,
    name: "Guest",
    email: "guest@local",
    salt: "",
    hash: "",
    guest: true,
    createdAt: new Date().toISOString(),
  };
  store.data.users.push(user);
  store.data.sessionUserId = user.id;
  store.profile(user.id);
  store.save();
  return { ok: true, user: safeUser(user) };
}

function logout(store) {
  store.data.sessionUserId = null;
  store.save();
  return { ok: true };
}

function safeUser(user) {
  if (!user) return null;
  return { id: user.id, name: user.name, email: user.email, guest: !!user.guest };
}

module.exports = { register, login, guest, logout, safeUser, hashPassword, verifyPassword };
