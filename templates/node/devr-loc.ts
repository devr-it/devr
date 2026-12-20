/*
 * Devr visual editing (development only). Marks each JSX element with
 * where it is written, so clicking it in the preview can change the right
 * line of code: HTML elements get data-devr-loc="src/App.tsx:12:5" and
 * components get data-devr-use (it reaches the page when the component
 * passes its props on). Production builds are not touched.
 */

interface JsxName {
  type: string;
  name?: string;
  object?: JsxName;
}

interface JsxAttribute {
  type: string;
  name?: { name?: string };
}

interface OpeningElement {
  name: JsxName;
  attributes: JsxAttribute[];
  loc?: { start: { line: number; column: number } } | null;
}

interface PluginState {
  filename?: string;
  cwd?: string;
  file?: { code?: string };
}

const SKIP_COMPONENTS = new Set(['Fragment', 'StrictMode', 'Suspense', 'Profiler']);

function relativePath(state: PluginState) {
  const filename = (state.filename ?? '').replace(/\\/g, '/');
  const cwd = (state.cwd ?? '').replace(/\\/g, '/').replace(/\/$/, '');

  return cwd && filename.startsWith(`${cwd}/`) ? filename.slice(cwd.length + 1) : filename;
}

function attributeFor(name: JsxName): string | null {
  if (name.type === 'JSXIdentifier' && name.name) {
    if (/^[a-z]/.test(name.name)) {
      return 'data-devr-loc';
    }

    return SKIP_COMPONENTS.has(name.name) || name.name.endsWith('Provider') ? null : 'data-devr-use';
  }

  if (name.type === 'JSXMemberExpression') {
    const root = name.object?.type === 'JSXIdentifier' ? name.object.name : undefined;
    return root === 'React' ? null : 'data-devr-use';
  }

  return null;
}

export default function devrLoc() {
  return {
    name: 'devr-loc',
    visitor: {
      JSXOpeningElement(path: { node: OpeningElement }, state: PluginState) {
        const filename = state.filename ?? '';

        // 3D scene objects (react-three-fiber) take every prop as an object property.
        if (!filename || filename.includes('/node_modules/') || state.file?.code?.includes('@react-three/')) {
          return;
        }

        const { node } = path;
        const attribute = attributeFor(node.name);
        const start = node.loc?.start;

        if (!attribute || !start) {
          return;
        }

        if (node.attributes.some((existing) => existing.type === 'JSXAttribute' && existing.name?.name === attribute)) {
          return;
        }

        // First, so props passed on from a component instance ({...props}) take precedence.
        node.attributes.unshift({
          type: 'JSXAttribute',
          name: { type: 'JSXIdentifier', name: attribute },
          value: { type: 'StringLiteral', value: `${relativePath(state)}:${start.line}:${start.column + 1}` },
        } as JsxAttribute);
      },
    },
  };
}
