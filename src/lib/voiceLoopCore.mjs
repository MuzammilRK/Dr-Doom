/**
 * Continuous voice loop core (plain ESM, no DOM, no network).
 *
 * States:
 *   off       — listening is off
 *   standby   — waiting for the wake word ("Victor" / "Hey Victor")
 *   activated — wake word heard; Victor gives a short spoken acknowledgement
 *   listening — capturing the user's instruction (auto end on a pause)
 *   thinking  — the instruction is being answered
 *   speaking  — Victor is reading the answer aloud (the user can interrupt)
 */
export const LOOP_STATES = ["off", "standby", "activated", "listening", "thinking", "speaking"];

export function createVoiceLoopCore() {
  let state = "off";
  let turns = 0;
  let wakeCount = 0;

  const move = (next) => {
    state = next;
    return state;
  };

  return {
    get state() {
      return state;
    },
    get turns() {
      return turns;
    },
    get wakeCount() {
      return wakeCount;
    },
    snapshot() {
      return { state, turns, wakeCount };
    },
    /** Turn listening on; the loop waits in standby for the wake word. */
    start() {
      if (state === "off") move("standby");
      return state;
    },
    stop() {
      turns = 0;
      return move("off");
    },
    /** A wake word is accepted only in standby. */
    wake() {
      if (state !== "standby") return false;
      wakeCount += 1;
      move("activated");
      return true;
    },
    /** The acknowledgement finished; now listen for the instruction. */
    ackDone() {
      if (state !== "activated") return false;
      move("listening");
      return true;
    },
    /** A local transcript arrived. Returns the clean text or null. */
    heard(text) {
      const clean = String(text || "").trim();
      if (state !== "listening" || !clean) return null;
      turns += 1;
      move("thinking");
      return clean;
    },
    /** An answer is ready; Victor starts speaking. */
    replyStart() {
      if (state !== "thinking") return false;
      move("speaking");
      return true;
    },
    /** The instruction was handled silently (for example a pointer move). Listen again. */
    replySkipped() {
      if (state !== "thinking") return false;
      move("listening");
      return true;
    },
    /** Victor finished speaking. Keep listening for the next turn or return to standby. */
    replyEnd(keepListening = true) {
      if (state !== "speaking") return false;
      move(keepListening ? "listening" : "standby");
      return true;
    },
    /** The user spoke while Victor was speaking (or acknowledging). */
    bargeIn() {
      if (state !== "speaking" && state !== "activated") return false;
      move("listening");
      return true;
    },
    /** Nobody spoke during the listening window. */
    silence() {
      if (state !== "listening") return false;
      move("standby");
      return true;
    },
    /** A microphone or engine error; go back to standby, not off. */
    fail() {
      if (state === "off") return state;
      return move("standby");
    },
    /** End the current conversation and wait for the wake word again. */
    toStandby() {
      if (state === "off") return state;
      return move("standby");
    },
  };
}
