import { useStore } from '@nanostores/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getMessageText } from '~/lib/common/messages/conversation';
import {
  VOICE_LANGUAGES,
  setVoiceActive,
  setVoiceLanguage,
  voiceStore,
  type VoiceLanguage,
} from '~/lib/stores/conversation/voice';
import { speakableText } from '~/lib/voice/speakable';

/*
 * Hands-free building: listen → send after a pause → read the reply's
 * summary aloud → listen again. Uses the browser's speech recognition and
 * speech synthesis, so nothing extra is sent anywhere.
 */

type Phase = 'listening' | 'waiting' | 'speaking' | 'paused';

const SILENCE_MS = 1600;
const PREFERRED_VOICES = /natural|neural|premium|enhanced|google|samantha|siri|maged|tarik|laila/i;

/** Errors that mean the microphone is off-limits, as opposed to a passing hiccup. */
const MIC_BLOCKED = new Set(['not-allowed', 'service-not-allowed']);

const PHASE_ICON: Record<Phase, string> = {
  waiting: 'i-svg-spinners:90-ring-with-bg',
  speaking: 'i-ph:speaker-high',
  paused: 'i-ph:microphone-slash',
  listening: 'i-ph:microphone',
};

const PHASE_BUTTON_TITLE: Partial<Record<Phase, string>> = {
  listening: 'Pause listening',
  speaking: 'Interrupt and listen',
};

/** Starts a recognition session; false when it was already running. */
function begin(session: SpeechRecognition): boolean {
  try {
    session.start();
    return true;
  } catch {
    return false;
  }
}

type Props = Partial<{ isStreaming: boolean; messages: Array<{ role: string }> }> & {
  onSend(text: string): void;
};

function pickVoice(lang: VoiceLanguage) {
  const prefix = lang.slice(0, 2);
  const voices = window.speechSynthesis.getVoices().filter((voice) => voice.lang.toLowerCase().startsWith(prefix));

  return voices.find((voice) => PREFERRED_VOICES.test(voice.name)) ?? voices[0];
}

export function VoiceMode({ isStreaming, messages, onSend }: Props) {
  const { lang } = useStore(voiceStore);
  const [phase, setPhase] = useState<Phase>('listening');
  const [heard, setHeard] = useState('');
  const [problem, setProblem] = useState<string>();

  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const silenceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const phaseRef = useRef<Phase>('listening');
  const sawStreamRef = useRef(false);
  const sentCountRef = useRef(0);
  const onSendRef = useRef(onSend);
  onSendRef.current = onSend;

  const go = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const stopRecognition = useCallback(() => {
    clearTimeout(silenceRef.current);

    try {
      recognitionRef.current?.abort();
    } catch {
      // already stopped
    }
  }, []);

  const startRecognition = useCallback(() => {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;

    if (!Recognition) {
      setProblem('Voice is not supported in this browser. Try Chrome, Edge or Safari.');
      return;
    }

    stopRecognition();

    // Continuous, with partial results, in the language picked in the bar.
    const recognition = Object.assign(new Recognition(), {
      lang: voiceStore.get().lang,
      continuous: true,
      interimResults: true,
    });

    // Words the recognizer has settled on so far in this session.
    let settled = '';

    const sendAfterPause = (said: string) => {
      if (!said || phaseRef.current !== 'listening') {
        return;
      }

      stopRecognition();
      setHeard('');
      sawStreamRef.current = false;
      sentCountRef.current = messages?.length ?? 0;
      go('waiting');
      onSendRef.current(said);
    };

    recognition.onresult = ({ results, resultIndex }) => {
      let tentative = '';

      for (const result of Array.from(results).slice(resultIndex)) {
        const words = result[0].transcript;

        if (result.isFinal) {
          settled += `${words} `;
        } else {
          tentative += words;
        }
      }

      const soFar = (settled + tentative).trim();
      setHeard(soFar);

      // Every new word restarts the countdown; a pause after speech sends it.
      clearTimeout(silenceRef.current);
      silenceRef.current = setTimeout(() => sendAfterPause(soFar), SILENCE_MS);
    };

    recognition.onerror = ({ error: reason }) => {
      if (!MIC_BLOCKED.has(reason)) {
        return;
      }

      setProblem('Microphone access is blocked. Allow it in the browser to talk to Devr.');
      go('paused');
    };

    // Browsers end recognition after a while; keep listening while it is our turn (a second start is harmless).
    recognition.onend = () => {
      const stillOurs = recognitionRef.current === recognition;

      if (stillOurs && phaseRef.current === 'listening') {
        begin(recognition);
      }
    };

    recognitionRef.current = recognition;

    if (begin(recognition)) {
      setProblem(undefined);
    }
  }, [go, messages?.length, stopRecognition]);

  const listen = useCallback(() => {
    window.speechSynthesis.cancel();
    go('listening');
    startRecognition();
  }, [go, startRecognition]);

  const speak = useCallback(
    (text: string) => {
      if (!text) {
        listen();
        return;
      }

      go('speaking');

      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = voiceStore.get().lang;
      utterance.rate = 1.03;

      const voice = pickVoice(voiceStore.get().lang);

      if (voice) {
        utterance.voice = voice;
      }

      utterance.onend = () => phaseRef.current === 'speaking' && listen();
      utterance.onerror = () => phaseRef.current === 'speaking' && listen();
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
    },
    [go, listen],
  );

  // Start listening when voice mode opens; clean up when it closes.
  useEffect(() => {
    // Voices load asynchronously in some browsers.
    window.speechSynthesis.getVoices();
    listen();

    return () => {
      phaseRef.current = 'paused';
      stopRecognition();
      recognitionRef.current = null;
      window.speechSynthesis.cancel();
    };
  }, []);

  // Restart recognition in the new language.
  useEffect(() => {
    if (phaseRef.current === 'listening') {
      startRecognition();
    }
  }, [lang]);

  // When the reply has finished streaming, read its summary aloud.
  useEffect(() => {
    if (phaseRef.current !== 'waiting') {
      return;
    }

    if (isStreaming) {
      sawStreamRef.current = true;
      return;
    }

    if (!sawStreamRef.current) {
      return;
    }

    const reply = [...(messages ?? [])].reverse().find((message) => message.role === 'assistant');
    speak(reply ? speakableText(getMessageText(reply as never)) : '');
  }, [isStreaming, messages, speak]);

  const status =
    problem ??
    {
      listening: heard || 'Listening… describe what to build or change.',
      waiting: 'Working on it…',
      speaking: 'Speaking… tap to interrupt.',
      paused: 'Paused.',
    }[phase];

  // The round button pauses while listening and listens otherwise (interrupting speech).
  const toggle = () => {
    if (phase !== 'listening') {
      listen();
      return;
    }

    stopRecognition();
    go('paused');
  };

  const buttonFill = phase === 'paused' ? 'bg-devr-elements-textTertiary' : 'bg-accent-500';

  const statusInk =
    heard && phase === 'listening' ? 'text-devr-elements-textPrimary' : 'text-devr-elements-textSecondary';

  return (
    <div
      className="mb-2 flex items-center gap-3 rounded-2xl border border-accent-500/25 bg-accent-500/8 px-3 py-2"
      role="status"
      aria-live="polite"
    >
      <button
        type="button"
        title={PHASE_BUTTON_TITLE[phase] ?? 'Listen'}
        onClick={toggle}
        className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-onaccent transition-colors ${buttonFill}`}
      >
        {phase === 'listening' && <span className="absolute inset-0 animate-ping rounded-full bg-accent-500/40" />}
        <span className={`relative text-lg ${PHASE_ICON[phase]}`} />
      </button>
      <p className={`min-w-0 flex-1 truncate text-sm ${statusInk}`} dir="auto">
        {status}
      </p>
      <select
        aria-label="Voice language"
        value={lang}
        onChange={(event) => setVoiceLanguage(event.target.value as VoiceLanguage)}
        className="h-7 rounded-full border border-devr-elements-borderColor bg-transparent px-2 text-xs text-devr-elements-textSecondary"
      >
        {VOICE_LANGUAGES.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        title="End voice mode"
        onClick={() => setVoiceActive(false)}
        className="flex h-7 w-7 items-center justify-center rounded-full bg-transparent text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-3 hover:text-devr-elements-textPrimary"
      >
        <span className="i-ph:x text-base" />
      </button>
    </div>
  );
}
