import { startTransition } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { HydratedRouter } from 'react-router/dom';

/*
 * Browser entry: React takes over the server-rendered document. Running it as
 * a transition keeps the page responsive to input while hydration catches up.
 * React Router's built-in entry would add <StrictMode>; Devr hydrates without it.
 */
function takeOverDocument() {
  hydrateRoot(document, <HydratedRouter />);
}

startTransition(takeOverDocument);
