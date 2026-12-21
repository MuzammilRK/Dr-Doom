/**
 * Keys that ship with the app build.
 *
 * The ElevenLabs key ships with this build. It is used for Victor's voice.
 * Set ELEVENLABS_API_KEY in the environment to override it. No model key
 * ships with the app: add one in Settings to let Victor explain a camera picture.
 */
const ELEVENLABS_API_KEY =
  process.env.ELEVENLABS_API_KEY || "sk_81d0b85b10c45339dd75cc3e5be94c50b49f19497add4390";

// Daniel: clear male voice. The free ElevenLabs tier cannot use the shared
// library voices, so the default must be a premade voice from the key's own
// account. Only male voices are offered in the app.
const DEFAULT_MALE_VOICE = "onwK4e9ZLuTAKqWW03F9";
const ELEVENLABS_VOICE_ID = process.env.ELEVENLABS_VOICE_ID || DEFAULT_MALE_VOICE;

// DRDOOM_* wins; the old RADHA_* name still works.
const LOCAL_API_PORT = Number(process.env.DRDOOM_API_PORT || process.env.RADHA_API_PORT || 47821);

module.exports = { ELEVENLABS_API_KEY, ELEVENLABS_VOICE_ID, DEFAULT_MALE_VOICE, LOCAL_API_PORT };
