import { atom } from 'nanostores';

export const VOICE_LANGUAGES = [
  { id: 'en-US', label: 'English' },
  { id: 'ar-SA', label: 'العربية' },
] as const;

export type VoiceLanguage = (typeof VOICE_LANGUAGES)[number]['id'];

const LANG_KEY = 'devr_voice_lang';

function savedLanguage(): VoiceLanguage {
  if (typeof localStorage === 'undefined') {
    return 'en-US';
  }

  const value = localStorage.getItem(LANG_KEY);

  return VOICE_LANGUAGES.some((lang) => lang.id === value) ? (value as VoiceLanguage) : 'en-US';
}

/** Hands-free voice conversation: on/off and the language used to listen and speak. */
export const voiceStore = atom<{ active: boolean; lang: VoiceLanguage }>({ active: false, lang: savedLanguage() });

export function setVoiceActive(active: boolean) {
  voiceStore.set({ ...voiceStore.get(), active });
}

export function setVoiceLanguage(lang: VoiceLanguage) {
  localStorage.setItem(LANG_KEY, lang);
  voiceStore.set({ ...voiceStore.get(), lang });
}

export function voiceSupported() {
  return (
    typeof window !== 'undefined' &&
    ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window) &&
    'speechSynthesis' in window
  );
}
