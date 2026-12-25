import { useEffect, useState } from 'react';

// Expire a notice even if there is no subsequent push or user interaction.
export function useActiveNotices<T extends { expires: string }>(items?: T[]) {
  const [, refresh] = useState(0);
  const now = Date.now();
  const active = (items || []).filter((x) => Date.parse(x.expires) > now);
  const deadline = Math.min(...active.map((x) => Date.parse(x.expires)));
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    const timer = setTimeout(
      () => refresh((n) => n + 1),
      Math.min(Math.max(0, deadline - Date.now() + 5), 2147483647)
    );
    return () => clearTimeout(timer);
  }, [deadline]);
  return active;
}
