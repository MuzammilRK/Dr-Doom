/**
 * Build configuration.
 *
 * No API key ships with the app. Add an ElevenLabs key in Settings or set
 * ELEVENLABS_API_KEY in the environment for the cloud voice. Without a key,
 * Victor uses a local Windows voice. The earlier embedded key was removed
 * from the source and must be revoked by its owner.
 */
const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY || "";

// Daniel: clear male voice. The free ElevenLabs tier cannot use the shared
// library voices, so the default must be a premade voice from the key's own
// account. Only male voices are offered in the app.
const DEFAULT_MALE_VOICE = "onwK4e9ZLuTAKqWW03F9";
const ELEVENLABS_VOICE_ID = process.env.ELEVENLABS_VOICE_ID || DEFAULT_MALE_VOICE;

// DRDOOM_* wins; the old RADHA_* name still works.
const LOCAL_API_PORT = Number(process.env.DRDOOM_API_PORT || process.env.RADHA_API_PORT || 47821);

module.exports = { ELEVENLABS_API_KEY, ELEVENLABS_VOICE_ID, DEFAULT_MALE_VOICE, LOCAL_API_PORT };
