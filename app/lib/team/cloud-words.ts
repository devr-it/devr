/*
 * What a Devr Cloud customer reads when the AI or the platform fails. Devr runs
 * the AI, hosting and email there, so nothing may send a customer to keys,
 * server settings or AI providers: they can only wait, try again or ask for
 * less. Community keeps its own, more technical text, which is true there.
 * Shared by the server and the browser.
 */

export const CLOUD_WORDS = {
  unavailable: 'Devr’s AI isn’t available right now. Your work so far is saved. Try again in a few minutes.',
  busy: 'Devr is busy right now. Wait a minute, then try again.',
  timeout: 'This step took too long, so Devr stopped it. Your work so far is saved. Try again to carry on.',
  tooBig: 'That was too much for one step. Try again, or ask for a smaller change.',
  tooLong: 'This conversation has become too long for Devr to read. Start a new one to carry on.',
  failed: 'Something went wrong on our side. Try again.',
} as const;

/** Wording about keys, servers, AI providers or how the AI is called. */
const SETUP_WORDS = [
  /\bapi[ -]?keys?\b|\bworkspace keys?\b|\b(ai|your|own|valid|working) keys?\b/i,
  /\bproviders?\b|\bsettings (→|>) (models|features|where your apps go)\b/i,
  /\bmodels?\b|\btool (call|choice|input)|\bschema\b|\binvalid .* arguments\b/i,
  /\benv(ironment)?[ -]?var|\.env\b|\bdocker\b|\bthis server\b|\bserver’s (own )?settings\b|\bdatabase_url\b/i,
  /\b(OpenAI|Anthropic|OpenRouter|Railway|Postgres|Nango)\b/,
  /\b[A-Z][A-Z0-9]*(_[A-Z0-9]+)+\b/,
];

/** True when the text talks about setup a Devr Cloud customer does not have. */
export function mentionsSetup(text: string): boolean {
  return SETUP_WORDS.some((pattern) => pattern.test(text));
}
