/*
 * The text protocol spoken by the project shell, kept free of runtime and UI
 * dependencies so it can be tested on its own.
 *
 * Both runtimes (the in-browser one and Devr Sandboxes) start the same kind of
 * shell. It reports its state through OSC 654 markers written into its output:
 *
 *   ESC ] 654 ; interactive BEL   the shell accepts input
 *   ESC ] 654 ; prompt BEL        a prompt is showing, the shell is idle
 *   ESC ] 654 ; exit=A:B BEL      a command finished
 *
 * Everything else in the output is ordinary terminal text.
 */

/** Matches one complete marker; group 1 is its name, group 2 its optional value. */
const MARKER = /\x1b\]654;([^\x07\x1b=]+)(?:=([^\x07\x1b]*))?\x07/g;

export interface ShellMarker {
  name: string;
  value: string | undefined;

  /** Offset of the marker's first character. */
  start: number;

  /** Offset just past the marker. */
  end: number;
}

/** Every complete marker in `text`, in order, starting the search at `from`. */
export function markersIn(text: string, from = 0): ShellMarker[] {
  const pattern = new RegExp(MARKER.source, 'g');
  pattern.lastIndex = from;

  const found: ShellMarker[] = [];

  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    found.push({ name: match[1], value: match[2], start: match.index, end: match.index + match[0].length });
  }

  return found;
}

export function containsMarker(text: string, name: string): boolean {
  return markersIn(text).some((marker) => marker.name === name);
}

function exitFields(value: string | undefined): number[] {
  return (value ?? '')
    .split(':')
    .map((field) => Number.parseInt(field, 10))
    .filter((field) => Number.isFinite(field));
}

/**
 * The status the command runner reads from an `exit=A:B` marker: the field after
 * the colon, or the only field when there is just one.
 */
export function commandExitStatus(value: string | undefined): number {
  const fields = exitFields(value);
  return fields.length > 1 ? fields[1] : (fields[0] ?? 0);
}

/** The status the interactive tabs read from an `exit=A:B` marker: the field before the colon. */
export function typedCommandExitStatus(value: string | undefined): number {
  return exitFields(value)[0] ?? 0;
}

export interface MarkerWait {
  /** Everything read up to and including the marker that ended the wait. */
  output: string;

  /** The status of the last exit marker read during the wait, 0 when there was none. */
  exitCode: number;
}

interface Waiter {
  name: string;
  exitCode: number;
  scanFrom: number;
  resolve: (result: MarkerWait) => void;
}

/** Above this much unread output, the oldest part is dropped. */
const TRANSCRIPT_LIMIT = 512_000;
const TRANSCRIPT_KEEP = 256_000;

/**
 * The unread output of one shell. Output is pushed in as it arrives; callers
 * wait for a marker by name and receive the text that led up to it. Waits are
 * served one at a time in the order they were asked for, and text after the
 * marker stays for the next wait, however the output was split into chunks.
 */
export class ShellTranscript {
  #unread = '';
  #closed = false;
  #waiters: Waiter[] = [];

  push(chunk: string) {
    if (this.#closed) {
      return;
    }

    this.#unread += chunk;
    this.#serve();
    this.#bound();
  }

  /** The shell's output ended: pending waits receive what is left. */
  close() {
    this.#closed = true;
    this.#serve();
  }

  get closed() {
    return this.#closed;
  }

  until(name: string): Promise<MarkerWait> {
    return new Promise((resolve) => {
      this.#waiters.push({ name, exitCode: 0, scanFrom: 0, resolve });
      this.#serve();
    });
  }

  #serve() {
    while (this.#waiters.length > 0) {
      const waiter = this.#waiters[0];

      let end = -1;

      for (const marker of markersIn(this.#unread, waiter.scanFrom)) {
        if (marker.name === 'exit') {
          waiter.exitCode = commandExitStatus(marker.value);
        }

        waiter.scanFrom = marker.end;

        if (marker.name === waiter.name) {
          end = marker.end;
          break;
        }
      }

      if (end === -1 && !this.#closed) {
        waiter.scanFrom = this.#resumePoint(waiter.scanFrom);
        return;
      }

      const taken = end === -1 ? this.#unread.length : end;
      const output = this.#unread.slice(0, taken);
      this.#unread = this.#unread.slice(taken);
      this.#waiters.shift();
      waiter.resolve({ output, exitCode: waiter.exitCode });
    }
  }

  /** Where the next scan must restart so that a marker split across chunks is still found. */
  #resumePoint(scannedTo: number) {
    const open = this.#unread.lastIndexOf('\x1b');

    if (open >= scannedTo && !this.#unread.includes('\x07', open)) {
      return open;
    }

    return Math.max(scannedTo, this.#unread.length);
  }

  #bound() {
    if (this.#unread.length <= TRANSCRIPT_LIMIT) {
      return;
    }

    const cut = this.#unread.length - TRANSCRIPT_KEEP;
    this.#unread = this.#unread.slice(cut);

    for (const waiter of this.#waiters) {
      waiter.scanFrom = Math.max(0, waiter.scanFrom - cut);
    }
  }
}

/**
 * Follows what the user types into an interactive tab and reports each
 * non-empty line they submit. Cursor and function keys are ignored.
 */
export class TypedLine {
  #line = '';

  feed(keys: string): string[] {
    const submitted: string[] = [];

    for (const key of stripControlSequences(keys)) {
      if (key === '\r' || key === '\n') {
        const command = this.#line.trim();

        if (command) {
          submitted.push(command);
        }

        this.#line = '';
      } else if (key === '\x7f' || key === '\b') {
        this.#line = this.#line.slice(0, -1);
      } else if (key === '\x15' || key === '\x03') {
        // Ctrl+U and Ctrl+C both throw the line away.
        this.#line = '';
      } else if (key >= ' ') {
        this.#line += key;
      }
    }

    return submitted;
  }
}

export interface CapturedCommand {
  command: string;
  output: string;
  exitCode: number;
}

const CAPTURE_LIMIT = 100_000;
const CAPTURE_KEEP = 80_000;

/** Collects the output of the command last submitted in an interactive tab until it exits. */
export class CommandCapture {
  #command = '';
  #output = '';

  begin(command: string) {
    this.#command = command;
    this.#output = '';
  }

  get running() {
    return this.#command !== '';
  }

  /** Adds output; returns the finished command once its exit marker has arrived. */
  push(chunk: string): CapturedCommand | undefined {
    if (!this.#command) {
      return undefined;
    }

    this.#output += chunk;

    const exit = markersIn(this.#output).find((marker) => marker.name === 'exit');

    if (exit) {
      const finished = {
        command: this.#command,
        output: this.#output,
        exitCode: typedCommandExitStatus(exit.value),
      };
      this.#command = '';
      this.#output = '';

      return finished;
    }

    if (this.#output.length > CAPTURE_LIMIT) {
      this.#output = this.#output.slice(-CAPTURE_KEEP);
    }

    return undefined;
  }
}

const EXPO_URL = /exp:\/\/\S+?(?=\s)/;

/**
 * Finds the first Expo development URL in `text` that is followed by
 * whitespace, so a URL still arriving in pieces is not taken half-read.
 * Returns the URL and the text after it.
 */
export function takeExpoUrl(text: string): { url: string; rest: string } | undefined {
  const match = EXPO_URL.exec(text);

  if (!match) {
    return undefined;
  }

  const url = stripControlSequences(match[0]).replace(/[^\x20-\x7e]+$/, '');

  return { url, rest: text.slice(match.index + match[0].length) };
}

/** Removes escape sequences (OSC, CSI and the short forms) and leaves the visible text. */
export function stripControlSequences(text: string): string {
  return (
    text
      // Operating system commands, ended by BEL or by ESC \
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '')
      // Control sequences: ESC [ or the single-byte CSI, then parameters and a final byte
      .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
      // Character set selection, then any other two-character escape
      .replace(/\x1b[()#][0-9A-Za-z]/g, '')
      .replace(/\x1b[@-Z\\-_=>]/g, '')
      .replace(/\x1b/g, '')
  );
}

/**
 * Turns raw shell output into plain text fit for a chat message or an error:
 * no escape sequences or markers, one line per line of output, no blank lines,
 * and runs of spaces collapsed.
 */
export function cleanTerminalOutput(input: string): string {
  const visible = stripControlSequences(input)
    // A marker whose ESC was lost still has no place in the text.
    .replace(/\]654;[^\x07\n]*\x07?/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');

  return visible
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}
