/* Clarity render skin v0.3.0, the replaceable half of the theme layer.
 * The engine and the scenes ask the skin for anything that is a matter of look: tone names, the field colour
 * ramp, easing, glyphs and the plain words on labels. Colours themselves live in CSS variables (theme-default.css).
 * A concept is applied by replacing this file and the theme CSS. Nothing here may change behaviour or labels' meaning.
 */
(function (global) {
  'use strict';
  const C = global.Clarity;
  const skin = {
    name: 'default',
    /** Tone names used in data-tone attributes. CSS maps each to --tone and --tone-soft. */
    tones: ['teal', 'amber', 'coral', 'ink'],
    /** Manim-like smooth in and out (design A2). */
    easing: 'cubic-bezier(0.65, 0, 0.35, 1)',
    /** Sequential ramp for scalar fields, low to high, as RGB triples at stops. */
    ramp: [[0, [244, 241, 232]], [0.25, [191, 220, 213]], [0.5, [95, 163, 154]], [0.75, [233, 180, 76]], [1, [217, 104, 90]]],
    /** Glyphs that say which class a gesture is in (design B1). The words are always beside them for screen readers. */
    glyph: { local: '○', sent: '↗', gated: '▣', observed: '●', declared: '○' },
    /** Words on labels. The meaning is fixed by the engine; a skin may only rephrase. */
    words: {
      mockHeader: 'MOCK adapter. Scripted replies, not a Claude session. No real computation runs.',
      liveHeader: (session, since) => `Connected to Claude Code session ${session || ''}${since ? ', started ' + since : ''}.`,
      disconnected: (since) => `Disconnected since ${since}. Nothing after this time is live.`,
      replaying: 'Reconnecting. Run and decision state unknown until the bridge reports.',
      local: 'local, nothing is sent', sent: 'sent to Claude', gated: 'needs your approval'
    }
  };
  function rampAt(t) {
    t = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
    const R = skin.ramp;
    for (let i = 1; i < R.length; i++) if (t <= R[i][0]) {
      const [t0, a] = R[i - 1], [t1, b] = R[i]; const u = (t - t0) / (t1 - t0 || 1);
      return `rgb(${a.map((c, j) => Math.round(c + u * (b[j] - c))).join(',')})`;
    }
    const last = R[R.length - 1][1]; return `rgb(${last.join(',')})`;
  }
  skin.rampAt = rampAt;
  skin.tone = (t) => (skin.tones.includes(t) ? t : 'amber');
  C.skin = skin;
})(typeof window !== 'undefined' ? window : globalThis);
