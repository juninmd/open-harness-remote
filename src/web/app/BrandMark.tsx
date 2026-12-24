/** Brand mark: terracotta tile with the terminal prompt glyph and amber orbit node. */
export function BrandMark({ className = "brand-glyph" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 64 64" fill="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="harness-brand-tile" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#c05a35" />
          <stop offset="1" stopColor="#963b20" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="15" fill="url(#harness-brand-tile)" />
      <g stroke="#fbf2e2" strokeWidth="7.75" strokeLinecap="round" strokeLinejoin="round">
        <path d="M20.625 14.125 37.625 26.875 20.625 39.625" />
        <path d="M24.5 50h18.75" />
      </g>
      <path d="M40 13.5a23 23 0 0 1 14.625 22.625" stroke="#f4bc76" strokeWidth="4.75" strokeLinecap="round" />
      <circle cx="54.625" cy="36.125" r="3.75" fill="#f4bc76" />
    </svg>
  );
}
