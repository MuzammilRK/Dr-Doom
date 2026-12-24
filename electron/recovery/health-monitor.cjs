"use strict";

/**
 * Health monitor for the Victor services.
 *
 * Every component has a probe that returns { ok, detail }. A probe that throws
 * or returns ok:false makes the component "degraded". A probe that is not
 * registered is "not-registered", never "ok".
 *
 * Results are cached for a short time, so the dashboard can ask often.
 */

const DEFAULT_TTL_MS = 5000;

function createHealthMonitor({ now = () => Date.now(), ttlMs = DEFAULT_TTL_MS } = {}) {
  /** id -> { title, critical, probe } */
  const components = new Map();
  const cache = new Map();

  function register(id, { title = id, critical = false, probe } = {}) {
    if (typeof probe !== "function") throw new Error(`Health probe for ${id} must be a function.`);
    components.set(id, { title, critical, probe });
    cache.delete(id);
  }

  async function check(id) {
    const comp = components.get(id);
    if (!comp) return { id, title: id, state: "not-registered", ok: false, detail: "This service is not installed." };
    const cached = cache.get(id);
    if (cached && now() - cached.at < ttlMs) return cached.row;
    let row;
    try {
      const res = await comp.probe();
      const ok = res === undefined ? true : res.ok !== false;
      row = {
        id,
        title: comp.title,
        critical: comp.critical,
        ok,
        state: ok ? "ok" : "degraded",
        detail: res && res.detail ? String(res.detail).slice(0, 200) : "",
        checkedAt: new Date(now()).toISOString(),
      };
    } catch (err) {
      row = {
        id,
        title: comp.title,
        critical: comp.critical,
        ok: false,
        state: "degraded",
        detail: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
        checkedAt: new Date(now()).toISOString(),
      };
    }
    cache.set(id, { at: now(), row });
    return row;
  }

  async function snapshot() {
    const rows = [];
    for (const id of components.keys()) rows.push(await check(id));
    const degraded = rows.filter((r) => !r.ok);
    const criticalDown = degraded.filter((r) => r.critical);
    return {
      ok: criticalDown.length === 0,
      state: criticalDown.length ? "reduced" : degraded.length ? "reduced-minor" : "ok",
      total: rows.length,
      healthy: rows.length - degraded.length,
      degraded: degraded.map((r) => ({ id: r.id, title: r.title, detail: r.detail })),
      components: rows,
      checkedAt: new Date(now()).toISOString(),
    };
  }

  return { register, check, snapshot, ids: () => [...components.keys()] };
}

module.exports = { createHealthMonitor, DEFAULT_TTL_MS };
