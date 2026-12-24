/**
 * Hidden microphone worker for the main-process wake service.
 *
 * Captures mono 16 kHz audio with echo cancellation and noise suppression,
 * packs it into 40 ms base64 PCM chunks and sends them to the main process.
 * All wake-word detection runs in the main process (sherpa-onnx KWS).
 */
(() => {
  const TARGET_RATE = 16000;
  const CHUNK_SAMPLES = 640; // 40 ms at 16 kHz
  const PROC_SAMPLES = 1024;

  let stream = null;
  let context = null;
  let source = null;
  let processor = null;
  let blocks = [];
  let count = 0;
  let running = false;

  function encode(samples) {
    const buf = new ArrayBuffer(samples.length * 2);
    const view = new DataView(buf);
    for (let i = 0; i < samples.length; i++) {
      const v = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(i * 2, Math.round(v * 32767), true);
    }
    const bytes = new Uint8Array(buf);
    let binary = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode(...bytes.subarray(i, i + step));
    }
    return btoa(binary);
  }

  function flush() {
    while (count >= CHUNK_SAMPLES) {
      const chunk = new Float32Array(CHUNK_SAMPLES);
      let at = 0;
      while (at < CHUNK_SAMPLES && blocks.length) {
        const head = blocks[0];
        const take = Math.min(head.length, CHUNK_SAMPLES - at);
        chunk.set(head.subarray(0, take), at);
        at += take;
        if (take === head.length) blocks.shift();
        else blocks[0] = head.subarray(take);
      }
      count -= CHUNK_SAMPLES;
      if (running) {
        try {
          window.wakeWorkerBridge.chunk(encode(chunk));
        } catch {
          /* the main process may have closed the worker */
        }
      }
    }
  }

  function onAudio(input) {
    if (!running) return;
    const copy = new Float32Array(input.length);
    copy.set(input);
    blocks.push(copy);
    count += copy.length;
    flush();
  }

  function release() {
    running = false;
    blocks = [];
    count = 0;
    try {
      if (processor) {
        processor.onaudioprocess = null;
        processor.disconnect();
      }
    } catch {
      /* ignore */
    }
    try {
      source?.disconnect();
    } catch {
      /* ignore */
    }
    try {
      if (context && context.state !== "closed") void context.close();
    } catch {
      /* ignore */
    }
    try {
      stream?.getTracks().forEach((track) => track.stop());
    } catch {
      /* ignore */
    }
    processor = null;
    source = null;
    context = null;
    stream = null;
  }

  /** Plain error text. The main process adds the "Microphone: " prefix. */
  function friendly(err) {
    const name = err && typeof err === "object" ? String(err.name || "") : "";
    const text = err instanceof Error ? err.message : String(err || "");
    if (name === "NotAllowedError" || name === "SecurityError" || /permission|denied|not allowed/i.test(text)) {
      return "Permission was refused. Allow the microphone in Windows, then try again.";
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError" || /no microphone|not found/i.test(text)) {
      return "No microphone was found. Plug one in, then try again.";
    }
    if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError" || /busy|in use|could not start/i.test(text)) {
      return "The microphone is busy or in use by another app.";
    }
    if (name === "OverconstrainedError") {
      return "The chosen microphone is not connected. Plug it in or pick another microphone.";
    }
    if (/disconnect|unplug|removed/i.test(text)) {
      return "The microphone was disconnected. Plug it in again.";
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return "This window cannot use a microphone.";
    }
    return text || "The microphone could not start.";
  }

  async function openMic(options) {
    const audio = {
      channelCount: { ideal: 1 },
      echoCancellation: true,
      noiseSuppression: options.noiseSuppression !== false,
      autoGainControl: true,
    };
    const id = String(options.deviceId || "").trim();
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: id ? { ...audio, deviceId: { exact: id } } : audio,
        video: false,
      });
    } catch (err) {
      // A saved device can be gone. Use the Windows default in that case.
      if (id && err && (err.name === "OverconstrainedError" || err.name === "NotFoundError")) {
        return navigator.mediaDevices.getUserMedia({ audio, video: false });
      }
      throw err;
    }
  }

  window.wakeWorkerBridge.onStart(async (options) => {
    const opts = options || {};
    try {
      release();
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw Object.assign(new Error("This window cannot use a microphone."), { name: "NotSupportedError" });
      }
      stream = await openMic(opts);
      const track = stream.getAudioTracks()[0];
      if (!track) throw Object.assign(new Error("No microphone was found."), { name: "NotFoundError" });
      context = new AudioContext({ sampleRate: TARGET_RATE });
      await context.resume();
      source = context.createMediaStreamSource(stream);
      processor = context.createScriptProcessor(PROC_SAMPLES, 1, 1);
      processor.onaudioprocess = (e) => onAudio(e.inputBuffer.getChannelData(0));
      source.connect(processor);
      processor.connect(context.destination);
      running = true;
      track.addEventListener("ended", () => {
        if (!running) return;
        release();
        try {
          window.wakeWorkerBridge.failed("The microphone was disconnected. Plug it in again.");
        } catch {
          /* ignore */
        }
      });
      window.wakeWorkerBridge.ready();
    } catch (err) {
      release();
      try {
        window.wakeWorkerBridge.failed(friendly(err));
      } catch {
        /* ignore */
      }
    }
  });
})();
