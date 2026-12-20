import { useState, useRef, useEffect, memo } from 'react';
import { Markdown as MarkdownText } from './Markdown';
import { callsToApprove, isToolPart, needsApproval, openCallIds, stepIcon, timelineEntries } from './timeline-rows';
import { activityLabel } from './tool-timeline';
import { getToolDisplayState as displayState, getToolDisplayError as displayError } from './toolActivity';
import * as toolParts from '~/lib/common/messages/conversation';
import { type AnyPart } from '~/lib/common/messages/conversation';
import { isAgentPlan } from '~/lib/common/planning/agentLoop';
import { useToolAccessStore as useAccess } from '~/lib/stores/integrations/toolAccess';
import { type ToolCallAnnotation } from '~/types/context';
import { TOOL_EXECUTION_APPROVAL as VERDICT } from '~/utils/constants';

const { getToolCallId, getToolInput, getToolName, getToolOutput } = toolParts;

/*
 * The build timeline inside an assistant reply. Prose and tool rows appear in
 * the order the model produced them; reads and searches collapse into one
 * "Explored" group. Under full access, waiting calls are approved on arrival.
 */

type ReportResult = (result: { tool: string; toolCallId: string; output: unknown }) => void;

type Parts = AnyPart[];

type ToolInvocationsProps = {
  toolInvocations: Parts;
  toolCallAnnotations: readonly ToolCallAnnotation[];
  addToolResult: ReportResult;

  /** Every part of the reply, text included; falls back to the tool parts alone. */
  orderedParts?: Parts;
};

/** The agent's plan, unfolded under its row when the plan tool returned one. */
function PlanBlock({ part }: { part: AnyPart }) {
  if (getToolName(part) !== 'build_plan') {
    return null;
  }

  const plan = (getToolOutput(part) as { plan?: unknown } | undefined)?.plan;

  if (!isAgentPlan(plan)) {
    return null;
  }

  const muted = 'ml-7 mt-1 text-xs text-devr-elements-textSecondary';

  return (
    <details className={muted}>
      <summary className="cursor-pointer">Show the plan</summary>
      <p className="mt-2">{plan.goal}</p>
      <ol className="pl-4 mt-2 space-y-1 list-decimal">
        {plan.steps.map((text, n) => (
          <li key={n}>{text}</li>
        ))}
      </ol>
      <p className="font-medium mt-2">Completion criteria</p>
      <ul className="pl-4 mt-1 space-y-1 list-disc">
        {plan.criteria.map((goal) => (
          <li key={goal.id}>{goal.description}</li>
        ))}
      </ul>
    </details>
  );
}

interface StepProps {
  part: AnyPart;
  busy: boolean;
  unrestricted: boolean;
  hint?: string;
}

function Step({ part, busy, unrestricted, hint }: StepProps) {
  const failure = displayError(part);

  const label = activityLabel(getToolName(part) ?? '', getToolInput(part), getToolOutput(part), displayState(part));

  return (
    <div>
      <div className="flex items-center min-w-0 gap-2 py-0.5 text-sm">
        <span className="flex items-center justify-center shrink-0 w-4 h-4 text-devr-elements-textSecondary">
          <span className={stepIcon(part, busy)} />
        </span>
        <span title={hint} className="flex-1 min-w-0 truncate text-devr-elements-textPrimary">
          {label}
        </span>
        {needsApproval(part, unrestricted) ? (
          <span className="text-xs text-devr-elements-textTertiary shrink-0">Approval needed</span>
        ) : null}
      </div>
      {failure && <p className="ml-7 mt-1 break-words text-xs text-red-500">{failure}</p>}
      <PlanBlock part={part} />
    </div>
  );
}

/** Full access: approve each waiting call once, and remember which ones are now running. */
function useFullAccessApprovals(parts: Parts, report: ReportResult) {
  const fullAccess = useAccess((store) => store.mode === 'full-access');
  const handled = useRef<Set<string>>(new Set());
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (!fullAccess) {
      return;
    }

    for (const call of callsToApprove(parts, handled.current)) {
      handled.current.add(call.toolCallId);
      setBusy((now) => new Set(now).add(call.toolCallId));
      report({ ...call, output: VERDICT.APPROVE });
    }
  }, [fullAccess, parts, report]);

  // Once a call has its result it stops spinning.
  useEffect(() => {
    const open = openCallIds(parts);
    setBusy((now) => new Set([...now].filter((id) => open.has(id))));
  }, [parts]);

  return { fullAccess, busy };
}

function Timeline(props: ToolInvocationsProps) {
  const { toolInvocations, toolCallAnnotations } = props;
  const { fullAccess, busy } = useFullAccessApprovals(toolInvocations, props.addToolResult);

  if (!toolInvocations.some(isToolPart)) {
    return null;
  }

  const renderStep = (part: AnyPart, fallbackKey: string | number) => {
    const callId = getToolCallId(part) ?? undefined;
    const note = toolCallAnnotations.find((annotation) => annotation.toolCallId === callId);

    return (
      <Step
        key={callId ?? fallbackKey}
        part={part}
        busy={busy.has(callId ?? '')}
        unrestricted={fullAccess}
        hint={note?.toolDescription}
      />
    );
  };

  return (
    <div className="flex flex-col w-full gap-3 py-1">
      {timelineEntries(props.orderedParts ?? toolInvocations).map((entry) => {
        switch (entry.kind) {
          case 'prose':
            return (
              <div key={entry.key} className="text-sm leading-6 text-devr-elements-textPrimary">
                <MarkdownText>{entry.markdown}</MarkdownText>
              </div>
            );
          case 'step':
            return renderStep(entry.part, entry.key);
          default:
            // The folded group of reads and searches.
            return (
              <details key={entry.key} open className="text-sm">
                <summary className="list-none cursor-pointer font-medium text-devr-elements-textPrimary">
                  <span className="inline-block mr-2 text-devr-elements-textSecondary">⌄</span>
                  {entry.summary}
                </summary>
                <div className="flex flex-col gap-1 mt-2 ml-5 pl-3 border-l border-devr-elements-borderColor">
                  {entry.parts.map(renderStep)}
                </div>
              </details>
            );
        }
      })}
    </div>
  );
}

export const ToolInvocations = memo(Timeline);
