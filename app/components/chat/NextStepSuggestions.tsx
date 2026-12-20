import { useEffect, useRef, useState } from 'react';
import type { DisplayMessage } from './Messages.client';
import { getMessageText } from '~/lib/common/messages/conversation';
import { useTeamDefaults } from '~/lib/hooks/useTeamDefaults';
import { workbenchStore } from '~/lib/stores/workspace/workbench';
import type { ProviderInfo } from '~/types/model';

/*
 * Follow-up chips. Once a reply has finished streaming, a quick model is asked
 * for three or four sensible next requests; picking a chip sends it. Only in
 * team mode, and any failure just means no chips.
 */

interface FollowUp {
  label: string;
  prompt: string;
}

interface NextStepProps {
  messages: DisplayMessage[];
  model: string;
  provider: ProviderInfo;
  isStreaming: boolean;
  onPick: (prompt: string) => void;
}

/** Answers per assistant message id, so revisiting a chat does not ask again. */
const answered = new Map<string, FollowUp[]>();

const MAX_LISTED_FILES = 120;
const MODEL_PREFIX = /^\[Model: .*?\]\n\n\[Provider: .*?\]\n\n/;

function projectFileList(): string[] {
  const listed: string[] = [];

  for (const [fullPath, entry] of Object.entries(workbenchStore.files.get())) {
    if (entry?.type !== 'file' || fullPath.includes('node_modules/')) {
      continue;
    }

    listed.push(fullPath.replace(/^\/home\/project\//, ''));

    if (listed.length === MAX_LISTED_FILES) {
      break;
    }
  }

  return listed;
}

async function askForFollowUps(payload: unknown, signal: AbortSignal): Promise<FollowUp[]> {
  const res = await fetch('/api/suggestions', {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    return [];
  }

  const parsed: { suggestions?: FollowUp[] } = await res.json();

  return parsed.suggestions ?? [];
}

const chipClass = [
  'inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] transition-colors',
  'border border-devr-elements-borderColor bg-devr-elements-background-depth-1 text-devr-elements-textPrimary',
  'shadow-[var(--studio-shadow-sm)] hover:border-accent-500/50 hover:text-accent-600 dark:hover:text-accent-400',
].join(' ');

export function NextStepSuggestions({ messages, isStreaming, model, provider, onPick }: NextStepProps) {
  const enabled = Boolean(useTeamDefaults());
  const [chips, setChips] = useState<FollowUp[]>([]);
  const [waiting, setWaiting] = useState(false);
  const askedFor = useRef<string | null>(null);

  const tail = messages.at(-1);
  const replyId = tail?.role === 'assistant' ? tail.id : null;

  useEffect(() => {
    if (!enabled || isStreaming || !replyId || !tail) {
      setChips([]);
      return undefined;
    }

    const remembered = answered.get(replyId);

    if (remembered) {
      setChips(remembered);
      return undefined;
    }

    if (askedFor.current === replyId) {
      return undefined;
    }

    askedFor.current = replyId;

    const reply = tail.parsedContent || getMessageText(tail);
    const lastRequest = messages.findLast((entry) => entry.role === 'user');

    if (!lastRequest || reply.trim() === '') {
      return undefined;
    }

    const abort = new AbortController();
    setWaiting(true);

    const payload = {
      request: getMessageText(lastRequest).replace(MODEL_PREFIX, ''),
      reply,
      files: projectFileList(),
      model,
      provider: { name: provider.name },
    };

    askForFollowUps(payload, abort.signal)
      .then((found) => {
        answered.set(replyId, found);
        setChips(found);
      })
      .catch(() => undefined)
      .finally(() => setWaiting(false));

    return () => abort.abort();
  }, [enabled, isStreaming, replyId]);

  const nothingToShow = !waiting && chips.length === 0;

  if (!enabled || isStreaming || nothingToShow) {
    return null;
  }

  return (
    <div aria-label="Suggested next steps" className="flex flex-wrap items-center gap-1.5 px-1">
      {waiting ? (
        <span className="inline-flex items-center gap-1.5 text-[12px] text-devr-elements-textTertiary">
          <span className="i-svg-spinners:90-ring-with-bg text-xs" /> Thinking of next steps…
        </span>
      ) : (
        chips.map((chip) => (
          <button
            type="button"
            key={chip.label}
            className={chipClass}
            title={chip.prompt}
            onClick={() => {
              setChips([]);
              onPick(chip.prompt);
            }}
          >
            <span className="i-ph:arrow-bend-down-right text-xs text-accent-500" />
            {chip.label}
          </button>
        ))
      )}
    </div>
  );
}
