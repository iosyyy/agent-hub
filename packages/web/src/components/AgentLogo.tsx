/**
 * The agent vendors' marks as inline SVG (no image files): traced with potrace from the Claude and ChatGPT app icons
 * installed on this Mac, drawn in a circle; Gemini's four-point spark is drawn by hand in its blue-to-violet gradient.
 * Vendors without a mark fall back to initials where this is used.
 */
import { useId } from 'react';

import type { AgentVendor } from '@/lib/board';

type Mark = {
  box: number;
  bg: string;
  fg: string;
  transform: string;
  paths: string[];
  /** fg is painted with this left-to-right gradient instead (stops: colours, evenly spaced). */
  gradient?: string[];
};

const MARKS: Partial<Record<AgentVendor, Mark>> = {
  claude: {
    box: 168,
    bg: '#d97757',
    fg: '#ffffff',
    transform: 'translate(0.000000,168.000000) scale(0.100000,-0.100000)',
    paths: [
      'M435 1555 c-37 -50 -32 -66 101 -300 63 -110 114 -205 114 -212 0 -12 -84 47 -284 199 -66 51 -96 68 -120 68 -43 -1 -70 -39 -61 -86 7 -40 49 -74 313 -249 89 -59 162 -113 162 -118 0 -6 -22 -7 -56 -3 -31 3 -157 13 -280 22 -266 18 -296 12 -241 -51 23 -26 128 -36 496 -48 41 -1 76 -6 78 -12 1 -5 -57 -43 -130 -84 -275 -155 -334 -205 -292 -251 31 -34 77 -15 289 122 109 71 200 128 201 126 2 -2 -19 -30 -45 -63 -154 -190 -280 -363 -280 -382 0 -28 33 -47 58 -34 34 18 129 129 240 281 l113 155 -7 -55 c-4 -30 -24 -138 -44 -240 -36 -176 -37 -186 -21 -214 26 -46 46 -54 78 -30 28 21 28 23 49 241 26 263 24 257 53 207 13 -21 69 -107 124 -191 105 -158 122 -173 169 -149 44 23 27 75 -72 226 -49 74 -87 136 -85 139 3 2 37 -24 77 -58 124 -105 240 -191 258 -191 25 0 33 29 15 56 -8 12 -89 91 -180 174 -91 84 -165 155 -165 159 0 5 98 -16 218 -44 l217 -53 36 19 c55 28 58 48 10 90 -44 39 -100 48 -316 50 -44 0 -98 4 -120 8 -39 7 -36 8 70 34 61 14 166 38 235 52 129 27 160 43 160 86 0 55 -76 52 -385 -15 -38 -8 -72 -13 -74 -10 -11 11 93 164 201 295 60 73 73 121 45 164 -19 30 -27 35 -63 35 -49 0 -90 -39 -248 -238 -54 -68 -100 -121 -103 -118 -3 3 11 95 32 205 41 227 42 255 3 284 -26 19 -28 19 -53 3 -14 -9 -31 -29 -36 -44 -11 -27 -33 -223 -45 -399 -4 -51 -11 -93 -16 -93 -4 0 -8 6 -8 14 0 8 -40 94 -89 193 -48 98 -103 212 -121 253 -43 99 -53 110 -105 110 -37 0 -46 -5 -70 -35z',
    ],
  },
  openai: {
    box: 164,
    bg: '#ffffff',
    fg: '#000000',
    transform: 'translate(0.000000,164.000000) scale(0.100000,-0.100000)',
    paths: [
      'M617 1619 c-111 -26 -220 -115 -271 -221 -31 -65 -36 -69 -103 -103 -234 -117 -305 -414 -147 -620 25 -33 27 -42 28 -148 1 -133 23 -189 108 -282 81 -89 155 -120 294 -121 104 -1 114 -3 146 -27 212 -162 513 -88 628 154 26 56 33 63 89 89 242 115 316 414 154 627 -26 34 -28 41 -25 122 10 256 -173 439 -429 429 -79 -3 -88 -1 -120 23 -101 77 -233 106 -352 78z m208 -68 c18 -11 18 -11 -5 -5 -14 4 -56 11 -95 15 l-70 8 75 -3 c42 -2 85 -8 95 -15z m21 -42 c27 -13 49 -29 51 -34 2 -6 -67 -51 -154 -100 -230 -132 -203 -84 -203 -367 l0 -240 -57 32 c-102 57 -95 36 -91 275 5 239 13 274 79 349 98 112 252 146 375 85z m413 -114 c104 -57 175 -174 169 -277 l-3 -48 -173 100 c-96 55 -182 100 -191 100 -10 0 -107 -52 -217 -115 -109 -63 -202 -115 -206 -115 -14 0 -9 157 5 168 24 20 333 195 367 208 61 24 185 13 249 -21z m-959 -379 c0 -167 3 -207 15 -219 8 -8 102 -65 210 -127 107 -62 195 -116 195 -119 0 -3 -33 -23 -72 -45 l-73 -38 -175 101 c-192 112 -200 118 -240 177 -81 116 -74 277 16 383 29 35 100 91 116 91 4 0 8 -92 8 -204z m942 53 c200 -116 218 -131 261 -219 56 -113 41 -245 -39 -339 -29 -35 -100 -91 -116 -91 -4 0 -8 91 -8 203 0 148 -3 207 -12 219 -7 8 -102 66 -210 128 -109 62 -198 116 -198 119 0 6 130 80 142 81 3 0 84 -45 180 -101z m-340 -81 c114 -65 109 -56 106 -172 l-3 -101 -85 -52 c-47 -28 -90 -52 -97 -52 -13 -1 -149 74 -175 97 -26 22 -26 203 -1 223 25 21 156 97 170 98 6 1 44 -18 85 -41z m331 -196 c27 -24 21 -410 -7 -484 -62 -167 -268 -251 -428 -176 -32 15 -58 31 -58 35 0 4 67 46 148 92 81 46 162 95 180 108 l32 24 0 240 0 241 58 -32 c31 -18 65 -40 75 -48z m-223 -265 c0 -43 -5 -80 -12 -89 -19 -23 -319 -194 -373 -213 -192 -65 -396 74 -413 281 l-5 66 24 -12 c13 -7 92 -53 176 -101 84 -49 161 -89 172 -89 11 0 109 52 218 115 109 63 201 115 206 115 4 0 7 -33 7 -73z',
    ],
  },
  gemini: {
    box: 24,
    bg: '#ffffff',
    fg: '#4f7df3',
    transform: 'translate(4.2 4.2) scale(0.65)',
    gradient: ['#3f8cff', '#7b6cf6', '#a56ef0'],
    paths: ['M12 1C12.9 6.9 17.1 11.1 23 12C17.1 12.9 12.9 17.1 12 23C11.1 17.1 6.9 12.9 1 12C6.9 11.1 11.1 6.9 12 1Z'],
  },
};

export const hasAgentLogo = (v: AgentVendor | null | undefined): v is AgentVendor =>
  !!v && !!MARKS[v];

export function AgentLogo({
  vendor,
  size,
  title,
}: {
  vendor: AgentVendor;
  size: number;
  title?: string;
}) {
  const m = MARKS[vendor];
  const gid = `agl-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  if (!m) return null;
  return (
    <svg
      className="agent-logo"
      data-vendor={vendor}
      width={size}
      height={size}
      viewBox={`0 0 ${m.box} ${m.box}`}
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      focusable="false"
    >
      {m.gradient ? (
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
            {m.gradient.map((c, i, all) => (
              <stop key={c} offset={all.length > 1 ? i / (all.length - 1) : 0} stopColor={c} />
            ))}
          </linearGradient>
        </defs>
      ) : null}
      <circle cx={m.box / 2} cy={m.box / 2} r={m.box / 2} fill={m.bg} />
      <g transform={m.transform} fill={m.gradient ? `url(#${gid})` : m.fg}>
        {m.paths.map((d, i) => (
          <path key={i} d={d} />
        ))}
      </g>
    </svg>
  );
}

/** An agent tier's avatar: the vendor mark when there is one (Claude, OpenAI, Gemini), else the tier letter on its colour. */
export function AgentBadge({
  name,
  letter,
  color,
  size = 24,
}: {
  name: string;
  letter: string;
  color: string;
  size?: number;
}) {
  const v = vendorOf(name);
  if (v)
    return (
      <span className="av logo" data-vendor={v}>
        <AgentLogo vendor={v} size={size} />
      </span>
    );
  return (
    <span className="av" style={{ background: color }}>
      {letter}
    </span>
  );
}

function vendorOf(name: string): AgentVendor | null {
  if (/opus|sonnet|haiku|claude/i.test(name)) return 'claude';
  if (/codex|gpt|openai/i.test(name)) return 'openai';
  if (/gemini|antigravity/i.test(name)) return 'gemini';
  return null;
}
