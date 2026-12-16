import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/*
 * Every relative link in the Markdown docs leads to a file and heading that exist. The public tree
 * has no app/cloud/, so a page outside it may not link into it.
 */

const root = fileURLToPath(new URL('../', import.meta.url));
const LINK = /\]\(([^)\s]+)\)|(?:href|src)="([^"]+)"/g;

const markdownIn = (folder: string) =>
  existsSync(join(root, folder))
    ? readdirSync(join(root, folder))
        .filter((name) => name.endsWith('.md'))
        .map((name) => join(root, folder, name))
    : [];

const pages = ['', 'docs', 'docs/plans', 'app/cloud/docs', '.github'].flatMap(markdownIn);

/** GitHub's anchor for each heading. */
const anchors = (file: string) =>
  new Set(
    [...readFileSync(file, 'utf8').matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) =>
      heading
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
        .replace(/\s/g, '-'),
    ),
  );

const brokenLinks = (page: string) =>
  [
    ...readFileSync(page, 'utf8')
      .replace(/```[\s\S]*?```/g, '')
      .matchAll(LINK),
  ]
    .map((match) => match[1] ?? match[2])
    .filter((link) => !/^[a-z]+:/i.test(link))
    .filter((link) => {
      const [path, anchor] = decodeURIComponent(link).split('#');
      const target = path ? join(dirname(page), path) : page;

      if (!existsSync(target)) {
        return true;
      }

      if (relative(root, target).startsWith('app/cloud') && !relative(root, page).startsWith('app/cloud')) {
        return true;
      }

      return Boolean(anchor && target.endsWith('.md') && !anchors(target).has(anchor));
    });

describe('documentation links', () => {
  it.each(pages.map((page) => [relative(root, page), page]))('%s', (_name, page) => {
    expect(brokenLinks(page)).toEqual([]);
  });
});
