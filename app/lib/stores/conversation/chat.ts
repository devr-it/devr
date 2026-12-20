import { map } from 'nanostores';

type ChatView = {
  /** The chat column is open beside the workbench. */
  showChat: boolean;

  /** A first message was sent, so the home screen has given way to the conversation. */
  started: boolean;

  /** The person stopped the last reply. */
  aborted: boolean;
};

export const chatStore = map<ChatView>({ showChat: true, started: false, aborted: false });

export function flagChat(flag: 'started' | 'aborted', value: boolean) {
  chatStore.setKey(flag, value);
}
