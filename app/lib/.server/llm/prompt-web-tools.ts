interface ResearchTools {
  /** Browser Use Cloud tools left after connector and action filtering. */
  browserUseToolNames: string[];

  /** Built-in web search/fetch tools left after filtering. */
  webToolNames: string[];
}

const OPENING = [
  'Use the enabled research tools whenever the user asks for a search, current information or page research,',
  'and whenever web evidence would help you answer or build accurately.',
  'Research can happen at any stage in Build or Discuss mode.',
  'Let the results shape your next steps and cite useful source URLs.',
  'Only say you searched or visited a page once a tool result confirms it.',
].join(' ');

const browserUseLines = (names: string[]) => [
  `Browser Use Cloud is enabled. Its available tools are: ${names.join(', ')}. ` +
    'Use them for public web searches, opening URLs and interacting with pages. ' +
    'Follow their descriptions to create or reuse a browser session, run the task and fetch its results. ' +
    'When the user asks for Browser Use, pick these tools.',
  'Browser tasks may run asynchronously. Keep using the returned session ID with the status and result tools ' +
    'until the task finishes, then use its output. Check progress on that same session; ' +
    'never start duplicate tasks just to poll. A task that is still running is not a finished search.',
  'If a tool reports insufficient balance, invalid credentials or an account limit, stop retrying and explain the error. ' +
    'Public research needs no stored authentication profile. A relevant completed session may be reused, ' +
    'but say clearly that its results come from an earlier search.',
];

/** The research block of the system prompt, describing only the tools this request really has. */
export function getWebResearchInstructions({ browserUseToolNames, webToolNames }: ResearchTools): string {
  const hasBrowser = browserUseToolNames.length > 0;
  const hasSearch = webToolNames.length > 0;
  const body: string[] = [OPENING];

  if (hasBrowser) {
    body.push(...browserUseLines(browserUseToolNames));
  }

  if (hasSearch) {
    body.push(`Built-in Web Search is enabled. Its available tools are: ${webToolNames.join(', ')}.`);
  } else {
    body.push('Built-in Web Search is disabled or unavailable. Do not call its tools.');

    if (hasBrowser) {
      body.push(
        'Do web research with Browser Use Cloud, ordinary searches and page reading included; ' +
          'no special wording from the user is needed.',
      );
    }
  }

  if (!hasBrowser && !hasSearch) {
    body.push(
      'No web research tools are available. If the request needs live web information, explain that limitation.',
    );
  }

  body.push(
    'For an information lookup, reply with the findings. ' +
      'Create or change project files when the user asks for a build or a code change.',
  );

  return ['<web_research_tools>', ...body, '</web_research_tools>'].join('\n');
}
