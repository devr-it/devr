import { useStore } from '@nanostores/react';
import { Content, Portal, Root, Trigger } from '@radix-ui/react-popover';
import { useEffect, useState } from 'react';
import { toast } from 'react-toastify';

import { useCanEdit } from '~/lib/hooks/useCanEdit';
import { chatId } from '~/lib/persistence/history/useChatHistory';
import { APP_CATEGORIES } from '~/lib/team/brief';
import type { AppListing } from '~/lib/team/viral';
import { userMessage } from '~/utils/userMessage';

/*
 * Share: a read-only link to the app's Dev version that unfurls with a card in
 * Slack, X or LinkedIn, plus (for the owner) whether others may remix the app
 * and how its remix page describes it.
 */

type ShareReply = { listing?: AppListing | null; error?: string };

/** The listing from a share API reply, or the server's message as an error. */
async function listingFrom(reply: Response): Promise<AppListing | null> {
  const parsed = (await reply.json().catch(() => null)) as ShareReply | null;

  if (reply.ok) {
    return parsed?.listing ?? null;
  }

  throw new Error(parsed?.error || 'Something went wrong. Try again.');
}

const shareApi = {
  read: (project: string) => fetch(`/api/share?project=${encodeURIComponent(project)}`).then(listingFrom),
  write: (change: Record<string, unknown>) =>
    fetch('/api/share', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(change),
    }).then(listingFrom),
};

export function ShareButton() {
  const projectId = useStore(chatId);
  const canEdit = useCanEdit();
  const [isOpen, setIsOpen] = useState(false);

  // undefined until the first read finishes; null when the app has no listing yet.
  const [listing, setListing] = useState<AppListing | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState('');
  const [copied, setCopied] = useState<string | null>(null);

  // Refresh the listing each time the panel opens. For someone who may only view, read it first: is there a link at all?
  useEffect(() => {
    if ((!isOpen && canEdit) || !projectId) {
      return;
    }

    shareApi.read(projectId).then(
      (fresh) => {
        setListing(fresh);
        setSummary(fresh?.summary ?? '');
      },
      () => setListing(null),
    );
  }, [isOpen, projectId, canEdit]);

  // They can copy a link someone made, but not make one.
  if (!projectId || (!canEdit && !(listing?.hasDev && listing.shareToken))) {
    return null;
  }

  const run = async (body: Record<string, unknown>, done?: string) => {
    setBusy(true);

    try {
      setListing(await shareApi.write({ ...body, project: projectId }));

      if (done) {
        toast.success(done);
      }
    } catch (error) {
      toast.error(userMessage(error, 'Something went wrong.'));
    } finally {
      setBusy(false);
    }
  };

  const shareUrl = listing?.shareToken ? `${window.location.origin}/share/${listing.shareToken}` : null;
  const remixUrl = listing?.remixable ? `${window.location.origin}/remix/${listing.slug}` : null;

  const copy = (value: string, key: string) => {
    void navigator.clipboard.writeText(value).then(
      () => {
        setCopied(key);
        setTimeout(() => setCopied(null), 1500);
      },
      () => toast.error('Couldn’t copy. Select the link and copy it yourself.'),
    );
  };

  return (
    <Root open={isOpen} onOpenChange={setIsOpen}>
      <Trigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1.5 h-8 rounded-full border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-3 text-[13px] font-medium text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2 transition-colors"
        >
          <span className="i-ph:share-network text-base" aria-hidden="true" />
          Share
        </button>
      </Trigger>
      <Portal>
        <Content
          align="end"
          sideOffset={8}
          className="z-max w-[360px] rounded-[18px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-4 shadow-[var(--studio-shadow-lg)]"
        >
          <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-devr-elements-textPrimary">Share</h3>

          {listing === undefined ? (
            <p className="mt-3 text-[13px] text-devr-elements-textTertiary">Loading…</p>
          ) : !listing || !listing.hasDev ? (
            <p className="mt-2 text-[13px] text-devr-elements-textSecondary">
              Publish the app to Dev first (Publish, top right). Then you can share a link to it here.
            </p>
          ) : (
            <>
              <section aria-labelledby="share-link-heading" className="mt-2">
                <h4 id="share-link-heading" className="sr-only">
                  Share link
                </h4>
                <p className="text-[12.5px] text-devr-elements-textSecondary">
                  A link to the Dev version that shows a preview card in Slack, X or LinkedIn. It doesn’t give access to
                  the project.
                </p>
                {shareUrl ? (
                  <div className="mt-2 flex items-center gap-1.5">
                    <input
                      readOnly
                      value={shareUrl}
                      aria-label="Share link"
                      onFocus={(event) => event.currentTarget.select()}
                      className="h-9 min-w-0 flex-1 rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-2.5 text-[12.5px] text-devr-elements-textPrimary"
                    />
                    <button
                      type="button"
                      onClick={() => copy(shareUrl, 'share')}
                      className="inline-flex h-9 items-center gap-1 rounded-[10px] bg-accent-500 px-3 text-[12.5px] font-medium text-onaccent hover:bg-accent-600"
                    >
                      <span className={copied === 'share' ? 'i-ph:check' : 'i-ph:copy'} aria-hidden="true" />
                      {copied === 'share' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                ) : null}
                {listing.canShare ? (
                  <div className="mt-2 flex items-center gap-3 text-[12px]">
                    {shareUrl ? (
                      <>
                        <a
                          href={shareUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-devr-elements-textSecondary hover:underline"
                        >
                          Open
                        </a>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void run({ op: 'unshare' }, 'The old link no longer works.')}
                          className="bg-transparent text-devr-elements-textSecondary hover:text-red-600"
                        >
                          Stop sharing
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void run({ op: 'share' })}
                        className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-[10px] bg-accent-500 px-3 text-[13px] font-medium text-onaccent hover:bg-accent-600 disabled:opacity-60"
                      >
                        <span className="i-ph:link" aria-hidden="true" /> Create share link
                      </button>
                    )}
                  </div>
                ) : !shareUrl ? (
                  <p className="mt-2 text-[12px] text-devr-elements-textTertiary">
                    Ask someone who can edit this project to create a link.
                  </p>
                ) : null}
              </section>

              {listing.canManage ? (
                <section
                  aria-labelledby="remix-heading"
                  className="mt-4 border-t border-devr-elements-borderColor pt-3"
                >
                  <h4 id="remix-heading" className="text-[13px] font-semibold text-devr-elements-textPrimary">
                    Remix
                  </h4>
                  <label className="mt-2 flex items-start gap-2.5 text-[12.5px] text-devr-elements-textSecondary">
                    <input
                      type="checkbox"
                      checked={listing.remixable}
                      disabled={busy}
                      onChange={(event) => void run({ op: 'listing', remixable: event.target.checked })}
                      className="mt-0.5 h-4 w-4 accent-[rgb(var(--sy-accent-500))]"
                    />
                    <span>
                      <span className="block font-medium text-devr-elements-textPrimary">Remixable</span>
                      Anyone signed in to this Devr can start their own copy of the code. Data, users and secrets are
                      never copied; you’re named as the original.
                    </span>
                  </label>
                  {remixUrl ? (
                    <div className="mt-2 flex items-center gap-2 text-[12px]">
                      <a
                        href={remixUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="truncate text-accent-600 hover:underline dark:text-accent-400"
                      >
                        {remixUrl.replace(/^https?:\/\//, '')}
                      </a>
                      <button
                        type="button"
                        onClick={() => copy(remixUrl, 'remix')}
                        aria-label="Copy remix link"
                        className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-transparent text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-2"
                      >
                        <span className={copied === 'remix' ? 'i-ph:check' : 'i-ph:copy'} aria-hidden="true" />
                      </button>
                    </div>
                  ) : null}

                  <div className="mt-3 grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-2 text-[12px]">
                    <label htmlFor="share-category" className="text-devr-elements-textSecondary">
                      Category
                    </label>
                    <select
                      id="share-category"
                      value={listing.category}
                      disabled={busy}
                      onChange={(event) => void run({ op: 'listing', category: event.target.value })}
                      className="h-8 rounded-[8px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-2 text-[12.5px] text-devr-elements-textPrimary"
                    >
                      {APP_CATEGORIES.map((category) => (
                        <option key={category} value={category}>
                          {category}
                        </option>
                      ))}
                    </select>
                    <label htmlFor="share-summary" className="text-devr-elements-textSecondary">
                      Summary
                    </label>
                    <input
                      id="share-summary"
                      value={summary}
                      maxLength={280}
                      placeholder={listing.briefSummary || 'One line about what it does'}
                      onChange={(event) => setSummary(event.target.value)}
                      onBlur={() => {
                        if (summary !== listing.summary) {
                          void run({ op: 'listing', summary });
                        }
                      }}
                      className="h-8 min-w-0 rounded-[8px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-2 text-[12.5px] text-devr-elements-textPrimary"
                    />
                  </div>
                </section>
              ) : null}
            </>
          )}
        </Content>
      </Portal>
    </Root>
  );
}
