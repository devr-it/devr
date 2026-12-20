import { useStore } from '@nanostores/react';
import { IconButton } from '~/components/ui/IconButton';
import { setVoiceActive, voiceStore, voiceSupported } from '~/lib/stores/conversation/voice';
import { classNames } from '~/utils/classNames';

interface DictationProps {
  isListening: boolean;
  disabled: boolean;
  onStart: () => void;
  onStop: () => void;
}

/** Microphone toggle for dictating into the composer. */
export function SpeechRecognitionButton(props: DictationProps) {
  const live = props.isListening;

  return (
    <IconButton
      title={live ? 'Stop listening' : 'Start speech recognition'}
      className={classNames('transition-all', live && 'text-devr-elements-item-contentAccent')}
      disabled={props.disabled}
      onClick={live ? props.onStop : props.onStart}
    >
      <span className={classNames('text-xl', live ? 'i-ph:microphone-slash' : 'i-ph:microphone')} />
    </IconButton>
  );
}

/** Starts or ends hands-free voice mode: talk to build, hear the replies. */
export function VoiceModeButton({ onStart }: { onStart?: () => void }) {
  const voice = useStore(voiceStore);

  if (!voiceSupported()) {
    return null;
  }

  const toggle = () => {
    const turningOn = !voice.active;

    if (turningOn) {
      onStart?.();
    }

    setVoiceActive(turningOn);
  };

  return (
    <IconButton
      title={voice.active ? 'End voice mode' : 'Voice mode: talk to build, and hear the replies'}
      className={classNames('transition-all', voice.active && 'text-accent-500')}
      onClick={toggle}
    >
      <span className="i-ph:waveform text-xl" />
    </IconButton>
  );
}
