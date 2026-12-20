import { motion, AnimatePresence } from 'framer-motion';
import { useState, useMemo } from 'react';
import { type PendingApproval, approvalDetail, pendingApprovals } from './tool-approvals';
import { type AnyMessage } from '~/lib/common/messages/conversation';
import { useToolAccessStore as useAccess } from '~/lib/stores/integrations/toolAccess';
import { TOOL_EXECUTION_APPROVAL as VERDICT } from '~/utils/constants';

type AnswerSink = (answer: { tool: string; toolCallId: string; output: unknown }) => void;

interface ToolApprovalTrayProps {
  messages?: Array<AnyMessage & { id?: string }>;
  addToolOutput: AnswerSink;
}

/* Slides up from the composer and folds away again. */
const HIDDEN = { opacity: 0, y: 24, height: 0 };
const SHOWN = { opacity: 1, y: 0, height: 'auto' };

const SMALL_BUTTON = 'px-3 py-1.5 text-xs rounded-md disabled:opacity-50';

/**
 * Sits above the composer in build mode and lists the tool calls waiting for
 * the person to accept or reject. Nothing shows when tools have full access.
 */
export function ToolApprovalTray({ messages = [], addToolOutput }: ToolApprovalTrayProps) {
  const unrestricted = useAccess((store) => store.mode === 'full-access');
  const waiting = useMemo(() => pendingApprovals(messages), [messages]);
  const [sent, setSent] = useState<ReadonlySet<string>>(() => new Set());

  const decide = (request: PendingApproval, accept: boolean) => {
    if (sent.has(request.id)) {
      return;
    }

    setSent((previous) => new Set([...previous, request.id]));
    addToolOutput({ tool: request.name, toolCallId: request.id, output: accept ? VERDICT.APPROVE : VERDICT.REJECT });
  };

  const open = !unrestricted && waiting.length !== 0;

  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.section
          key="approval-tray"
          aria-label="Tool approval requests"
          initial={HIDDEN}
          animate={SHOWN}
          exit={HIDDEN}
          transition={{ duration: 0.2 }}
          className="rounded-lg overflow-hidden shadow-lg bg-devr-elements-background-depth-2 border border-devr-elements-borderColor"
        >
          <div className="text-sm text-devr-elements-textSecondary py-2 px-3">Accept these tool requests?</div>
          <ul className="divide-devr-elements-borderColor divide-y">
            {waiting.map((request) => (
              <RequestRow key={request.id} request={request} busy={sent.has(request.id)} onDecide={decide} />
            ))}
          </ul>
        </motion.section>
      ) : null}
    </AnimatePresence>
  );
}

interface RequestRowProps {
  request: PendingApproval;
  busy: boolean;
  onDecide: (request: PendingApproval, accept: boolean) => void;
}

function RequestRow({ request, busy, onDecide }: RequestRowProps) {
  const detail = approvalDetail(request.name, request.input);

  return (
    <li className="py-2 px-3 flex items-center justify-between gap-3">
      <span className="min-w-0 flex flex-col">
        <span className="text-sm text-devr-elements-textPrimary truncate">{request.name}</span>
        {detail ? <span className="text-xs text-devr-elements-textSecondary truncate">{detail}</span> : null}
      </span>
      <div className="shrink-0 flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => onDecide(request, false)}
          className={`${SMALL_BUTTON} border border-devr-elements-borderColor text-devr-elements-textSecondary hover:text-devr-elements-textPrimary`}
        >
          Reject
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onDecide(request, true)}
          className={`${SMALL_BUTTON} font-medium bg-accent-500 hover:bg-accent-600 text-onaccent`}
        >
          {busy ? 'Sending…' : 'Accept'}
        </button>
      </div>
    </li>
  );
}
