import { TYPICAL_APP_COST } from '~/lib/team/ai-usage';

/* What the AI costs, for admins connecting a key on a self-hosted workspace. */
export function AiCostNote({ className = '' }: { className?: string }) {
  return (
    <div
      className={`rounded-[14px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-4 py-3 text-[13px] leading-relaxed text-devr-elements-textSecondary ${className}`}
    >
      <p className="font-medium text-devr-elements-textPrimary">What the AI costs</p>
      <p className="mt-0.5">
        Your AI service bills you directly for what your team uses. {TYPICAL_APP_COST} Each build pauses at $3 and asks
        before going on. You can see spending and set limits in{' '}
        <a href="/settings/usage" className="text-accent-600 underline-offset-2 hover:underline dark:text-accent-400">
          Settings → Usage
        </a>
        .
      </p>
    </div>
  );
}
