import * as React from 'react';

type Engine = InstanceType<NonNullable<typeof window.SpeechRecognition>>;

function createEngine(): Engine | null {
  if (typeof window === 'undefined') {
    return null;
  }

  const recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;

  return recognition ? new recognition() : null;
}

/**
 * Composer dictation on top of the browser's speech recognition. Every result
 * hands back the whole transcript heard so far in this session, which replaces
 * the draft. Where the API is missing, listening never begins.
 */
export function useSpeechInput(onTranscript: (text: string) => void) {
  const [isListening, setListening] = React.useState(false);
  const engineRef = React.useRef<Engine | null>(null);
  const latestHandler = React.useRef(onTranscript);
  latestHandler.current = onTranscript;

  React.useEffect(() => {
    const engine = createEngine();

    if (!engine) {
      return undefined;
    }

    engine.continuous = true;
    engine.interimResults = true;

    engine.onresult = (event) => {
      let heard = '';

      for (const result of Array.from(event.results)) {
        heard += result[0]?.transcript ?? '';
      }

      latestHandler.current(heard);
    };

    engine.onerror = (event) => {
      console.error('Dictation stopped with an error:', event.error);
      setListening(false);
    };
    engine.onend = () => setListening(false);
    engineRef.current = engine;

    return () => {
      engine.onresult = engine.onerror = engine.onend = null;
      engine.abort();
      engineRef.current = null;
    };
  }, []);

  const startListening = React.useCallback(() => {
    const engine = engineRef.current;

    if (!engine) {
      return;
    }

    try {
      engine.start();
      setListening(true);
    } catch (reason) {
      // The browser throws if a session is already in progress.
      console.warn('Speech recognition could not start', reason);
    }
  }, []);

  /** Ends the session and lets the final result through. */
  const stopListening = React.useCallback(() => {
    engineRef.current?.stop();
    setListening(false);
  }, []);

  /** Drops the session without delivering a final result, e.g. once the draft is sent. */
  const cancelListening = React.useCallback(() => {
    engineRef.current?.abort();
    setListening(false);
  }, []);

  return { isListening, startListening, stopListening, cancelListening };
}
