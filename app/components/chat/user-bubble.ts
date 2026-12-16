import {
  getFileMediaType,
  getFileUrl,
  getMessageText,
  isFilePart,
  type AnyMessage,
  type AnyPart,
} from '~/lib/persistence/messageMigration';
import { BRIEF_DOCUMENT_NAME } from '~/lib/team/brief';
import { splitDocuments } from '~/lib/team/documents';
import { MODEL_REGEX, PROVIDER_REGEX } from '~/utils/constants';

/*
 * Turns a stored user message into what its chat bubble shows: the typed
 * text, picture thumbnails, chips for attached documents and PDFs, and an
 * optional build brief rendered as its own card underneath.
 */

type AttachedDocument = ReturnType<typeof splitDocuments>['documents'][number];

export interface AttachmentChip {
  name: string;
  detail: string;
  icon: string;
}

export interface UserBubbleModel {
  text: string;
  imageUrls: string[];
  chips: AttachmentChip[];
  brief?: AttachedDocument;
}

const ARTIFACT_BLOCK = /<devrArtifact\s[^>]*>[\s\S]*?<\/devrArtifact>/g;

/** Drops the model/provider header and any artifact markup the request carried. */
export function visibleUserText(raw: string): string {
  let text = raw.replace(MODEL_REGEX, '');
  text = text.replace(PROVIDER_REGEX, '');

  return text.replace(ARTIFACT_BLOCK, '');
}

export const characterCount = (chars: number) =>
  chars < 1000 ? `${chars} characters` : `${Math.round(chars / 1000)}k characters`;

export function userBubbleModel(content: unknown, parts: AnyPart[] | undefined): UserBubbleModel {
  const files = (parts ?? []).filter(isFilePart);

  /*
   * v4 messages carry `content`, v5+ carry `parts`; getMessageText reads
   * either, so an absent `content` never reaches the string helpers.
   */
  const raw = getMessageText({ content, parts } as AnyMessage);
  const { text, documents } = splitDocuments(visibleUserText(raw));

  const brief = documents.find((doc) => doc.name === BRIEF_DOCUMENT_NAME);
  const chips: AttachmentChip[] = [];
  const imageUrls: string[] = [];

  for (const doc of documents) {
    if (doc !== brief) {
      chips.push({ name: doc.name, detail: characterCount(doc.chars), icon: 'i-ph:file-text' });
    }
  }

  for (const file of files) {
    const type = getFileMediaType(file) ?? '';

    if (type.startsWith('image/')) {
      imageUrls.push(getFileUrl(file) ?? '');
    }
  }

  for (const file of files) {
    if (getFileMediaType(file) === 'application/pdf') {
      const name = (file as { filename?: string }).filename;
      chips.push({ name: String(name ?? 'document.pdf'), detail: 'PDF', icon: 'i-ph:file-pdf' });
    }
  }

  return { text, imageUrls, chips, brief };
}
