/**
 * Central product branding. Every backend display string reads from here.
 *
 * Dr Doom is the product. Victor is the assistant inside it.
 * New DRDOOM_* variables win; old RADHA_* variables still work as a fallback.
 */
const APP_NAME = process.env.DRDOOM_APP_NAME || "Dr Doom";
const ASSISTANT_NAME = process.env.DRDOOM_ASSISTANT_NAME || "Victor";
const WAKE_WORD = process.env.DRDOOM_WAKE_WORD || "Victor";
const APP_TAGLINE = process.env.DRDOOM_TAGLINE || "Your Personal AI System";
const APP_ID = process.env.DRDOOM_APP_ID || "com.drdoom.desktop";

module.exports = { APP_NAME, ASSISTANT_NAME, WAKE_WORD, APP_TAGLINE, APP_ID };
