import { LOGO_COMPACT, LOGO_FULL } from './logo-paths';

/** Rendered height in px per variant and size; width follows the artwork's aspect ratio. */
const HEIGHT = {
  compact: { sm: 24, md: 30, lg: 36 },
  // sm is the phone header and the mobile menu, md the desktop header, lg the footer and the admin login.
  full: { sm: 31, md: 37, lg: 47 },
} as const;

/**
 * The stamp2go wordmark, set in IBM Plex Sans Hebrew. "compact" is the one-line "stamp2go" (admin, editor).
 * "full" is two lines that share one big 2: "stamp 2 go" on top and the Hebrew "חותמות תוך 2 דקות" below it,
 * the Hebrew set larger than the English.
 * The shapes are fixed SVG paths generated from the font files, so the logo never depends on webfont loading.
 * To change it, edit scripts/generate-logo.mjs and run `node scripts/generate-logo.mjs` (rewrites logo-paths.ts
 * and the SVGs in public/).
 */
export function Logo({ className = '', size = 'md', variant = 'compact' }: { className?: string; size?: 'sm' | 'md' | 'lg'; variant?: 'compact' | 'full' }) {
  const logo = variant === 'full' ? LOGO_FULL : LOGO_COMPACT;
  const height = HEIGHT[variant][size];
  const width = Math.round(((height * logo.width) / logo.height) * 100) / 100;
  return (
    <svg viewBox={logo.viewBox} width={width} height={height} role="img" aria-label="stamp2go – חותמות תוך 2 דקות" className={`block shrink-0 ${className}`}>
      {logo.paths.map((p, i) => (
        <path key={i} d={p.d} fill={p.fill} />
      ))}
    </svg>
  );
}
