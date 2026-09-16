import { cn } from '../../lib/cn';

export interface SpinnerProps {
  /** Pixel size. Default 14 (tool rows, buttons). */
  size?: number;
  className?: string;
  /** Accessible label; omit when the surrounding text already says what is loading. */
  label?: string;
}

/** Small ring spinner in currentColor (DESIGN §7: tool rows show a small spinner while running). */
export function Spinner({ size = 14, className, label }: SpinnerProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={cn('shrink-0 animate-spin', className)}
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity="0.22" strokeWidth="2" />
      <path d="M14 8a6 6 0 0 0-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
