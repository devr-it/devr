import { useEffect, useState } from 'react';

/** True while the window is narrower than `breakpoint` pixels; follows window resizes. */
export default function useMediaBelow(breakpoint = 1024): boolean {
  const measure = () => window.innerWidth < breakpoint;
  const [below, setBelow] = useState(measure);

  useEffect(() => {
    const sync = () => setBelow(measure());

    sync();
    window.addEventListener('resize', sync);

    return () => window.removeEventListener('resize', sync);
  }, [breakpoint]);

  return below;
}
