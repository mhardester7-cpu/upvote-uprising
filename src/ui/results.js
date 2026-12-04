// The run summary on the death screen, the stat strip on pause, and the party
// list both of them show in co-op.
//
// Built with createElement/textContent throughout: party names are typed by
// other players, and this is a screen everyone in the room sees.

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Accuracy as a percentage of shots that hit, 0 when nothing was fired. */
export function accuracyOf(stats) {
  return stats?.shots > 0 ? (stats.hits / stats.shots) * 100 : 0;
}

/** m:ss for anything under an hour, h:mm:ss above it. */
export function formatDuration(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

/** The figures a run summary shows, from the game's own counters. */
export function summariseRun({ score = 0, wave = 0, stats = {}, seconds = 0, earned = 0 }) {
  return [
    { label: 'WAVE', value: String(Math.max(1, wave)) },
    { label: 'KILLS', value: (stats.kills ?? 0).toLocaleString() },
    { label: 'SCORE', value: (score ?? 0).toLocaleString() },
    { label: 'ACCURACY', value: `${accuracyOf(stats).toFixed(1)}%` },
    { label: 'HEADSHOTS', value: (stats.headshots ?? 0).toLocaleString(), small: true },
    { label: 'SURVIVED', value: formatDuration(seconds), small: true },
    { label: 'BOSSES', value: String(stats.bosses ?? 0), small: true },
    { label: 'CREDITS EARNED', value: `+${(earned ?? 0).toLocaleString()}`, small: true, gold: true },
  ];
}

/** Fill the death screen. */
export function renderResults(ui, run) {
  ui.kicker.textContent = run.coop ? 'BLED OUT' : 'RUN OVER';
  ui.title.textContent = 'YOU DIED';

  ui.cause.textContent = '';
  const causeBits = [];
  if (run.cause) causeBits.push(['KILLED BY ', run.cause]);
  causeBits.push(['ON WAVE ', String(Math.max(1, run.wave))]);
  causeBits.forEach(([lead, value], i) => {
    if (i) ui.cause.append(' · ');
    ui.cause.append(lead);
    ui.cause.appendChild(el('b', '', value));
  });

  ui.best.textContent = '';
  if (run.beatScore && run.score > 0) {
    ui.best.appendChild(el('span', 'best-badge', 'NEW PERSONAL BEST'));
  } else if (run.bestScore > 0) {
    const line = el('span', 'best-line', 'PERSONAL BEST ');
    line.appendChild(el('b', '', run.bestScore.toLocaleString()));
    line.append(' · BEST WAVE ');
    line.appendChild(el('b', '', String(run.bestWave)));
    ui.best.appendChild(line);
  }

  ui.stats.textContent = '';
  for (const s of summariseRun(run)) {
    // Solo-only figures: co-op earnings are banked when the player leaves.
    if (s.label === 'CREDITS EARNED' && run.coop && !run.earned) continue;
    const tile = el('div', `stat${s.small ? ' small' : ''}${s.gold ? ' gold' : ''}`);
    tile.append(el('b', '', s.value), el('span', '', s.label));
    ui.stats.appendChild(tile);
  }

  ui.partyWrap.classList.toggle('hidden', !run.coop);
  if (run.coop) renderParty(ui.party, run.party ?? []);
}

/** The compact line of numbers on the pause screen. */
export function renderPauseStats(box, { score = 0, wave = 0, stats = {} }) {
  box.textContent = '';
  for (const [label, value] of [
    ['WAVE', String(Math.max(1, wave))],
    ['KILLS', (stats.kills ?? 0).toLocaleString()],
    ['SCORE', (score ?? 0).toLocaleString()],
    ['ACC', `${accuracyOf(stats).toFixed(0)}%`],
  ]) {
    const item = el('span', '', label);
    item.appendChild(el('b', '', value));
    box.appendChild(item);
  }
}

/**
 * The party list. Each member is { name, kills, state: 'up'|'down'|'dead', you }.
 */
export function renderParty(list, members) {
  list.textContent = '';
  for (const m of members) {
    const li = el('li', [m.state === 'down' ? 'down' : m.state === 'dead' ? 'dead' : '', m.you ? 'you' : '']
      .filter(Boolean).join(' '));
    const name = el('span', '', m.you ? `${m.name} (YOU)` : m.name);
    const meta = el('small', '', `${m.state === 'down' ? 'DOWN · ' : m.state === 'dead' ? 'OUT · ' : ''}${m.kills ?? 0} KILLS`);
    li.append(name, meta);
    list.appendChild(li);
  }
}
