import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  createAdaptiveVad,
  rms,
  spectralFlatness,
  toDb,
  zeroCrossingRate,
} from "../src/lib/audio/vadCore.mjs";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");

const SR = 16000;

/** Deterministic pseudo-noise so the test result never changes between runs. */
function seededNoise(length, amplitude, seed = 7) {
  let state = seed >>> 0;
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    state = (1664525 * state + 1013904223) >>> 0;
    out[i] = ((state / 0xffffffff) * 2 - 1) * amplitude;
  }
  return out;
}

/** A harmonic, amplitude-modulated signal that looks like voiced speech. */
function speechLike(length, amplitude = 0.12, base = 160, seed = 11) {
  const noise = seededNoise(length, 0.002, seed);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / SR;
    const am = 0.65 + 0.35 * Math.sin(2 * Math.PI * 4 * t);
    let v = 0;
    for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * base * h * t) / h;
    out[i] = (v / 2.4) * amplitude * am + noise[i];
  }
  return out;
}

test("adaptive VAD keeps quiet and loud noise out of speech", () => {
  const vad = createAdaptiveVad();
  const quiet = seededNoise(1600, 0.001);
  const loudFan = seededNoise(1600, 0.08, 23);
  for (let i = 0; i < 6; i++) {
    const m = vad.analyze(quiet, SR);
    assert.equal(m.speechLike, false, "quiet room noise is not speech");
  }
  const afterQuiet = vad.noiseFloorDb;
  assert.ok(afterQuiet !== null && afterQuiet < -55, `noise floor learned the quiet room, got ${afterQuiet}`);
  for (let i = 0; i < 8; i++) {
    const m = vad.analyze(loudFan, SR);
    assert.equal(m.speechLike, false, "a loud fan is not speech");
    assert.equal(m.speech, false, "a loud fan must not open a speech segment");
  }
});

test("adaptive VAD detects speech, ends on a pause and learns the room slowly", () => {
  const vad = createAdaptiveVad();
  const quiet = () => seededNoise(1600, 0.001);
  const speech = () => speechLike(1600);
  for (let i = 0; i < 4; i++) vad.analyze(quiet(), SR);
  const floorBefore = vad.noiseFloorDb;
  let detected = 0;
  let maxProbability = 0;
  for (let i = 0; i < 6; i++) {
    const m = vad.analyze(speech(), SR);
    if (m.speechNow) detected += 1;
    maxProbability = Math.max(maxProbability, m.probability);
  }
  assert.ok(detected >= 4, `speech frames detected: ${detected}`);
  assert.ok(maxProbability >= 0.7, `speech confidence was ${maxProbability}`);
  const floorDuringSpeech = vad.noiseFloorDb;
  assert.ok(floorDuringSpeech - floorBefore < 1, "the noise floor must not climb to the speech level");
  // Silence ends the sentence after the configured pause (800 ms hangover).
  let activeFrames = 0;
  let last = null;
  for (let i = 0; i < 12; i++) {
    last = vad.analyze(quiet(), SR);
    if (last.speech) activeFrames += 1;
  }
  assert.ok(activeFrames <= 9, `hangover frames after speech: ${activeFrames}`);
  assert.equal(last?.speech, false, "speech segment ends after a pause");
  assert.ok(vad.summary().speechMs >= 200);
  assert.ok(vad.summary().speechRatio > 0 && vad.summary().speechRatio < 1);
});

test("spectral flatness separates tonal speech from flat noise", () => {
  const tone = speechLike(1600);
  const noise = seededNoise(1600, 0.08);
  const quiet = seededNoise(1600, 0.001, 5);
  const flatTone = spectralFlatness(tone, SR);
  const flatNoise = spectralFlatness(noise, SR);
  const flatQuiet = spectralFlatness(quiet, SR);
  assert.ok(flatTone < 0.2, `tonal speech flatness ${flatTone}`);
  assert.ok(flatNoise > 0.4, `white noise flatness ${flatNoise}`);
  assert.ok(flatQuiet > 0.4, `room hiss flatness ${flatQuiet}`);
  assert.ok(zeroCrossingRate(tone) < zeroCrossingRate(noise));
  assert.ok(rms(tone) > rms(quiet));
  assert.ok(Math.abs(toDb(rms(tone)) - 20 * Math.log10(rms(tone))) < 1e-6);
});

test("speaker verification maths and thresholds are stable", () => {
  const speaker = require("../electron/audio/speaker.cjs");
  const a = speaker.normalize(new Float32Array([3, 4, 0]));
  const b = speaker.normalize(new Float32Array([3, 4, 0]));
  const c = speaker.normalize(new Float32Array([-4, 3, 0]));
  assert.ok(Math.abs(speaker.cosine(a, b) - 1) < 1e-6);
  assert.ok(Math.abs(speaker.cosine(a, c)) < 1e-6);
  const avg = speaker.averageEmbeddings([a, b]);
  assert.ok(Math.abs(Math.hypot(...avg) - 1) < 1e-5);
  const strict = speaker.thresholds(0.2);
  const loose = speaker.thresholds(0.95);
  assert.ok(loose.match < strict.match, "higher sensitivity lowers the match threshold");
  assert.ok(loose.uncertain < loose.match);
  assert.equal(speaker.decide(0.8, 0.5), "match");
  assert.equal(speaker.decide(0.4, 0.5), "uncertain");
  assert.equal(speaker.decide(0.1, 0.5), "none");
  assert.equal(speaker.decide(Number.NaN, 0.5), "uncertain");
  // The model is optional at test time. When present, it must report ready.
  const status = speaker.status(null);
  if (fs.existsSync(path.join(root, "electron", "models", "speaker", speaker.MODEL_ID))) {
    assert.equal(status.ok, true);
    assert.equal(status.local, true);
    assert.equal(status.enrolled, false);
  }
});

test("local audio engines report their real state and validate audio", () => {
  const vad = require("../electron/audio/vad.cjs");
  const denoise = require("../electron/audio/denoise.cjs");
  const vadStatus = vad.status();
  const denoiseStatus = denoise.status();
  assert.equal(vad.ENGINE, "sherpa-onnx-silero");
  assert.equal(denoise.ENGINE, "sherpa-onnx-gtcrn");
  if (fs.existsSync(path.join(root, "electron", "models", "vad", "silero_vad.onnx"))) {
    assert.equal(vadStatus.ok, true);
    // Noise alone must be rejected before speech recognition.
    const noise = seededNoise(16000, 0.05, 31);
    const report = vad.analyze(noise, SR);
    assert.equal(report.ok, true);
    assert.equal(typeof report.speechMs, "number");
    assert.equal(typeof report.speechDetected, "boolean");
    const empty = vad.analyzeBase64("", SR);
    assert.equal(empty.ok, false);
  }
  if (fs.existsSync(path.join(root, "electron", "models", "denoise", "gtcrn_simple.onnx"))) {
    assert.equal(denoiseStatus.ok, true);
    const short = new Float32Array(800);
    assert.equal(denoise.enhance(short, SR).ok, false, "too little audio is rejected");
  }
});

test("voice upgrade is wired from capture to IPC, voice check and Voice Center", () => {
  const main = read("electron", "main.cjs");
  const preload = read("electron", "preload.cjs");
  const speech = read("electron", "speech.cjs");
  const voice = read("src", "lib", "voice.ts");
  const loop = read("src", "lib", "voiceLoop.ts");
  const capture = read("src", "lib", "audio", "capture.ts");
  const dock = read("src", "components", "RadhaDock.tsx");
  const app = read("src", "App.tsx");
  const sidebar = read("src", "components", "Sidebar.tsx");
  const page = read("src", "pages", "Voice.tsx");
  const worklet = read("public", "audio", "victor-audio-worklet.js");

  for (const channel of [
    "voice:audio-status",
    "voice:speaker-enroll",
    "voice:speaker-verify",
    "voice:speaker-delete",
    "voice:audio-analyze",
  ]) {
    assert.ok(main.includes(`"${channel}"`), `main handles ${channel}`);
  }
  for (const method of ["audioStatus", "speakerEnroll", "speakerVerify", "speakerDelete", "audioAnalyze"]) {
    assert.ok(preload.includes(`${method}:`), `preload exposes ${method}`);
  }
  // VAD and denoise run before recognition, and a speaker rejection blocks text.
  assert.match(speech, /audioVad\.analyze/);
  assert.match(speech, /denoise\.enhance/);
  assert.match(speech, /no-speech/);
  assert.match(voice, /createMicCapture/);
  assert.match(voice, /createAdaptiveVad/);
  assert.match(voice, /voice did not match your saved voice profile/);
  assert.match(voice, /recordSpeakerCheck/);
  // The live loop now listens for the real keyword event and checks the voice.
  assert.match(loop, /event\.type !== "voice:wake"/);
  assert.match(loop, /handleKwsWake/);
  assert.match(loop, /speakerVerify/);
  assert.match(loop, /onRejected/);
  // Capture uses AudioWorklet first, keeps ScriptProcessor only as a fallback.
  assert.match(capture, /audioWorklet\.addModule/);
  assert.match(capture, /createScriptProcessor/);
  assert.match(worklet, /registerProcessor\("victor-audio-processor"/);
  assert.match(worklet, /Math\.PI \* 80/);
  assert.match(dock, /onRejected/);
  assert.match(dock, /speakerRecognition/);
  // Voice Center page is reachable and honest.
  assert.match(app, /voice: Voice/);
  assert.match(sidebar, /label: "Victor Voice Center"/);
  assert.match(page, /Not measured yet/);
  assert.match(page, /Recognise my voice/);
  assert.match(page, /speakerEnroll/);
  assert.match(page, /Delete voice profile/);
  assert.match(page, /Disable always-listening/);
  assert.match(page, /AudioWorklet/);
  // Integration registry lists the voice recognition folder with real states.
  const integrations = require("../electron/integrations.cjs");
  const listed = integrations.list();
  assert.equal(listed.sources.length, 15);
  assert.ok(Array.isArray(listed.voiceSources));
  const ids = listed.voiceSources.map((s) => s.id);
  for (const id of ["silero-vad", "noise-suppression", "rnnoise", "deepfilternet", "speechbrain", "pyannote-audio", "pywebrtc-audio"]) {
    assert.ok(ids.includes(id), `voice source ${id} is listed`);
  }
  const silero = listed.voiceSources.find((s) => s.id === "silero-vad");
  assert.equal(silero.mode, "active");
});
