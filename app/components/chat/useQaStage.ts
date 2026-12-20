import { useEffect, useRef } from 'react';
import { getMessageText, type AnyMessage } from '~/lib/common/messages/conversation';
import { guardPreviewData } from '~/lib/runtime/edits/qaDataGuard';
import { buildTiming } from '~/lib/runtime/execution/buildTiming';
import { qaActive, qaView } from '~/lib/stores/qa';
import { workbenchStore } from '~/lib/stores/workspace/workbench';
import type { AutoFixState } from '~/lib/team/auto-fix';
import { BRIEF_DOCUMENT_NAME } from '~/lib/team/brief';
import { splitDocuments } from '~/lib/team/documents';
import { QaCycleController } from '~/lib/team/qa-cycle';
import { createFrameDriver } from '~/lib/team/qa-driver';
import {
  mergeQaPlan,
  modelQaPlanSchema,
  qaBriefFromMarkdown,
  qaFilesDigest,
  type QaCheckInput,
} from '~/lib/team/qa-plan';
import { checkWrites, DATA_NOT_PROTECTED_NOTE, runQaPlan } from '~/lib/team/qa-runner';
import type { ActionAlert } from '~/types/actions';
import { WORK_DIR } from '~/utils/constants';

/*
 * Devr's built-in software engineer: after each build turn it tests the
 * app in an invisible copy of the preview, reports in plain language, and
 * sends what failed back as automatic fixes (see app/lib/team/qa-cycle.ts).
 */

interface Props extends Record<'model' | 'providerName', string> {
  messages: AnyMessage[];
  canRun: () => boolean;
  busy: () => boolean;
  autoFix: () => AutoFixState;
  sendFix: (alert: ActionAlert, message: (attempt: number, state: AutoFixState) => string) => void;
}

const PREVIEW_WAIT_MS = 30_000;
const PLAN_TIMEOUT_MS = 30_000;

/** The product brief that came with the project's first request, if any. */
export function briefMarkdownFrom(messages: AnyMessage[]): string {
  const briefs = messages
    .filter((entry) => entry.role === 'user')
    .flatMap((entry) => splitDocuments(getMessageText(entry)).documents)
    .filter((document) => document.name === BRIEF_DOCUMENT_NAME);

  return briefs[0]?.body ?? '';
}

/** The project's text files, keyed by path inside the project folder. */
function projectFiles(): Record<string, string> {
  const prefix = `${WORK_DIR}/`;

  const textFiles = Object.entries(workbenchStore.files.get()).flatMap(([path, entry]) =>
    entry?.type === 'file' && !entry.isBinary ? [[path.replace(prefix, ''), entry.content] as const] : [],
  );

  return Object.fromEntries(textFiles);
}

/** Waits `ms`, or less if the signal aborts first; never rejects. */
function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((done) => {
    const finish = () => {
      window.clearTimeout(pending);
      done();
    };

    const pending = window.setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}

/** The lowest-port preview that is up, polled for a while after a build. */
async function previewUrl(signal: AbortSignal): Promise<string | null> {
  const giveUpAt = Date.now() + PREVIEW_WAIT_MS;

  for (; !signal.aborted && Date.now() < giveUpAt; await sleep(1000, signal)) {
    const lowest = workbenchStore.previews
      .get()
      .filter((preview) => preview.ready && preview.baseUrl)
      .reduce<{ port: number; baseUrl: string } | undefined>(
        (best, preview) => (best && best.port <= preview.port ? best : preview),
        undefined,
      );

    if (lowest) {
      return lowest.baseUrl;
    }
  }

  return null;
}

/**
 * Asks a fast model to write precise check steps for the brief and files.
 * Null on any failure or after the time limit; the caller then falls back to
 * checks derived from the brief and files alone.
 */
async function modelChecks(
  input: { brief: string; files: Record<string, string>; model: string; providerName: string },
  signal: AbortSignal,
) {
  const payload = {
    brief: input.brief.slice(0, 20_000),
    files: qaFilesDigest(input.files),
    model: input.model,
    provider: { name: input.providerName },
  };

  // Gives up on the caller's signal or after the time limit, whichever comes first.
  const limit = new AbortController();
  const quit = () => limit.abort();
  const deadline = window.setTimeout(quit, PLAN_TIMEOUT_MS);
  signal.addEventListener('abort', quit);

  try {
    const reply = await fetch('/api/qa-plan', {
      method: 'POST',
      headers: new Headers([['Content-Type', 'application/json']]),
      body: JSON.stringify(payload),
      signal: limit.signal,
    });

    const { checks } = (await reply.json()) as { checks?: unknown };
    const parsed = modelQaPlanSchema.safeParse({ checks });

    return parsed.success ? (parsed.data.checks as QaCheckInput[]) : null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(deadline);
    signal.removeEventListener('abort', quit);
  }
}

export function useQaStage(props: Props) {
  const latest = useRef(props);
  latest.current = props;

  const controller = useRef<QaCycleController>(undefined);

  if (!controller.current) {
    controller.current = new QaCycleController({
      previewUrl,
      files: projectFiles,
      canRun: () => latest.current.canRun(),
      busy: () => latest.current.busy(),
      autoFix: () => latest.current.autoFix(),
      sendFix: (alert, message) => latest.current.sendFix(alert, message),
      setView: (view) => qaView.set(view),
      setActive: (active) => qaActive.set(active),
      sleep,
      async buildPlan(signal) {
        const began = performance.now();
        const files = projectFiles();
        const brief = briefMarkdownFrom(latest.current.messages);
        const { model, providerName } = latest.current;
        const fromModel = await modelChecks({ brief, files, model, providerName }, signal);

        buildTiming.phase('qa-plan', performance.now() - began);

        return mergeQaPlan({ model: fromModel, brief: qaBriefFromMarkdown(brief), files });
      },
      async run(plan, baseUrl, options) {
        const runStartedAt = performance.now();

        /*
         * Only checks that add or change things need the app's data copied
         * first; the copy restarts the dev server, so read-only runs skip it.
         */
        const checks = options.only ? plan.checks.filter((check) => options.only!.includes(check.id)) : plan.checks;
        const guard = checks.some(checkWrites) ? await guardPreviewData(options.files) : null;

        if (guard && !guard.protected) {
          console.warn('Devr skipped the checks that change data:', guard.reason);
        }

        let driver: ReturnType<typeof createFrameDriver> | undefined;

        try {
          // The server may have restarted on another port while the data was copied.
          const url = guard ? ((await previewUrl(options.signal ?? new AbortController().signal)) ?? baseUrl) : baseUrl;
          driver = createFrameDriver(url);

          return await runQaPlan(plan, driver, {
            ...options,
            writesBlocked: guard && !guard.protected ? DATA_NOT_PROTECTED_NOTE : undefined,
          });
        } finally {
          driver?.dispose();
          buildTiming.phase('qa-run', performance.now() - runStartedAt, `checks=${plan.checks.length}`);

          // Always: whatever the checks added goes, whatever they changed comes back.
          const restored = await guard?.restore();

          if (restored && !restored.ok) {
            console.error('Devr could not put the app data back after testing:', restored.problems.join('; '));
          }
        }
      },
    });
  }

  useEffect(() => () => controller.current?.dispose(), []);

  return controller.current;
}
