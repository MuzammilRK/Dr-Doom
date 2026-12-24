/**
 * Third-party sources that were added from the "new repos" folder.
 *
 * Every archive is unpacked under vendor/<name>. This registry reports the
 * real state of each source: active (used at runtime), installed (files and
 * model copied, wired partly) or reference (source kept for study only).
 * It never reports a source as active unless the app really uses it.
 */
const fs = require("fs");
const path = require("path");

const VENDOR = path.join(__dirname, "..", "vendor");
const CONTROL_ROOT = path.join(VENDOR, "controlling");

const SOURCES = [
  {
    id: "sherpa-onnx",
    name: "sherpa-onnx",
    folder: "sherpa-onnx-master",
    mode: "active",
    role: "Local speech-to-text and streaming keyword spotting",
    usedBy: "electron/speech.cjs, electron/wake.cjs (sherpa-onnx-node); wake model in electron/models/kws",
  },
  {
    id: "silero-vad",
    name: "Silero VAD",
    folder: "silero-vad-master",
    mode: "active",
    role: "Speech activity model copied to electron/models/vad/silero_vad.onnx",
    usedBy: "electron/audio/vad.cjs through sherpa-onnx-node Vad: checks every recording before speech recognition and rejects silence or noise",
  },
  {
    id: "ollama",
    name: "Ollama",
    folder: "ollama-main",
    mode: "active",
    role: "Local conversation model through its OpenAI-compatible API",
    usedBy: "electron/llm.cjs (http://127.0.0.1:11434/v1). Source is not compiled by this app.",
  },
  {
    id: "llama.cpp",
    name: "llama.cpp",
    folder: "llama.cpp-master",
    mode: "active",
    role: "Local llama-server through its OpenAI-compatible API",
    usedBy: "electron/llm.cjs (http://127.0.0.1:8080/v1). Source is not compiled by this app.",
  },
  {
    id: "openWakeWord",
    name: "openWakeWord",
    folder: "openWakeWord-main",
    mode: "reference",
    role: "Open-source wake-word framework (Python)",
    usedBy: "Not loaded. The archive has no trained model and the app uses sherpa-onnx keyword spotting instead.",
  },
  {
    id: "piper",
    name: "Piper TTS",
    folder: "piper1-gpl-main",
    mode: "reference",
    role: "Local neural text-to-speech (Python/C++)",
    usedBy: "Not built. Victor speaks with Windows SAPI offline or ElevenLabs.",
  },
  {
    id: "FFmpeg",
    name: "FFmpeg",
    folder: "FFmpeg-master",
    mode: "reference",
    role: "Media toolkit source",
    usedBy: "The app already ships the ffmpeg-static binary for trim and media skills.",
  },
  {
    id: "moviepy",
    name: "MoviePy",
    folder: "moviepy-master",
    mode: "reference",
    role: "Python video editing library",
    usedBy: "Not loaded. Media edits use the ffmpeg skills in electron/skills.cjs.",
  },
  {
    id: "mem0",
    name: "Mem0",
    folder: "mem0-main",
    mode: "reference",
    role: "Python memory layer",
    usedBy: "Not loaded. Victor uses the native approved-memory store in electron/memory.cjs.",
  },
  {
    id: "livekit-agents",
    name: "LiveKit Agents",
    folder: "agents-main",
    mode: "reference",
    role: "Python voice-agent framework",
    usedBy: "Not loaded. The continuous voice loop runs natively in Electron (src/lib/voiceLoop.ts).",
  },
  {
    id: "pipecat",
    name: "Pipecat",
    folder: "pipecat-main",
    mode: "reference",
    role: "Python voice and multimodal framework",
    usedBy: "Not loaded. Its Silero VAD model is the same family as the copied Silero model.",
  },
  {
    id: "browser-use",
    name: "browser-use",
    folder: "browser-use-main",
    mode: "reference",
    role: "Python browser automation agent",
    usedBy: "Not loaded. The app controls a built-in browser window in electron/browser.cjs.",
  },
  {
    id: "playwright",
    name: "Playwright",
    folder: "playwright-main",
    mode: "reference",
    role: "Browser automation toolkit",
    usedBy: "Not loaded. The app has no Playwright runtime.",
  },
  {
    id: "pywinauto",
    name: "pywinauto",
    folder: "pywinauto-master",
    mode: "reference",
    role: "Python Windows GUI automation",
    usedBy: "Not loaded. PC actions go through the typed skills in electron/skills.cjs. Extraction skipped some example symlinks.",
  },
  {
    id: "xa11y",
    name: "xa11y",
    folder: "xa11y-main",
    mode: "reference",
    role: "Cross-platform desktop accessibility automation",
    usedBy: "Not loaded. Source is kept for future native automation work.",
  },
];

// Sources from the "voice recognition" folder in the project root.
const VOICE_ROOT = path.join(__dirname, "..", "voice recognition");
const VOICE_SOURCES = [
  {
    id: "silero-vad",
    name: "Silero VAD",
    folder: "silero-vad-master/silero-vad-master",
    mode: "active",
    role: "Speech activity model (silero_vad.onnx, copied to electron/models/vad)",
    usedBy: "electron/audio/vad.cjs (sherpa-onnx-node Vad) rejects silence, clicks and noise before speech recognition and before a transcript is used",
  },
  {
    id: "noise-suppression",
    name: "@workadventure/noise-suppression",
    folder: "noise-suppression-main/noise-suppression-main",
    mode: "reference",
    role: "Browser AudioWorklet denoisers (DTLN 16 kHz, DeepFilterNet3 48 kHz)",
    usedBy: "Models and source are kept for study. The app uses its own AudioWorklet (public/audio/victor-audio-worklet.js) for capture and the local GTCRN denoiser (electron/audio/denoise.cjs) before recognition.",
  },
  {
    id: "rnnoise",
    name: "RNNoise",
    folder: "rnnoise-main/rnnoise-main",
    mode: "reference",
    role: "C real-time noise suppression library",
    usedBy: "Not compiled (needs an MSVC build step). GTCRN denoise is active instead.",
  },
  {
    id: "deepfilternet",
    name: "DeepFilterNet",
    folder: "DeepFilterNet-main/DeepFilterNet-main",
    mode: "reference",
    role: "Rust/Python 48 kHz speech enhancement",
    usedBy: "Not built. It needs Rust or Python and a 48 kHz pipeline; the smaller GTCRN model runs directly in sherpa-onnx-node.",
  },
  {
    id: "speechbrain",
    name: "SpeechBrain (ECAPA-TDNN)",
    folder: "speechbrain-develop/speechbrain-develop",
    mode: "reference",
    role: "Speaker verification models and Python framework",
    usedBy: "Not loaded: it needs Python and PyTorch. Speaker checking uses the WeSpeaker CAM++ speaker-vector model in electron/audio/speaker.cjs through sherpa-onnx-node.",
  },
  {
    id: "pyannote-audio",
    name: "pyannote.audio",
    folder: "pyannote-audio-main/pyannote-audio-main",
    mode: "reference",
    role: "Speaker diarisation (PyTorch)",
    usedBy: "Not loaded. Multi-speaker diarisation needs Python and weights; single-user voice focus is active instead.",
  },
  {
    id: "pywebrtc-audio",
    name: "pywebrtc-audio",
    folder: "pywebrtc-audio-main/pywebrtc-audio-main",
    mode: "reference",
    role: "Python WebRTC audio-processing bindings",
    usedBy: "Not loaded. Echo cancellation and noise suppression use the microphone track constraints plus the local pipeline.",
  },
];

// Sources from the "controlling" folder in the project root. The archives are
// unpacked under vendor/controlling/ and the parts the app really uses are
// marked active. Everything else is kept for reference, with the reason.
const CONTROL_SOURCES = [
  {
    id: "ctl-ollama",
    name: "Ollama (runtime)",
    folder: "ollama-main",
    mode: "active",
    role: "Local conversation model server",
    usedBy: "electron/modelManager.cjs and electron/llm.cjs use the installed Ollama API: model check, warm-up, keep_alive, streaming, cancellation and split timeouts. The Go source is not compiled by this app.",
  },
  {
    id: "ctl-ollama-js",
    name: "Ollama JavaScript client",
    folder: "ollama-js-main",
    mode: "reference",
    role: "Official JavaScript client for Ollama",
    usedBy: "Not installed. The app calls Ollama's documented HTTP API with Node fetch so no extra package is added.",
  },
  {
    id: "ctl-searxng",
    name: "SearXNG",
    folder: "searxng-master",
    mode: "reference",
    role: "Self-hosted meta search with a JSON API",
    usedBy: "Not bundled (needs Python and a server). electron/web.cjs calls a SearXNG JSON endpoint when you set its address in Settings → Web research.",
  },
  {
    id: "ctl-readability",
    name: "Mozilla Readability",
    folder: "readability-main",
    mode: "reference",
    role: "Webpage main-content extraction",
    usedBy: "Not installed. electron/web.cjs has its own local reader (readHtmlPage) that keeps article text and publication dates.",
  },
  {
    id: "ctl-fast-glob",
    name: "fast-glob",
    folder: "fast-glob-master",
    mode: "reference",
    role: "Fast file discovery",
    usedBy: "Not installed. electron/files.cjs walks approved folders and drives with Node fs and keeps a local index.",
  },
  {
    id: "ctl-chokidar",
    name: "Chokidar",
    folder: "chokidar-main",
    mode: "reference",
    role: "File change watcher",
    usedBy: "Not installed. The file index refreshes at app start, on demand and when a search finds it stale.",
  },
  {
    id: "ctl-flaui",
    name: "FlaUI",
    folder: "FlaUI-main",
    mode: "reference",
    role: ".NET Windows UI Automation library",
    usedBy: "Not built (.NET). electron/textEngine.cjs checks the window in front with Win32 calls through PowerShell before any typing or key press.",
  },
  {
    id: "ctl-markitdown",
    name: "Microsoft MarkItDown",
    folder: "markitdown-main",
    mode: "reference",
    role: "Python document-to-text converter",
    usedBy: "Not loaded (needs Python). electron/extract.cjs and electron/office.cjs read PDF, Word, Excel, PowerPoint, text, HTML and images locally.",
  },
  {
    id: "ctl-pymupdf",
    name: "PyMuPDF",
    folder: "PyMuPDF-main",
    mode: "reference",
    role: "Python PDF library",
    usedBy: "Not loaded. PDF reading uses the existing pdfjs-dist and Tesseract OCR pipeline in electron/extract.cjs.",
  },
];

function exists(dir) {
  try {
    return fs.existsSync(dir);
  } catch {
    return false;
  }
}

function rowFor(root, prefix, s) {
  const dir = path.join(root, s.folder);
  const found = exists(dir);
  let installed = false;
  if (found) {
    try {
      installed = fs.readdirSync(dir).length > 0;
    } catch {
      installed = false;
    }
  }
  return {
    id: s.id,
    name: s.name,
    mode: s.mode,
    role: s.role,
    usedBy: s.usedBy,
    installed,
    folder: `${prefix}/${s.folder}`,
  };
}

function list() {
  return {
    ok: true,
    vendor: VENDOR,
    sources: SOURCES.map((s) => rowFor(VENDOR, "vendor", s)),
    voiceSources: VOICE_SOURCES.map((s) => rowFor(VOICE_ROOT, "voice recognition", s)),
    controlSources: CONTROL_SOURCES.map((s) => rowFor(CONTROL_ROOT, "vendor/controlling", s)),
  };
}

module.exports = { list, SOURCES, VOICE_SOURCES, CONTROL_SOURCES };
