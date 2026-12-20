// Minimal types for @babel/core, used by the visual editor's loc-plugin test.
declare module '@babel/core' {
  export function transformSync(code: string, options?: Record<string, unknown>): { code?: string | null } | null;
}
