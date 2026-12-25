import { useState } from 'react';

// Stored only inside this workspace view. Object identity distinguishes two
// separate edits with the same string, including after switching conversations.
type Revision = { text: string };
export function useComposer(id = 'current') {
  const [drafts, save] = useState<Record<string, Revision>>({});
  const current = drafts[id];
  const write = (text: string) => save((prev) => ({ ...prev, [id]: { text } }));
  const complete = (text = '') =>
    save((prev) => {
      if (prev[id] !== current) return prev;
      const next = { ...prev };
      if (text) next[id] = { text };
      else delete next[id];
      return next;
    });
  return { text: current?.text || '', write, complete };
}
export type Composer = ReturnType<typeof useComposer>;
