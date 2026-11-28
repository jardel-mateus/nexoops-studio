/**
 * Nexo Studio mark: a chat bubble (conversations) with an "N" drawn as a
 * network of connected nodes (Nexo = connection, many accounts linked).
 * The tile uses the current accent color, so it follows the user's theme.
 */
export function NexoMark({ size = 36, title = "Nexo Studio" }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" role="img" aria-label={title} className="nexo-mark">
      <defs>
        <linearGradient id="nexo-mark-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--studio-accent, #179864)" />
          <stop offset="1" stopColor="color-mix(in srgb, var(--studio-accent, #179864) 55%, #0b3d2c)" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill="url(#nexo-mark-bg)" />
      {/* Chat bubble with a tail at the bottom left. */}
      <path d="M10 7h12a5 5 0 0 1 5 5v6.5a5 5 0 0 1-5 5h-7.2l-4.6 3.6a.6.6 0 0 1-1-.5v-3.1A5 5 0 0 1 5 18.5V12a5 5 0 0 1 5-5Z" fill="#fff" />
      {/* "N" as connected nodes. */}
      <path d="M11.6 19.2v-7.4l8.8 7.4v-7.4" fill="none" stroke="var(--studio-accent, #179864)" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="11.6" cy="11.8" r="1.75" fill="var(--studio-accent, #179864)" />
      <circle cx="11.6" cy="19.2" r="1.75" fill="var(--studio-accent, #179864)" />
      <circle cx="20.4" cy="11.8" r="1.75" fill="var(--studio-accent, #179864)" />
      <circle cx="20.4" cy="19.2" r="1.75" fill="var(--studio-accent, #179864)" />
    </svg>
  );
}
