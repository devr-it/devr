/*
 * Getting files into the composer from outside the textarea: the file
 * picker, pasted pictures, and prompts other panels ask the chat to send.
 */

/** Other panels (the publish security check, the visual editor) dispatch this to send a prompt. */
export const SEND_PROMPT_EVENT = 'studio:send-prompt';

/** The pictures among clipboard items; text items are left for the textarea. */
export function clipboardImages(items: ArrayLike<{ type: string; getAsFile(): File | null }>): File[] {
  const found: File[] = [];

  for (const item of Array.from(items)) {
    const file = item.type.startsWith('image/') ? item.getAsFile() : null;

    if (file) {
      found.push(file);
    }
  }

  return found;
}

/** The prompt carried by a send-prompt event, when it is usable text. */
export function promptFromEvent(event: Event): string | null {
  const detail = (event as CustomEvent<unknown>).detail;
  return typeof detail === 'string' && detail.trim() ? detail : null;
}

/** Opens the browser's file chooser for several files of the given types. */
export function chooseFiles(accept: string, onChosen: (files: File[]) => void) {
  const chooser = Object.assign(document.createElement('input'), { type: 'file', multiple: true, accept });
  chooser.addEventListener('change', () => onChosen(Array.from(chooser.files ?? [])));
  chooser.click();
}
