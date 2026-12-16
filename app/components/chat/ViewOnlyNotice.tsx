/** Takes the composer's place for someone the project was shared with to view only. */
export function ViewOnlyNotice({ ownerName }: { ownerName?: string }) {
  const who = ownerName?.trim() || 'the owner';

  return (
    <div
      role="status"
      className="flex items-center gap-2.5 rounded-2xl border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-4 py-3 text-sm text-devr-elements-textSecondary"
    >
      <span aria-hidden="true" className="i-ph:eye text-base shrink-0" />
      <span>
        <span className="font-medium text-devr-elements-textPrimary">View only</span> — ask {who} for edit access.
      </span>
    </div>
  );
}
