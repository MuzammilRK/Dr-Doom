/**
 * Small local calculator and unit converter.
 *
 * It reads plain spoken sums ("12 times 8", "12% of 500", "10 km to miles")
 * without eval. No network, no model and no credits are used.
 */

const LENGTH = {
  mm: 0.001, millimetre: 0.001, millimeter: 0.001, cm: 0.01, m: 1, meter: 1, meters: 1, metre: 1, metres: 1,
  km: 1000, kilometer: 1000, kilometers: 1000, kilometre: 1000, kilometres: 1000,
  inch: 0.0254, inches: 0.0254, in: 0.0254, foot: 0.3048, feet: 0.3048, ft: 0.3048,
  yard: 0.9144, yards: 0.9144, yd: 0.9144, mile: 1609.344, miles: 1609.344, mi: 1609.344,
};
const MASS = {
  mg: 0.000001, g: 0.001, gram: 0.001, grams: 0.001, kg: 1, kilogram: 1, kilograms: 1, kilo: 1, kilos: 1,
  oz: 0.0283495, ounce: 0.0283495, ounces: 0.0283495, lb: 0.453592, lbs: 0.453592, pound: 0.453592, pounds: 0.453592,
  tonne: 1000, tonnes: 1000, ton: 907.185,
};
const VOLUME = {
  ml: 0.001, millilitre: 0.001, milliliter: 0.001, l: 1, litre: 1, liter: 1, litres: 1, liters: 1,
  gallon: 3.78541, gallons: 3.78541, cup: 0.236588, cups: 0.236588,
};
const TIME = {
  ms: 0.001, millisecond: 0.001, s: 1, sec: 1, second: 1, seconds: 1, min: 60, minute: 60, minutes: 60,
  hour: 3600, hours: 3600, hr: 3600, hrs: 3600, day: 86400, days: 86400, week: 604800, weeks: 604800,
};
const DATA = { b: 1, byte: 1, bytes: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 };
const TEMP = { c: "c", celsius: "c", "°c": "c", centigrade: "c", f: "f", fahrenheit: "f", "°f": "f", k: "k", kelvin: "k" };

const FAMILIES = { length: LENGTH, mass: MASS, volume: VOLUME, time: TIME, data: DATA };

function format(value) {
  if (!Number.isFinite(value)) return "";
  const abs = Math.abs(value);
  if (abs !== 0 && (abs >= 1e12 || abs < 1e-6)) return value.toExponential(3);
  return String(Number(value.toFixed(6)));
}

function findUnit(unit) {
  const key = String(unit || "").toLowerCase().replace(/[^a-z0-9°]/g, "");
  if (TEMP[key]) return { family: "temp", key: TEMP[key] };
  for (const [family, table] of Object.entries(FAMILIES)) {
    if (table[key] !== undefined) return { family, key, factor: table[key] };
  }
  return null;
}

function convert(amount, from, to) {
  const a = findUnit(from);
  const b = findUnit(to);
  if (!a || !b || a.family !== b.family) return null;
  if (a.family === "temp") {
    const c = a.key === "c" ? amount : a.key === "f" ? ((amount - 32) * 5) / 9 : amount - 273.15;
    const out = b.key === "c" ? c : b.key === "f" ? (c * 9) / 5 + 32 : c + 273.15;
    return out;
  }
  return (amount * a.factor) / b.factor;
}

function normalize(text) {
  let t = String(text || "")
    .toLowerCase()
    .replace(/,/g, "")
    .replace(/^\s*(?:please\s+)?(?:can you\s+)?(?:calculate|compute|solve|convert|change|work out)\s+/i, "")
    .replace(/^\s*(?:what\s+is|what's|whats|how much is|how many is|how much are)\s+/i, "")
    .replace(/\s*=+\s*$/i, "")
    .replace(/\b(?:please|for me)\b/g, "")
    .trim();
  t = t
    .replace(/\bplus\b/g, "+")
    .replace(/\bminus\b/g, "-")
    .replace(/\b(?:times|multiplied by|multiply by|multiplied with)\b/g, "*")
    .replace(/\b(?:divided by|divide by|over)\b/g, "/")
    .replace(/\bto the power of\b|\bpower of\b|\braised to\b/g, "^")
    .replace(/\bsquared\b/g, "^2")
    .replace(/\bcubed\b/g, "^3")
    .replace(/\bmod(?:ulo)?\b/g, "%")
    .replace(/(\d)\s*[x*]\s*(\d)/g, "$1*$2")
    .replace(/\s+/g, " ")
    .trim();
  return t;
}

function tryConvert(phrase) {
  const m = phrase.match(/^(-?\d+(?:\.\d+)?)\s*([a-z°]+)\s+(?:to|in|into|as)\s+([a-z°]+)$/i);
  if (!m) return null;
  const out = convert(Number(m[1]), m[2], m[3]);
  if (out === null) return null;
  const text = `${format(out)} ${m[3].toLowerCase()}`;
  return { ok: true, value: out, text, expression: phrase };
}

function tryPercent(phrase) {
  const m = phrase.match(/^(-?\d+(?:\.\d+)?)\s*(?:%|percent)\s+of\s+(-?\d+(?:\.\d+)?)$/i);
  if (!m) return null;
  const value = (Number(m[1]) / 100) * Number(m[2]);
  return { ok: true, value, text: format(value), expression: phrase };
}

/* Tiny recursive-descent parser for + - * / % ^ and parentheses. */
function evaluateTokens(tokens) {
  let i = 0;
  const peek = () => tokens[i];
  const take = () => tokens[i++];

  function primary() {
    const tok = peek();
    if (tok === undefined) throw new Error("empty");
    if (tok === "(") {
      take();
      const value = expr();
      if (take() !== ")") throw new Error("paren");
      return value;
    }
    if (tok === "-") {
      take();
      return -primary();
    }
    if (tok === "+") {
      take();
      return primary();
    }
    if (/^[a-z]+$/i.test(tok)) {
      take();
      const name = tok.toLowerCase();
      if (name === "pi") return Math.PI;
      if (name === "sqrt" || name === "square") {
        if (peek() === "(") {
          take();
          const value = expr();
          if (take() !== ")") throw new Error("paren");
          return name === "sqrt" ? Math.sqrt(value) : value * value;
        }
        return Math.sqrt(primary());
      }
      throw new Error("name");
    }
    take();
    const num = Number(tok);
    if (!Number.isFinite(num)) throw new Error("number");
    return num;
  }

  function power() {
    const base = primary();
    if (peek() === "^") {
      take();
      return base ** power();
    }
    return base;
  }

  function term() {
    let value = power();
    while (peek() === "*" || peek() === "/" || peek() === "%") {
      const op = take();
      const right = power();
      if (op === "*") value *= right;
      else if (op === "/") value /= right;
      else value %= right;
    }
    return value;
  }

  function expr() {
    let value = term();
    while (peek() === "+" || peek() === "-") {
      const op = take();
      const right = term();
      value = op === "+" ? value + right : value - right;
    }
    return value;
  }

  const result = expr();
  if (i !== tokens.length) throw new Error("trailing");
  return result;
}

function solveExpression(phrase) {
  const cleaned = phrase
    .replace(/\bsquare root of\b/g, "sqrt")
    .replace(/\bsqrt of\b/g, "sqrt")
    .replace(/\bper ?cent\b/g, "%")
    .replace(/\s+/g, "");
  if (!/^[0-9+\-*/^%().a-z]+$/i.test(cleaned)) return null;
  if (!/\d/.test(cleaned)) return null;
  if (/[a-z]/i.test(cleaned) && !/(?:sqrt|square|pi)/i.test(cleaned)) return null;
  const tokens = cleaned.match(/\d+(?:\.\d+)?|sqrt|square|pi|[+\-*/^%()]/gi);
  if (!tokens || tokens.join("") !== cleaned) return null;
  try {
    const value = evaluateTokens(tokens);
    if (!Number.isFinite(value)) return null;
    return { ok: true, value, text: format(value), expression: phrase };
  } catch {
    return null;
  }
}

/**
 * Reads a sum or conversion. Returns { ok, value, text } or null when the
 * text is not a calculation.
 */
function evaluate(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const phrase = normalize(raw);
  if (!phrase || !/\d/.test(phrase)) return null;
  if (/^(?:the )?(?:time|date|day|year)$/.test(phrase)) return null;

  const converted = tryConvert(phrase);
  if (converted) return converted;

  const percent = tryPercent(phrase);
  if (percent) return percent;

  const sum = solveExpression(phrase);
  if (sum) return sum;

  return null;
}

module.exports = { evaluate, convert, format, normalize };
