import * as RadixTooltip from '@radix-ui/react-tooltip';
import { createContext, useContext, type ReactElement, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

const HasProvider = createContext(false);

/** Mount once at the app root (App.tsx). Tooltips rendered without it (isolated tests, stories) get their own provider. */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <HasProvider.Provider value>
      <RadixTooltip.Provider delayDuration={450} skipDelayDuration={200}>
        {children}
      </RadixTooltip.Provider>
    </HasProvider.Provider>
  );
}

export interface TooltipProps {
  content: ReactNode;
  /** Optional shortcut glyph shown after the text ("⌘J"). */
  shortcut?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  /** Must be a single element that accepts a ref (buttons, links). */
  children: ReactElement;
  disabled?: boolean;
}

export function Tooltip({ content, shortcut, side = 'bottom', align = 'center', children, disabled }: TooltipProps) {
  const hasProvider = useContext(HasProvider);
  if (disabled || (!content && !shortcut)) return children;
  const tip = (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          className={cn(
            'no-drag z-[95] flex max-w-[280px] items-center gap-2 rounded-chip border border-border-strong bg-elevated px-2 py-1',
            'text-[11.5px] leading-snug font-medium text-text shadow-popover',
            'data-[state=delayed-open]:animate-fade-in data-[state=instant-open]:animate-fade-in data-[state=closed]:animate-fade-out',
          )}
        >
          <span>{content}</span>
          {shortcut && <span className="font-mono text-[10.5px] text-text-3">{shortcut}</span>}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
  return hasProvider ? tip : <TooltipProvider>{tip}</TooltipProvider>;
}
