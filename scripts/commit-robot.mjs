#!/usr/bin/env node
// commit-robot.mjs
// Fetches your GitHub contribution calendar and renders an animated SVG in which
// a robot carries green cubes (your commits) and places each one into the grid.
//
// Usage:
//   GITHUB_TOKEN=xxx node scripts/commit-robot.mjs --user=<login> [--out=dist] [--style=warehouse,humanoid]
//   node scripts/commit-robot.mjs --sample            # offline preview with fake data
//
// Output (per style): commit-robot-<style>.svg and commit-robot-<style>-dark.svg
// No dependencies. Needs Node 18+ (built-in fetch).

import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

// ---------- CLI ----------
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...v] = a.replace(/^--/, '').split('=');
    return [k, v.length ? v.join('=') : true];
  })
);
const USER = args.user || process.env.GITHUB_USER || process.env.GITHUB_REPOSITORY_OWNER;
const TOKEN = process.env.GITHUB_TOKEN;
const OUT = args.out || 'dist';
const STYLES = String(args.style || 'warehouse,humanoid').split(',').map((s) => s.trim());
const SAMPLE = !!args.sample;

// ---------- Layout ----------
const CELL = 10;
const GAP = 3;
const STEP = CELL + GAP;
const PAD_X = 24;
const GRID_Y = 30;
const GROUND_Y = 186;
const H = 194;

const THEMES = {
  light: {
    empty: '#ebedf0',
    levels: ['#9be9a8', '#40c463', '#30a14e', '#216e39'],
    text: '#57606a',
    body: '#8c959f',
    dark: '#424a53',
    accent: '#2da44e',
    ground: '#d0d7de',
  },
  dark: {
    empty: '#161b22',
    levels: ['#0e4429', '#006d32', '#26a641', '#39d353'],
    text: '#8b949e',
    body: '#6e7681',
    dark: '#21262d',
    accent: '#39d353',
    ground: '#30363d',
  },
};

// ---------- Data ----------
async function fetchCalendar(user, token) {
  if (!user) throw new Error('No GitHub user. Pass --user=<login> or set GITHUB_USER.');
  if (!token) throw new Error('GITHUB_TOKEN is required to call the GitHub GraphQL API.');
  const query = `query($login:String!){user(login:$login){contributionsCollection{contributionCalendar{
    totalContributions weeks{contributionDays{date weekday contributionCount contributionLevel}}}}}}`;
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'commit-robot',
    },
    body: JSON.stringify({ query, variables: { login: user } }),
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  if (!json.data.user) throw new Error(`User "${user}" not found`);
  const cal = json.data.user.contributionsCollection.contributionCalendar;
  const LEVEL = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
  return {
    total: cal.totalContributions,
    weeks: cal.weeks.map((w) =>
      w.contributionDays.map((d) => ({
        date: d.date,
        day: d.weekday,
        count: d.contributionCount,
        level: LEVEL[d.contributionLevel] ?? 0,
      }))
    ),
  };
}

function sampleCalendar(seed = 7) {
  let s = seed;
  const rnd = () => {
    s |= 0; s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const weeks = [];
  let total = 0;
  const start = new Date(Date.UTC(2025, 11, 7));
  for (let w = 0; w < 53; w++) {
    const days = [];
    const busy = 0.25 + 0.6 * Math.abs(Math.sin(w / 6));
    const lastDays = w === 52 ? 6 : 7;
    for (let d = 0; d < lastDays; d++) {
      const date = new Date(start.getTime() + (w * 7 + d) * 864e5).toISOString().slice(0, 10);
      const active = rnd() < busy * (d === 0 || d === 6 ? 0.45 : 1);
      const count = active ? 1 + Math.floor(rnd() * 12) : 0;
      total += count;
      const level = count === 0 ? 0 : count < 3 ? 1 : count < 6 ? 2 : count < 9 ? 3 : 4;
      days.push({ date, day: d, count, level });
    }
    weeks.push(days);
  }
  return { total, weeks };
}

// ---------- Animation helpers ----------
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r2 = (n) => Math.round(n * 100) / 100;

/** frames: [[time, value], ...] -> SMIL attribute string */
function anim(T, frames, fmt, opts = {}) {
  let f = frames
    .map(([t, v], i) => [clamp(t, 0, T), v, i])
    .sort((a, b) => a[0] - b[0] || a[2] - b[2]);
  if (f[0][0] > 0) f.unshift([0, f[0][1]]);
  if (f[f.length - 1][0] < T) f.push([T, f[f.length - 1][1]]);
  const keyTimes = f.map(([t]) => (t / T).toFixed(5));
  keyTimes[0] = '0';
  keyTimes[keyTimes.length - 1] = '1';
  const values = f.map(([, v]) => fmt(v)).join(';');
  let extra = '';
  if (opts.splines) {
    const sp = [];
    for (let i = 0; i < f.length - 1; i++) sp.push(opts.splines(f[i], f[i + 1], i));
    extra = ` calcMode="spline" keySplines="${sp.join(';')}"`;
  }
  return `values="${values}" keyTimes="${keyTimes.join(';')}" dur="${T.toFixed(3)}s" repeatCount="indefinite"${extra}`;
}

/** visible by default; hidden during each [a, b] interval */
function toggles(intervals, T) {
  const f = [[0, 1]];
  for (const [a, b] of intervals) {
    f.push([a, 1], [a, 0]);
    if (b < T) f.push([b, 0], [b, 1]);
  }
  return f;
}

const EASE = '0.45 0 0.55 1';
const LINEAR = '0 0 1 1';
const TOSS = '0.15 0.6 0.35 1';

// ---------- Robots ----------
function warehouseRobot(t, a) {
  const wheel = (cx) => `
    <g>${a.wheel(cx)}
      <circle cx="${cx}" cy="-5" r="5" class="rd"/>
      <path d="M${cx - 3.5} -5H${cx + 3.5}M${cx} -8.5V-1.5" stroke="${t.body}" stroke-width="1.2"/>
      <circle cx="${cx}" cy="-5" r="1.4" class="ra"/>
    </g>`;
  return `
  <ellipse cx="0" cy="0" rx="20" ry="2" fill="#000" opacity="0.15"/>
  <rect x="-8" width="2" class="rd"><animate attributeName="y" ${a.mastY}/><animate attributeName="height" ${a.mastH}/></rect>
  <rect x="6" width="2" class="rd"><animate attributeName="y" ${a.mastY}/><animate attributeName="height" ${a.mastH}/></rect>
  <g>
    <animateTransform attributeName="transform" type="translate" ${a.lift}/>
    <rect x="-10" y="-26" width="20" height="2" rx="1" class="rd"/>
    <g>
      <animate attributeName="opacity" ${a.held}/>
      ${cube(-5, -36, 'c4')}
    </g>
  </g>
  <rect x="-17" y="-24" width="34" height="16" rx="4" class="rb"/>
  <rect x="-17" y="-12" width="34" height="3" class="rd"/>
  <rect x="-13" y="-21.5" width="15" height="7" rx="2" class="rd"/>
  <circle cx="-9" cy="-18" r="1.3" class="ra">${BLINK}</circle>
  <circle cx="-2.5" cy="-18" r="1.3" class="ra">${BLINK}</circle>
  <path d="M12 -24V-30" stroke="${t.dark}" stroke-width="1.2"/>
  <circle cx="12" cy="-31" r="1.8" class="ra"><animate attributeName="opacity" values="1;0.3;1" dur="1.2s" repeatCount="indefinite"/></circle>
  ${wheel(-11)}${wheel(11)}`;
}

function humanoidRobot(t, a) {
  const leg = (x, sign) => `
    <g><animateTransform attributeName="transform" type="rotate" ${a.leg(sign, x + 2.5)}/>
      <rect x="${x}" y="-15" width="5" height="13" rx="2" class="rd"/>
      <rect x="${sign < 0 ? x - 2 : x}" y="-4" width="7" height="4" rx="1.5" class="rb"/>
    </g>`;
  const arm = (sx, sign) => `
    <g><animateTransform attributeName="transform" type="rotate" ${a.arm(sign, sx)}/>
      <rect x="${sx - 2}" y="-29" width="4" height="24" rx="2" class="rb"/>
      <circle cx="${sx}" cy="-5" r="3" class="rd"/>
    </g>`;
  return `
  <ellipse cx="0" cy="0" rx="14" ry="2" fill="#000" opacity="0.15"/>
  ${leg(-7, -1)}${leg(2, 1)}
  <rect x="-10" y="-32" width="20" height="19" rx="4" class="rb"/>
  <rect x="-5" y="-27" width="10" height="7" rx="1.5" class="rd"/>
  <circle cx="0" cy="-23.5" r="1.6" class="ra"><animate attributeName="opacity" values="1;0.3;1" dur="1s" repeatCount="indefinite"/></circle>
  <rect x="-10" y="-41" width="2" height="5" rx="1" class="rd"/>
  <rect x="8" y="-41" width="2" height="5" rx="1" class="rd"/>
  <rect x="-8" y="-45" width="16" height="12" rx="4" class="rb"/>
  <rect x="-6" y="-42" width="12" height="5" rx="2" class="rd"/>
  <circle cx="-3" cy="-39.5" r="1.2" class="ra">${BLINK}</circle>
  <circle cx="3" cy="-39.5" r="1.2" class="ra">${BLINK}</circle>
  <g><animate attributeName="opacity" ${a.held}/>${cube(-5, -63, 'c4')}</g>
  ${arm(-9, 1)}${arm(9, -1)}`;
}

const BLINK = `<animate attributeName="opacity" values="1;1;0.1;1" keyTimes="0;0.92;0.95;1" dur="3.4s" repeatCount="indefinite"/>`;

function cube(x, y, cls) {
  return `<rect x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="2" class="${cls}"/>` +
    `<rect x="${x + 1.5}" y="${y + 1}" width="${CELL - 3}" height="2" rx="1" fill="#fff" opacity="0.28"/>` +
    `<rect x="${x + 1.5}" y="${y + CELL - 2}" width="${CELL - 3}" height="1" rx="0.5" fill="#000" opacity="0.15"/>`;
}

// ---------- Build ----------
function build(cal, style, themeName, user) {
  const t = THEMES[themeName];
  const humanoid = style === 'humanoid';
  const weeks = cal.weeks;
  const W = PAD_X * 2 + weeks.length * STEP - GAP;

  const cells = [];
  weeks.forEach((w, wi) =>
    w.forEach((d) => cells.push({ ...d, wi, x: PAD_X + wi * STEP, y: GRID_Y + d.day * STEP }))
  );
  const active = cells.filter((c) => c.level > 0);
  const N = active.length;

  // Timing: keep the whole loop around a minute no matter how busy you are.
  const p = clamp(34 / Math.max(N, 1), 0.14, 0.32);
  const SPEED = humanoid ? 220 : 280;
  const LOWER = 0.25;
  const START_X = -30;
  const END_X = W + 30;
  const BASE_TOP = humanoid ? GROUND_Y - 63 : GROUND_Y - 36;

  const cols = new Map();
  for (const c of active) {
    if (!cols.has(c.wi)) cols.set(c.wi, []);
    cols.get(c.wi).push(c);
  }
  const order = [...cols.keys()].sort((a, b) => a - b);

  let time = 0;
  let x = START_X;
  const robotX = [[0, START_X]];
  const drives = [];
  const lift = [[0, 0]];
  const hidden = [];
  const armF = [];

  const drive = (toX) => {
    const travel = Math.max(0.12, Math.abs(toX - x) / SPEED);
    drives.push([time, time + travel]);
    robotX.push([time, x]);
    time += travel;
    x = toX;
    robotX.push([time, x]);
  };

  for (const wi of order) {
    drive(PAD_X + wi * STEP + CELL / 2);
    // humanoid throws top row first (so cubes never fly through placed ones);
    // the forklift fills bottom-up so its mast only ever moves upward.
    const list = cols.get(wi).sort(humanoid ? (a, b) => a.day - b.day : (a, b) => b.day - a.day);
    let curDy = 0;
    list.forEach((c) => {
      if (humanoid) {
        const move = 0.6 * p;
        c.t0 = time; c.t1 = time + move;
        c.startDy = BASE_TOP - c.y;
        hidden.push([c.t0, c.t0 + 0.55 * move]);
        armF.push([c.t0 - 0.3 * p, 0], [c.t0 - 0.08 * p, -20], [c.t0 + 0.2 * p, 8], [c.t0 + 0.55 * p, 0]);
        time += p;
      } else {
        const move = (curDy === 0 ? 0.75 : 0.6) * p;
        const target = c.y - BASE_TOP;
        c.t0 = time; c.t1 = time + move;
        lift.push([c.t0, curDy], [c.t1, target]);
        curDy = target;
        time = c.t1 + 0.3 * p;
        hidden.push([c.t1, time]);
      }
    });
    if (humanoid) {
      time += 0.06;
    } else {
      lift.push([time, curDy], [time + LOWER, 0]);
      time += LOWER;
      hidden[hidden.length - 1][1] = time; // carriage stays empty while lowering
    }
    robotX.push([time, x]);
  }
  // Leaves empty-handed after the last cube
  if (hidden.length) hidden[hidden.length - 1][1] = Infinity;
  drive(END_X);

  const fadeStart = time + 2.2;
  const fadeEnd = fadeStart + 0.8;
  const T = fadeEnd + 0.4;
  if (hidden.length) hidden[hidden.length - 1][1] = T;

  // ----- robot attributes -----
  const robotAnim = anim(T, robotX, (v) => `${r2(v)},0`, { splines: () => EASE });
  const heldAnim = anim(T, toggles(hidden, T), (v) => v);
  const a = { held: heldAnim };
  if (humanoid) {
    // legs swing only while walking
    const legF = [[0, 0]];
    for (const [s, e] of drives) {
      const n = Math.max(2, Math.round((e - s) / 0.11));
      legF.push([s, 0]);
      for (let k = 1; k < n; k++) legF.push([s + ((e - s) * k) / n, k % 2 ? 22 : -22]);
      legF.push([e, 0]);
    }
    a.leg = (sign, hx) => anim(T, legF, (v) => `${r2(v * sign)} ${hx} -15`);
    const armBase = [[0, 0], ...armF];
    a.arm = (sign, sx) => anim(T, armBase, (v) => `${r2(sign * (178 + v))} ${sx} -29`);
  } else {
    const liftSplines = { splines: () => EASE };
    a.lift = anim(T, lift, (v) => `0,${r2(v)}`, liftSplines);
    a.mastY = anim(T, lift, (v) => r2(-26 + v), liftSplines);
    a.mastH = anim(T, lift, (v) => r2(2 - v), liftSplines);
    a.wheel = (cx) => `<animateTransform attributeName="transform" type="rotate" ${anim(
      T, robotX, (v) => `${r2((v * 180) / (Math.PI * 5))} ${cx} -5`, { splines: () => EASE }
    )}/>`;
  }

  // ----- grid -----
  const empties = cells
    .map((c) => `<rect x="${c.x}" y="${c.y}" width="${CELL}" height="${CELL}" rx="2" class="e"/>`)
    .join('');

  const cubes = active
    .map((c) => {
      const show = humanoid ? c.t0 : c.t1;
      const op = anim(T, [[0, 0], [show, 0], [show, 1], [fadeStart, 1], [fadeEnd, 0]], (v) => v);
      const title = `<title>${c.count} contribution${c.count === 1 ? '' : 's'} on ${c.date}</title>`;
      if (!humanoid) return `<g opacity="0">${title}<animate attributeName="opacity" ${op}/>${cube(c.x, c.y, 'c' + c.level)}</g>`;
      const tr = anim(T, [[0, c.startDy], [c.t0, c.startDy], [c.t1, 0]], (v) => `0,${r2(v)}`, {
        splines: (f0, f1) => (f0[0] === c.t0 && f1[0] === c.t1 ? TOSS : LINEAR),
      });
      return `<g opacity="0">${title}<animate attributeName="opacity" ${op}/><animateTransform attributeName="transform" type="translate" ${tr}/>${cube(c.x, c.y, 'c' + c.level)}</g>`;
    })
    .join('\n');

  // ----- month labels -----
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  let lastM = -1, lastW = -9;
  const months = weeks
    .map((w, wi) => {
      const m = new Date(w[0].date + 'T00:00:00Z').getUTCMonth();
      if (m === lastM) return '';
      lastM = m;
      if (wi - lastW < 3) return '';
      lastW = wi;
      return `<text x="${PAD_X + wi * STEP}" y="${GRID_Y - 6}" class="tx">${MONTHS[m]}</text>`;
    })
    .join('');

  const robot = humanoid ? humanoidRobot(t, a) : warehouseRobot(t, a);
  const label = `${cal.total.toLocaleString('en-US')} contributions in the last year`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${user ? '@' + user + ': ' : ''}${label}">
<style>
  .e{fill:${t.empty}} .c1{fill:${t.levels[0]}} .c2{fill:${t.levels[1]}} .c3{fill:${t.levels[2]}} .c4{fill:${t.levels[3]}}
  .rb{fill:${t.body}} .rd{fill:${t.dark}} .ra{fill:${t.accent}}
  .tx{fill:${t.text};font:10px -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
</style>
<text x="${PAD_X}" y="12" class="tx">${label}</text>
${user ? `<text x="${W - PAD_X}" y="12" class="tx" text-anchor="end">@${user}</text>` : ''}
${months}
<g>${empties}</g>
${cubes}
<path d="M0 ${GROUND_Y + 0.5}H${W}" stroke="${t.ground}" stroke-width="1"/>
<path d="M0 ${GROUND_Y + 4}H${W}" stroke="${t.ground}" stroke-width="1" stroke-dasharray="2 6" opacity="0.7"/>
<g>
  <animateTransform attributeName="transform" type="translate" ${robotAnim}/>
  <g transform="translate(0 ${GROUND_Y})">${robot}</g>
</g>
</svg>`;
}

// ---------- Main ----------
const cal = SAMPLE ? sampleCalendar() : await fetchCalendar(USER, TOKEN);
mkdirSync(OUT, { recursive: true });
for (const style of STYLES) {
  if (!['warehouse', 'humanoid'].includes(style)) throw new Error(`Unknown style "${style}"`);
  for (const theme of ['light', 'dark']) {
    const file = join(OUT, `commit-robot-${style}${theme === 'dark' ? '-dark' : ''}.svg`);
    writeFileSync(file, build(cal, style, theme, SAMPLE ? 'octocat' : USER));
    console.log('wrote', file);
  }
}
