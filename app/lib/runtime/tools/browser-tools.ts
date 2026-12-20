import { createToolSession } from './projectMcp';
import { projectRuntime } from '~/lib/project-runtime';
import { chatId as activeChat } from '~/lib/stores/conversation/active-chat';
import * as processObserver from '~/lib/stores/preview/dev-server';
import { workbenchStore as workbench } from '~/lib/stores/workspace/workbench';
export { COMMAND_WAIT_MS } from './projectMcp';

const session = createToolSession({
  workspace: workbench,
  chat: activeChat,
  processes: processObserver,
  runtime: () => projectRuntime,
});

export const { callProjectMcpTool, closeProjectMcpBridge, createProjectMcpBridge, startRestoredProject } = session;

if (import.meta.hot) {
  import.meta.hot.dispose(() => void session.closeProjectMcpBridge());
}
