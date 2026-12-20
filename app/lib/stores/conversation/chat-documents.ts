import { atom } from 'nanostores';
import { toast } from 'react-toastify';
import type { AnyPart } from '~/lib/common/messages/conversation';
import { documentBlock, documentKind, docxXmlToText, MAX_DOCUMENT_CHARS, MAX_PDF_BYTES } from '~/lib/team/documents';

/** Documents waiting under the chat box until the next message is sent. */
export interface ChatDocument {
  id: string;
  name: string;
  kind: 'text' | 'word' | 'pdf';
  text?: string;
  pdfUrl?: string;
  chars: number;
}

export const chatDocuments = atom<ChatDocument[]>([]);

const readDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

async function readDocument(file: File): Promise<ChatDocument | null> {
  const kind = documentKind(file.name);
  const id = `${file.name}:${file.size}:${file.lastModified}`;

  if (kind === 'pdf') {
    if (file.size > MAX_PDF_BYTES) {
      toast.error(`${file.name} is over 8 MB. Export the pages that matter, or paste the text.`);
      return null;
    }

    return { id, name: file.name, kind, pdfUrl: await readDataUrl(file), chars: file.size };
  }

  let text: string;

  if (kind === 'word') {
    const zipModule = await import('jszip');
    const zip = await zipModule.default.loadAsync(file);
    const xml = await zip.file('word/document.xml')?.async('string');

    if (!xml) {
      toast.error(`${file.name} could not be read as a Word document.`);
      return null;
    }

    text = docxXmlToText(xml);
  } else {
    text = await file.text();
  }

  if (!text.trim()) {
    toast.error(`${file.name} is empty.`);
    return null;
  }

  if (text.length > MAX_DOCUMENT_CHARS) {
    toast.warning(`${file.name} is long; only the first 200,000 characters are attached.`);
    text = text.slice(0, MAX_DOCUMENT_CHARS);
  }

  return { id, name: file.name, kind: kind ?? 'text', text, chars: text.length };
}

/**
 * Attaches the documents among `files` and returns the files that are not
 * documents (images), for the caller to handle as before.
 */
export async function attachDocumentFiles(files: File[]): Promise<File[]> {
  const others: File[] = [];

  for (const file of files) {
    if (!documentKind(file.name)) {
      others.push(file);
      continue;
    }

    try {
      const document = await readDocument(file);

      if (document && !chatDocuments.get().some((existing) => existing.id === document.id)) {
        chatDocuments.set([...chatDocuments.get(), document].slice(-10));
      }
    } catch {
      toast.error(`${file.name} could not be read.`);
    }
  }

  return others;
}

export function removeChatDocument(id: string) {
  chatDocuments.set(chatDocuments.get().filter((document) => document.id !== id));
}

export function clearChatDocuments() {
  chatDocuments.set([]);
}

/** Text documents as tagged blocks for the message text. */
export function documentsText(): string {
  return chatDocuments
    .get()
    .filter((document) => document.text)
    .map((document) => documentBlock(document.name, document.text as string))
    .join('');
}

/** PDFs as file parts; the model reads them directly. */
export function documentParts(): AnyPart[] {
  return chatDocuments
    .get()
    .filter((document) => document.pdfUrl)
    .map((document) => ({
      type: 'file',
      mediaType: 'application/pdf',
      filename: document.name,
      url: document.pdfUrl as string,
    })) as AnyPart[];
}

export const DOCUMENT_ACCEPT = '.md,.markdown,.mdx,.txt,.csv,.tsv,.json,.yaml,.yml,.html,.docx,.pdf';
