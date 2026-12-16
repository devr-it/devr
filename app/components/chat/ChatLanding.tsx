import type { UIMessage } from 'ai';
import { ClientOnly } from 'remix-utils/client-only';
import { BuildBriefPicker } from './BuildBriefPicker';
import { ExamplePrompts } from './ExamplePrompts';
import { FolderImportChoice } from './FolderImportChoice';
import GitCloneButton from './GitCloneButton';
import { ImportZipButton } from './ImportZipButton';
import StarterTemplates from './StarterTemplates';
import { classNames } from '~/utils/classNames';

/** The headline above the composer before a chat starts (faded out by Chat when it does). */
export function ChatIntro() {
  return (
    <div id="intro" className="mt-[14vh] max-w-2xl mx-auto text-center px-4 lg:px-0">
      <h1 className="text-[34px] lg:text-[52px] leading-[1.05] font-bold tracking-[-0.04em] text-devr-elements-textPrimary mb-3 animate-fade-in">
        What should we <span className="text-accent-500 dark:text-accent-400">build</span> today?
      </h1>
      <p className="text-[15px] lg:text-[19px] tracking-[-0.01em] mb-8 text-devr-elements-textSecondary animate-fade-in animation-delay-200">
        Describe an app in plain words. Devr designs it, writes the code and runs it, for your whole team.
      </p>
    </div>
  );
}

// Quiet secondary actions under the home composer.
const startFromClass = classNames(
  'gap-1.5 !h-8 !px-3 !py-0 rounded-full !min-w-0 !border-0 !bg-transparent',
  '!text-[13px] font-normal text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
  'hover:!bg-devr-elements-background-depth-2 transition-colors duration-200',
);

interface ChatStartOptionsProps {
  importChat?: (description: string, messages: UIMessage[]) => Promise<void>;

  /** Puts an example's prompt in the composer; absent when there is no composer to fill. */
  onExample?: (prompt: string) => void;
}

/** Below the composer on the home page: stack choice, example ideas, imports and starters. */
export function ChatStartOptions({ importChat, onExample }: ChatStartOptionsProps) {
  return (
    <>
      <ClientOnly>{() => <BuildBriefPicker />}</ClientOnly>
      <ExamplePrompts onPick={onExample ? (idea) => onExample(idea.prompt) : undefined} />
      <div className="flex flex-wrap items-center justify-center gap-1 text-[13px] text-devr-elements-textTertiary">
        <span className="mr-1">Or start from</span>
        <FolderImportChoice importChat={importChat} className={startFromClass} />
        <ImportZipButton importChat={importChat} className={startFromClass} />
        <GitCloneButton importChat={importChat} className={startFromClass} />
      </div>
      <StarterTemplates />
    </>
  );
}
