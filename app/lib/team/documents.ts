import { getMessageText, type AnyMessage } from '~/lib/common/messages/conversation';

/*
 * Documents in chat (a PRD, a brief, notes) and conversations out as markdown.
 * Text documents travel inside the message as a tagged block, so they stay in
 * the chat history and reach the model on later turns; PDFs go as file parts.
 */

export const DOCUMENT_TAG = 'devr-document';
export const MAX_DOCUMENT_CHARS = 200_000;
export const MAX_PDF_BYTES = 8 * 1024 * 1024;

export type DocumentKind = 'text' | 'word' | 'pdf';

export function documentKind(fileName: string): DocumentKind | null {
  const name = fileName.toLowerCase();

  if (/\.(md|markdown|mdx|txt|csv|tsv|json|ya?ml|html?)$/.test(name)) {
    return 'text';
  }

  if (name.endsWith('.docx')) {
    return 'word';
  }

  if (name.endsWith('.pdf')) {
    return 'pdf';
  }

  return null;
}

const safeName = (name: string) => name.replace(/["<>\n\r]/g, '').slice(0, 120) || 'document';

export function documentBlock(name: string, text: string): string {
  // A closing tag inside the document would end the block early.
  const body = text.replaceAll(`</${DOCUMENT_TAG}>`, `</ ${DOCUMENT_TAG}>`).trim();

  return `\n\n<${DOCUMENT_TAG} name="${safeName(name)}">\n${body}\n</${DOCUMENT_TAG}>`;
}

const BLOCK = new RegExp(`\\n*<${DOCUMENT_TAG} name="([^"]*)">\\n?([\\s\\S]*?)\\n?</${DOCUMENT_TAG}>`, 'g');

/** The message without its document blocks, plus what was attached. */
type AttachedDocument = { name: string; chars: number; title: string; body: string };

export function splitDocuments(text: string): { text: string; documents: AttachedDocument[] } {
  const documents: AttachedDocument[] = [];

  const rest = text.replace(BLOCK, (_match, name: string, body: string) => {
    documents.push({ name, chars: body.length, title: documentTitle(name, body), body });
    return '';
  });

  // Untouched when nothing was attached, so ordinary messages render exactly as typed.
  return { text: documents.length > 0 ? rest.trim() : text, documents };
}

/** The document's first heading or line, else its file name without the extension. */
export function documentTitle(name: string, body: string): string {
  const heading =
    body.match(/^#{1,3}\s+(.+)$/m)?.[1] ??
    body
      .split('\n')
      .find((line) => line.trim())
      ?.trim() ??
    '';

  const title = heading.replace(/[*_`]/g, '').trim();

  return (title.length >= 3 && title.length <= 80 ? title : name.replace(/\.[a-z0-9]+$/i, '')).slice(0, 80);
}

/** A project title for a first message: what was typed, or the attached document's title. */
export function titleFromMessage(text: string): string {
  const { text: typed, documents } = splitDocuments(text);

  return documents.length > 0 && (!typed || typed === DOCUMENT_ONLY_REQUEST) ? documents[0].title : typed;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Plain text from a Word document's word/document.xml: paragraphs, tabs, line breaks. */
export function docxXmlToText(xml: string): string {
  return xml
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(amp|lt|gt|quot|apos);/g, (_match, entity: string) => ENTITIES[entity])
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const ARTIFACT = /<devrArtifact\b[^>]*>([\s\S]*?)<\/devrArtifact>/g;
const FILE_ACTION = /<devrAction\b[^>]*type="file"[^>]*filePath="([^"]+)"/g;
const META = /^\[Model: .*?\]\n\n|\[Provider: .*?\]\n\n/g;

type ExportMessage = AnyMessage & { role: string; metadata?: { flags?: string[] } };

function filesTouched(message: ExportMessage): string[] {
  const files = new Set<string>();

  for (const part of (message.parts ?? []) as { type?: string; input?: { path?: string; filePath?: string } }[]) {
    const path = part?.type?.startsWith('tool-') ? (part.input?.path ?? part.input?.filePath) : undefined;

    if (path) {
      files.add(path);
    }
  }

  for (const [, artifact] of getMessageText(message).matchAll(ARTIFACT)) {
    for (const [, path] of artifact.matchAll(FILE_ACTION)) {
      files.add(path);
    }
  }

  return [...files].map((path) => path.replace(/^\/home\/project\//, ''));
}

/** A readable markdown copy of a conversation: what people asked, what Devr answered and changed. */
export function chatToMarkdown(options: {
  title: string;
  messages: ExportMessage[];
  memory?: string | null;
  exportedAt?: Date;
}): string {
  const lines = [`# ${options.title || 'Devr project'}`, ''];
  const when = (options.exportedAt ?? new Date()).toISOString().slice(0, 10);
  lines.push(`_Exported from Devr on ${when}._`, '');

  if (options.memory?.trim()) {
    lines.push('## Project memory', '', options.memory.trim().replace(/^# /gm, '### '), '');
  }

  lines.push('## Conversation', '');

  for (const message of options.messages) {
    const flags = message.metadata?.flags ?? [];

    if (flags.includes('hidden') || (message.role !== 'user' && message.role !== 'assistant')) {
      continue;
    }

    const raw = getMessageText(message).replace(META, '');
    const { text, documents } = splitDocuments(raw);

    const body = text
      .replace(ARTIFACT, '')
      .replace(/<div class="__devrSelectedElement__"[^>]*><\/div>/g, '')
      .trim();

    const files = message.role === 'assistant' ? filesTouched(message) : [];

    if (!body && documents.length === 0 && files.length === 0) {
      continue;
    }

    lines.push(`### ${message.role === 'user' ? 'You' : 'Devr'}`, '');

    if (body) {
      lines.push(body, '');
    }

    for (const document of documents) {
      lines.push(`> Attached: ${document.name}`, '');
    }

    if (files.length > 0) {
      lines.push(`Changed: ${files.map((file) => `\`${file}\``).join(', ')}`, '');
    }
  }

  return `${lines.join('\n').trim()}\n`;
}

/** Sent when someone attaches a document and presses send without typing. */
export const DOCUMENT_ONLY_REQUEST = 'Build the app described in the attached document.';
