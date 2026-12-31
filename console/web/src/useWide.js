import { useEffect, useState } from 'react';

// The one width where the Console changes layout. styles.css uses it too.
const WIDE = '(min-width: 52rem)';

/** Whether the screen has room for the computer layout. */
export default function useWide() {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => {
    const query = window.matchMedia(WIDE);
    const update = () => setWide(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return wide;
}
