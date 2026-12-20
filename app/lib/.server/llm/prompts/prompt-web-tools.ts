type ResearchTools = { browserUseToolNames: string[]; webToolNames: string[] };

export function getWebResearchInstructions({ browserUseToolNames, webToolNames }: ResearchTools) {
  const sources = new Set(webToolNames);
  const browser = new Set(browserUseToolNames);

  const lines = [
    '<web_research_tools>',
    'You may look things up whenever it helps, while building or just talking: recent facts, an address the person gave you, or details the app has to get right. Name the pages you relied on, and claim a search or a visit only when a tool result shows it.',
  ];

  if (browser.size) {
    lines.push(
      `Browser Use Cloud is connected. Tools: ${Array.from(browser).join(', ')}.`,
      'Use it when the person asks for it or a page has to be clicked through. Keep related work in one session, and follow a task by its session id until it ends; starting it again is not a way to check on it.',
      'An unfinished task proves nothing. Say so when you lean on earlier results. Public pages never need a saved sign-in. If the account, its key or its balance is the problem, stop and say that.',
    );
  }

  if (sources.size) {
    lines.push(`Web search is on. Tools: ${Array.from(sources).join(', ')}.`);
  } else {
    lines.push('Web search is off, so its tools cannot be called.');
    lines.push(
      browser.size
        ? 'Search and read pages through Browser Use Cloud instead; the person does not have to ask for it by name.'
        : 'Nothing here can reach the web. Say so when an answer depends on current facts.',
    );
  }

  lines.push(
    'A question gets an answer, not an edit: change the project only when a change was asked for.',
    '</web_research_tools>',
  );

  return lines.join('\n');
}
