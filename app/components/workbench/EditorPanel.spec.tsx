import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorPanel } from './EditorPanel';
import { rememberAccess, showAccessFor, type ProjectAccess } from '~/lib/stores/collab';

vi.mock('~/components/editor/codemirror/CodeMirrorEditor', () => ({
  CodeMirrorEditor: (props: { editable?: boolean; onSave?: () => void }) => (
    <p>{`${props.editable ? 'editable' : 'read-only'} ${props.onSave ? 'saves' : 'never saves'}`}</p>
  ),
}));
vi.mock('./FileTree', () => ({ FileTree: () => null }));
vi.mock('./FileBreadcrumb', () => ({ FileBreadcrumb: () => null }));
vi.mock('./Search', () => ({ Search: () => null }));
vi.mock('./LockManager', () => ({ LockManager: () => null }));

const path = '/home/project/a.ts';

function open(access: ProjectAccess) {
  rememberAccess({ chatId: 'p1', access });
  showAccessFor('p1');

  render(
    <EditorPanel
      files={{ [path]: { type: 'file', content: 'a', isBinary: false } }}
      unsavedFiles={new Set([path])}
      editorDocument={{ filePath: path, value: 'b', isBinary: false }}
      selectedFile={path}
      onFileSave={vi.fn()}
    />,
  );
}

describe('EditorPanel', () => {
  afterEach(() => showAccessFor(undefined));

  it('is read-only for a viewer, with nothing to save or lock', () => {
    open('view');
    expect(screen.getByText('read-only never saves')).toBeTruthy();
    expect(screen.queryByText('Save')).toBeNull();
    expect(screen.queryByText('Locks')).toBeNull();
  });

  it('can be edited and saved by an editor', () => {
    open('edit');
    expect(screen.getByText('editable saves')).toBeTruthy();
    expect(screen.getByText('Save')).toBeTruthy();
    expect(screen.getByText('Locks')).toBeTruthy();
  });
});
