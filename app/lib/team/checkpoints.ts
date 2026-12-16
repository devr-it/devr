import type { UIMessage } from 'ai';
import { getMessageText } from '~/lib/persistence/messageMigration';

/*
 * A checkpoint is an assistant message that changed the project: it wrote files
 * through an artifact or through the agent's file tools. The chat already keeps a
 * file snapshot per such message (rewind); Devr numbers them and, when the
 * project has an app, also keeps its Dev data (see .server/team/checkpoints.ts).
 */

const WRITE_TOOLS = /^tool-project_(write_file|patch_file|replace_lines|delete_path|create_directory)$/;

export interface CheckpointInfo {
  number: number;
  latest: boolean;
}

export function changesProject(message: UIMessage): boolean {
  if (message.role !== 'assistant') {
    return false;
  }

  if (getMessageText(message).includes('<devrArtifact')) {
    return true;
  }

  return (message.parts ?? []).some((part) => WRITE_TOOLS.test((part as { type?: string }).type ?? ''));
}

/** Checkpoint number per message id, in chat order; the last one is the current state. */
export function numberCheckpoints(messages: UIMessage[]): Map<string, CheckpointInfo> {
  const ids = messages.filter(changesProject).map((message) => message.id);

  return new Map(ids.map((id, index) => [id, { number: index + 1, latest: index === ids.length - 1 }]));
}
