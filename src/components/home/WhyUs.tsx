// Only LaserArt lives here: a static picture of a finished laser engraving, used by /how-it-works.

/** A laser head at rest over a stamp plate with the finished engraving (pure SVG, no motion) – in the site palette. */
export function LaserArt() {
  return (
    <div className="card p-5 shadow-soft sm:p-6">
      <svg viewBox="0 0 320 160" className="w-full" aria-hidden>
        <defs>
          <linearGradient id="beam" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#2457ff" stopOpacity=".05" />
            <stop offset="1" stopColor="#2457ff" stopOpacity=".85" />
          </linearGradient>
          <linearGradient id="plate" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#1c2a44" />
            <stop offset="1" stopColor="#0b1426" />
          </linearGradient>
        </defs>
        {/* gantry */}
        <rect x="20" y="14" width="280" height="7" rx="3.5" fill="#dfe6f2" />
        <g>
          <rect x="262" y="8" width="30" height="24" rx="6" fill="#0b1426" />
          <rect x="268" y="13" width="18" height="4" rx="2" fill="#2457ff" />
          <rect x="272" y="32" width="10" height="9" rx="2" fill="#5b6678" />
          <path d="M277 41 L272 108 L282 108 Z" fill="url(#beam)" />
          <circle cx="277" cy="108" r="11" fill="#2457ff" opacity=".2" />
          <circle cx="277" cy="108" r="4" fill="#fff" stroke="#2457ff" strokeWidth="2" />
        </g>
        {/* plate */}
        <rect x="40" y="86" width="240" height="58" rx="8" fill="url(#plate)" />
        <g>
          <rect x="50" y="94" width="220" height="42" rx="3" fill="none" stroke="#fff" strokeWidth="2.5" />
          <text x="160" y="114" textAnchor="middle" fontSize="15" fontWeight="800" fill="#fff" style={{ fontFamily: 'Heebo, Arial' }}>
            ישראל ישראלי
          </text>
          <text x="160" y="128" textAnchor="middle" fontSize="9" fill="#c7d4ff" style={{ fontFamily: 'Heebo, Arial' }}>
            עורך דין ונוטריון · מ.ר. 12345
          </text>
        </g>
      </svg>
      <p className="mt-2 text-center text-sm text-muted">הגומי נחרט ישירות מהקובץ – בלי גלופה, בלי המתנה.</p>
    </div>
  );
}
