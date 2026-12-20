/*
 * Results of the in-preview app tester (public/inspector-script.js): pages
 * visited, buttons clicked, forms tried, and the problems it saw.
 */

export interface AppTestPage {
  path: string;
  title: string;
  clicks: number;
  form: boolean;
  blank: boolean;
}

export interface AppTestProblem {
  kind: 'error' | 'console' | 'request' | 'blank';
  message: string;
  path: string;
}

export interface AppTestResult {
  pages: AppTestPage[];
  clicks: number;
  forms: number;
  problems: AppTestProblem[];
}

export type AppTestState =
  | { status: 'idle' }
  | { status: 'running'; pages: number; startedAt: number }
  | { status: 'passed' | 'failed'; result: AppTestResult; finishedAt: number }
  | { status: 'unavailable'; reason: string };

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

const KIND_LABEL: Record<AppTestProblem['kind'], string> = {
  error: 'Error',
  console: 'Console error',
  request: 'Failed request',
  blank: 'Blank page',
};

export function isAppTestResult(value: unknown): value is AppTestResult {
  const data = value as AppTestResult | null;
  return Boolean(data && Array.isArray(data.pages) && Array.isArray(data.problems) && typeof data.clicks === 'number');
}

export function summarizeAppTest(result: AppTestResult) {
  const covered = `${plural(result.pages.length, 'page')}, ${plural(result.clicks, 'click')}${
    result.forms ? `, ${plural(result.forms, 'form')}` : ''
  }`;

  if (result.problems.length === 0) {
    return { passed: true, detail: `Tested ${covered}: no problems` };
  }

  const first = result.problems[0];

  return {
    passed: false,
    detail: `${plural(result.problems.length, 'problem')} found (${covered}): ${first.message}`,
  };
}

/** The alert the chat shows (and Auto-accept fixes) when the test finds problems. */
export function appTestAlert(result: AppTestResult) {
  const lines = result.problems.map(
    (problem) => `- ${KIND_LABEL[problem.kind]} on ${problem.path}: ${problem.message}`,
  );

  const pages = result.pages.map((page) => `${page.path}${page.title ? ` (${page.title})` : ''}`).join(', ');

  return {
    type: 'preview' as const,
    source: 'preview' as const,
    title: 'The app test found problems',
    description: `${result.problems.length === 1 ? 'One problem' : `${result.problems.length} problems`} while clicking through the app`,
    content: `Devr clicked through the app (pages: ${pages}).\n\nProblems:\n${lines.join('\n')}`,
  };
}
