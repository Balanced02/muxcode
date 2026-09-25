import type { ElementType, ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface SectionLabelProps {
  children: ReactNode;
  /** Right-aligned action or meta ("View all", "~/Projects"). */
  action?: ReactNode;
  className?: string;
  /**
   * The label's element (`h2` in settings sections). Typed by the props it is given, so the three.js intrinsics that
   * @react-three/fiber adds to JSX (the Agents Office view) are not candidates.
   */
  as?: ElementType<{ id?: string; className?: string; children?: ReactNode }>;
  id?: string;
}

/** DESIGN §3 section label: 10.5/600 uppercase, letter-spacing 0.06em, text-3 ("CONNECTED ACCOUNTS"). */
export function SectionLabel({ children, action, className, as: Tag = 'div', id }: SectionLabelProps) {
  return (
    <div className={cn('flex min-h-5 items-center gap-2', className)}>
      <Tag id={id} className="type-section flex-1 truncate">
        {children}
      </Tag>
      {action && <div className="flex shrink-0 items-center gap-2 text-[11.5px] text-text-3">{action}</div>}
    </div>
  );
}
