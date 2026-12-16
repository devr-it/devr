/*
 * Vite (through @react-router/dev) serves this id as the compiled server routes.
 * Typing it loosely lets tsc check workers/app.ts before any build has run;
 * the Worker entry casts it to React Router's ServerBuild.
 */
declare module 'virtual:react-router/server-build' {
  const routes: unknown;
  export default routes;
}
