export function ConcourseMark({ size = 36, ink = '#fff' }: { size?: number; ink?: string }) {
  return (
    <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden="true">
      <rect width="40" height="40" rx="12" fill="currentColor" />
      <path fill={ink} d="M6 17.8L33 7 17 22.1ZM18.3 23.5L33.9 8.9 22.2 34Z" />
    </svg>
  );
}
