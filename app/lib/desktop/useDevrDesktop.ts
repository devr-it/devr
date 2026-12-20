import { useEffect, useState } from 'react';
import { getDesktop } from './folders';

/**
 * The desktop bridge once the page is running in the browser, or null (always
 * null during server rendering, so the first render matches the server's).
 */
export function useDevrDesktop(): DevrDesktop | null {
  const [desktop, setDesktop] = useState<DevrDesktop | null>(null);

  useEffect(() => {
    setDesktop(getDesktop());
  }, []);

  return desktop;
}
