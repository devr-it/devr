/* Browser APIs the app uses that TypeScript's DOM library does not declare yet. */

type SpeechRecognitionConstructor = typeof SpeechRecognition;

interface Window {
  /** File System Access API: lets the user pick a folder to sync files into. */
  showDirectoryPicker(): Promise<FileSystemDirectoryHandle>;

  /** Speech input; Chromium still ships it under the prefixed name. */
  SpeechRecognition: SpeechRecognitionConstructor;
  webkitSpeechRecognition: SpeechRecognitionConstructor;
}

interface Performance {
  /** Chromium-only heap figures, in bytes. */
  memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number };
}
