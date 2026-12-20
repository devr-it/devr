/** The slice of a terminal emulator the shell and stores talk to. */
export interface ITerminal {
  /** Current size in character cells, once the emulator has been laid out. */
  readonly cols?: number;
  readonly rows?: number;

  /** Show process output on screen. */
  write(output: string): void;

  /** Feed text in as though the person typed it. */
  input(keys: string): void;

  /** Subscribe to what the person types. */
  onData(listener: (keys: string) => void): void;

  /** Clear the screen and scrollback. */
  reset(): void;
}
