/*
 * Turns an assistant reply into something worth saying out loud: the prose,
 * never code, file actions or markup, kept to a few sentences.
 */

const MAX_CHARS = 420;

export function speakableText(reply: string) {
  const prose = reply
    .replace(/<devrArtifact[\s\S]*?<\/devrArtifact>/gi, ' ')
    .replace(/<devr-quick-actions[\s\S]*?<\/devr-quick-actions>/gi, ' ')
    .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+.*$/gm, ' ')
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, '')
    .replace(/[*_~>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!prose) {
    return '';
  }

  const sentences = prose.match(/[^.!?؟]+[.!?؟]+|[^.!?؟]+$/g) ?? [prose];

  let spoken = '';

  for (const sentence of sentences) {
    const next = `${spoken} ${sentence.trim()}`.trim();

    if (next.length > MAX_CHARS && spoken) {
      break;
    }

    spoken = next;

    if (spoken.length >= MAX_CHARS * 0.6) {
      break;
    }
  }

  return spoken.length > MAX_CHARS ? `${spoken.slice(0, MAX_CHARS - 1).trimEnd()}…` : spoken;
}

/** Sent to the model when the user is talking by voice. */
export const VOICE_GUIDANCE = `<voice_mode>
The user is talking to you by voice and hears your reply read aloud.
Begin every reply with one or two short, plain, conversational sentences (no markdown, no code, no lists) that say what you understood and what you are doing or did. Then continue as usual. If you need something from the user, ask it in one short plain sentence at the end.
</voice_mode>`;
