import type { ReactNode } from 'react';
import type { Tone } from '../../lib/format';

export function Tag({ tone, children }: { tone: Tone; children: ReactNode }): JSX.Element {
  return <span className={`tag tone-${tone}`}>{children}</span>;
}
