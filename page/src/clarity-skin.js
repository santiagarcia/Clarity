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
      notYetLive: 'Waiting for the Claude Code session to report. Nothing it says yet is confirmed.',
      liveHeader: (session, since) => `Connected to Claude Code session ${session || ''}${since ? ', started ' + since : ''}.`,
      disconnected: (since) => `Disconnected since ${since}. Nothing after this time is live.`,
      // review G4: a tab that never had a live link has no moment it was lost
      notConnected: 'Not connected. Nothing here is live.',
      reportedTitle: 'Claude reports this run. Clarity does not observe it, and it may execute commands on your machine after Claude Code asks you.',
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
  /** review G4: who stands behind a run. 'real' when the adapter observes real runs, 'reported' when a live session
   *  reports them (the bridge says runs 'reported'), else 'mock'. A live adapter may still say runs 'mock'. */
  skin.runKind = (adapter) => (!adapter ? 'mock' : adapter.runs === 'real' ? 'real' : adapter.runs === 'reported' || (adapter.live === true && adapter.runs !== 'mock') ? 'reported' : 'mock');
  /** The tag in front of a run or a decision, as HTML: nothing for real runs, REPORTED or MOCK otherwise. */
  const attr = (t) => String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  skin.runTag = (kind, mockTitle) => (kind === 'real' ? '' : kind === 'reported'
    ? `<span class="cl-tag cl-tag-reported" title="${attr(skin.words.reportedTitle)}">REPORTED</span>`
    : `<span class="cl-tag cl-tag-mock"${mockTitle ? ` title="${attr(mockTitle)}"` : ''}>MOCK</span>`);
  /** "MOCK run", "REPORTED run" or "Run". */
  skin.runWord = (kind) => (kind === 'real' ? 'Run' : kind === 'reported' ? 'REPORTED run' : 'MOCK run');
  skin.tone = (t) => (skin.tones.includes(t) ? t : 'amber');
  C.skin = skin;
})(typeof window !== 'undefined' ? window : globalThis);
