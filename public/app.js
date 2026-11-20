import { enablePullToRefresh, startAutoRefresh } from './refresh.js';

const $ = selector => document.querySelector(selector);
const colors = ['#7FE0B7', '#FFB35B', '#6EC7FF', '#E88CFF', '#FFE16B', '#FF7D86'];
let currentWeekSnapshot;
let selectedPicksWeekSnapshot;
let currentPickLinkAvailable = false;

function points(value) { return Number.isInteger(value) ? value : Number(value || 0).toFixed(1); }
function localDate(value, options = {}) { return new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', ...options }).format(new Date(value)); }
function submittedKey(week) { return `family-pool-submitted-${week.season}-${week.week}`; }
function playerColor(name, players = []) { const index = players.findIndex(player => player.toLowerCase() === name.toLowerCase()); return colors[(index < 0 ? 0 : index) % colors.length]; }
function teamLogo(team) { return `https://a.espncdn.com/i/teamlogos/nfl/500/${String(team).toLowerCase()}.png`; }

async function load({ preserveRecordWeek = false, preservePicksWeek = false } = {}) {
  const selectedRecordWeek = preserveRecordWeek ? $('#records-week')?.value : '';
  const selectedPicksWeek = preservePicksWeek ? $('#picks-week')?.value : '';
  const [weekResponse, standingsResponse] = await Promise.all([fetch('/api/week'), fetch('/api/standings')]);
  if (!weekResponse.ok || !standingsResponse.ok) throw new Error('Dashboard data could not be loaded.');
  const week = await weekResponse.json();
  const season = await standingsResponse.json();
  currentWeekSnapshot = week;
  let picksWeek = week;
  if (selectedPicksWeek && Number(selectedPicksWeek) !== Number(week.week)) {
    const picksResponse = await fetch(`/api/week?week=${encodeURIComponent(selectedPicksWeek)}`);
    if (picksResponse.ok) picksWeek = await picksResponse.json();
  }
  render(week, season);
  populatePicksWeekSelector(season.weeks, picksWeek.week);
  renderPicksWeek(picksWeek);
  const recordWeek = selectedRecordWeek || String(week.week);
  populateWeekSelector(season.weeks, recordWeek);
  if (Number(recordWeek) === Number(week.week)) renderWeekRecords(week);
  else {
    const recordResponse = await fetch(`/api/week?week=${encodeURIComponent(recordWeek)}`);
    if (recordResponse.ok) renderWeekRecords(await recordResponse.json());
  }
}

function render(week, season) {
  const environmentBanner = $('#environment-banner');
  if (week.poolMode === 'test') {
    environmentBanner.hidden = false;
    environmentBanner.innerHTML = '<strong>Test season active</strong><span>These picks are stored in Supabase, but they are not the live family season.</span>';
  } else if (week.storageMode === 'memory') {
    environmentBanner.hidden = false;
    environmentBanner.innerHTML = '<strong>Live preview mode</strong><span>Picks may reset between visits until Supabase storage is connected.</span>';
  }
  $('#season-label').textContent = `${season.season} NFL SEASON`;
  $('#summary-week').textContent = `Week ${season.activeWeek}`;
  $('#week-status').textContent = week.formStatus;
  $('#week-pill').textContent = `Through Week ${season.activeWeek}`;
  const mockForm = $('#mock-form');
  const mockFinish = $('#mock-finish');
  const mockNext = $('#mock-next');
  if (mockForm) mockForm.href = week.shareUrl || '#';
  if ($('#test-heading')) $('#test-heading').textContent = week.poolMode === 'test' ? `Test Week ${week.week}` : 'Test the season flow';
  if (mockFinish) mockFinish.disabled = week.poolMode !== 'test' || week.status === 'final' || !week.canSimulate;
  if (mockNext) mockNext.disabled = week.poolMode !== 'test' || week.status !== 'final';
  $('#publish-time').textContent = week.timing.publishAt ? localDate(week.timing.publishAt, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Waiting for slate';

  const pickLink = $('#top-pick-link');
  const submittedHere = localStorage.getItem(submittedKey(week));
  const formOpen = week.acceptingSubmissions && week.shareUrl;
  pickLink.href = week.shareUrl || '#';
  currentPickLinkAvailable = Boolean(formOpen && !submittedHere);
  pickLink.hidden = !currentPickLinkAvailable;
  if (mockForm) mockForm.hidden = !formOpen || Boolean(submittedHere);

  const leader = season.standings[0];
  const finalGames = week.games.filter(game => game.status === 'final').length;
  const hasSeasonResults = Number(season.activeWeek) > 1 || finalGames > 0;
  const topTotal = leader?.total || 0;
  const tiedLeaders = hasSeasonResults ? season.standings.filter(row => Number(row.total) === Number(topTotal)) : [];
  const leaderValue = !hasSeasonResults ? 'N/A' : `${tiedLeaders.map(row => row.name).join(' / ')}${tiedLeaders.length > 1 ? ' - Tied' : ''}`;
  const leaderNote = !hasSeasonResults ? 'No completed games yet' : `${points(topTotal)} season points`;
  $('#stat-grid').innerHTML = [
    ['Current leader', leaderValue, leaderNote, 'leader'],
    ['Next kickoff', nextKickoff(week.games), nextMatchup(week.games), 'kickoff'],
    ['Week progress', `${finalGames}/${week.games.length}`, 'games completed', 'progress']
  ].map(([label, value, note, cls]) => `<article class="stat-card ${cls}"><p>${label}</p><strong>${value}</strong><span>${note}</span></article>`).join('');

  $('#leaderboard').classList.remove('skeleton');
  $('#leaderboard').innerHTML = season.standings.map((row, index) => `<div class="leader-row ${index === 0 ? 'first' : ''}"><span class="rank">${row.rank}</span><span class="avatar" style="--avatar:${playerColor(row.name, week.players)}">${row.name.slice(0, 1)}</span><span class="player-name">${row.name}<small>${row.weeksPlayed} weeks played</small></span><span class="week-score">+${points(row.current)}<small>this week</small></span><strong>${points(row.total)}<small>PTS</small></strong></div>`).join('');
  renderPointLaughLeader(season.pointAndLaughTotals || {}, week.players);
  renderTrend(season.standings, week.players);
}

function renderPointLaughLeader(totals, players) {
  const rows = players.map(name => ({ name, total: Number(totals[name] || 0) }));
  const high = Math.max(...rows.map(row => row.total), 0);
  const leaders = rows.filter(row => row.total === high);
  const target = $('#point-laugh-leader');
  if (!high) {
    target.innerHTML = '<strong>No one yet</strong><span>The first successful lone-wolf pick takes the lead.</span>';
    return;
  }
  target.innerHTML = `<div class="point-laugh-people">${leaders.map(row => `<span><i class="avatar" style="--avatar:${playerColor(row.name, players)}">${row.name.slice(0, 1)}</i><b>${row.name}</b></span>`).join('')}</div><strong>${high}<small>P&amp;L${high === 1 ? '' : 's'}${leaders.length > 1 ? ' • Tied' : ''}</small></strong>`;
}

function renderPicksWeek(week) {
  selectedPicksWeekSnapshot = week;
  $('#week-heading').textContent = `Week ${week.week} matchups`;
  renderSubmissionStatus(week);
  renderGames(week.games, week.submissions, week.players);
  syncSummaryForSection();
}

function nextKickoff(games) {
  const next = games.find(game => game.status === 'scheduled');
  return next ? localDate(next.kickoff, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : 'None remaining';
}
function nextMatchup(games) {
  const next = games.find(game => game.status === 'scheduled');
  return next ? `${next.away} @ ${next.home} • ${next.broadcast || 'TV TBD'}` : games.some(game => game.status === 'live') ? 'All remaining games underway' : 'All games final';
}

function renderTrend(rows, players) {
  const shown = rows.slice(0, 4);
  const width = 640, height = 280, pad = 28;
  const cumulative = shown.map(row => row.trend.reduce((acc, value) => [...acc, (acc.at(-1) || 0) + value], []));
  const max = Math.max(...cumulative.flat(), 1);
  const paths = cumulative.map((values, index) => {
    const line = values.map((value, i) => `${pad + i * ((width - pad * 2) / Math.max(values.length - 1, 1))},${height - pad - value / max * (height - pad * 2)}`).join(' ');
    return `<polyline points="${line}" fill="none" stroke="${playerColor(shown[index].name, players)}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join('');
  const grid = [0, .25, .5, .75, 1].map(level => `<line x1="${pad}" y1="${height - pad - level * (height-pad*2)}" x2="${width-pad}" y2="${height-pad-level*(height-pad*2)}" stroke="#24434e" stroke-width="1"/>`).join('');
  $('#trend-chart').classList.remove('skeleton');
  $('#trend-chart').innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Cumulative season point trends">${grid}${paths}</svg>`;
  $('#trend-legend').innerHTML = shown.map(row => `<span><i style="background:${playerColor(row.name, players)}"></i>${row.name}</span>`).join('');
}

function renderSubmissionStatus(week) {
  const pending = week.pendingPlayers || [];
  const target = $('#submission-status');
  const historical = currentWeekSnapshot && Number(week.week) !== Number(currentWeekSnapshot.week);
  if (!pending.length) {
    target.innerHTML = `<strong>${historical ? 'Week complete' : 'Everyone is in'}</strong><span>All ${week.players.length} weekly submissions have been received.</span>`;
    target.classList.add('complete');
    return;
  }
  target.classList.remove('complete');
  target.innerHTML = `<strong>${historical ? 'No entry from' : 'Still waiting on'}</strong><span>${pending.map(name => `<i style="--avatar:${playerColor(name, week.players)}">${name.slice(0, 1)}</i>${name}`).join('')}</span>`;
}

function renderGames(games, submissions, players) {
  $('#games').innerHTML = games.map(game => {
    const awayChoice = game.choices[0], homeChoice = game.choices[1];
    const awayPicks = submissions.filter(item => item.picks[game.id] === game.away);
    const homePicks = submissions.filter(item => item.picks[game.id] === game.home);
    const awayArrow = game.atsOutcome?.result === 'winner' && game.atsOutcome.team === game.away ? '<i class="winner-arrow away" title="ATS winner" aria-label="ATS winner">←</i>' : '';
    const homeArrow = game.atsOutcome?.result === 'winner' && game.atsOutcome.team === game.home ? '<i class="winner-arrow home" title="ATS winner" aria-label="ATS winner">→</i>' : '';
    const push = game.atsOutcome?.result === 'push' ? '<small class="push-label">PUSH</small>' : '';
    const quarter = game.period > 4 ? 'OT' : game.period ? `Q${game.period}` : 'LIVE';
    const liveResult = `<div class="game-result live-result"><small>LIVE • ${quarter}</small><div class="game-score"><strong>${game.awayScore ?? 0}</strong><span>${game.displayClock || '—'}</span><strong>${game.homeScore ?? 0}</strong></div></div>`;
    const finalResult = `<div class="game-result">${push}<div class="game-score"><strong>${game.awayScore}</strong><span>FINAL</span><strong>${game.homeScore}</strong></div></div>`;
    const result = game.status === 'final' ? finalResult : game.status === 'live' ? liveResult : `<div class="game-time">${localDate(game.kickoff, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</div>`;
    const awayTimeouts = game.status === 'live' && game.awayTimeouts != null ? `<small class="timeouts">TO ${'●'.repeat(game.awayTimeouts)}${'○'.repeat(Math.max(0, 3 - game.awayTimeouts))}</small>` : '';
    const homeTimeouts = game.status === 'live' && game.homeTimeouts != null ? `<small class="timeouts">TO ${'●'.repeat(game.homeTimeouts)}${'○'.repeat(Math.max(0, 3 - game.homeTimeouts))}</small>` : '';
    const awayPossession = game.status === 'live' && game.possessionTeam === game.away ? '<i class="possession-arrow away" title="Possession" aria-label="Has possession">◀</i>' : '';
    const homePossession = game.status === 'live' && game.possessionTeam === game.home ? '<i class="possession-arrow home" title="Possession" aria-label="Has possession">▶</i>' : '';
    const marker = entry => {
      const result = entry.grades?.[game.id]?.result || 'pending';
      const resultLabel = { win: 'Win', loss: 'Loss', push: 'Push', pending: 'Pending' }[result] || result;
      return `<span class="pick-avatar result-${result}" style="--avatar:${playerColor(entry.name, players)}" title="${entry.name} • ${resultLabel}" aria-label="${entry.name}, ${resultLabel}">${entry.name.slice(0, 1)}</span>`;
    };
    const pickDisplay = game.picksRevealed ? `<div class="team-picks"><div>${awayPicks.map(marker).join('')}</div><div>${homePicks.map(marker).join('')}</div></div>` : `<div class="picks-hidden">Selections hidden until all ${players.length} entries are in or this game kicks off.</div>`;
    return `<article class="game-card"><div class="game-top"><span>${game.status}</span><small>${game.broadcast || 'TV TBD'}</small></div><div class="teams"><div><div class="team-identity"><img class="team-logo" src="${teamLogo(game.away)}" alt="${game.away} logo" loading="lazy"><strong>${game.away}${awayPossession}${awayArrow}</strong></div><span>${awayChoice.label}</span>${awayTimeouts}</div>${result}<div class="home"><div class="team-identity"><strong>${homeArrow}${homePossession}${game.home}</strong><img class="team-logo" src="${teamLogo(game.home)}" alt="${game.home} logo" loading="lazy"></div><span>${homeChoice.label}</span>${homeTimeouts}</div></div>${pickDisplay}</article>`;
  }).join('');
}

function populateWeekSelector(weeks, selectedWeek) {
  const selector = $('#records-week');
  selector.innerHTML = weeks.map(item => `<option value="${item.week}" ${Number(item.week) === Number(selectedWeek) ? 'selected' : ''}>Week ${item.week} • ${item.status}</option>`).join('');
}

function populatePicksWeekSelector(weeks, selectedWeek) {
  const selector = $('#picks-week');
  selector.innerHTML = [...weeks].sort((a, b) => b.week - a.week).map(item => `<option value="${item.week}" ${Number(item.week) === Number(selectedWeek) ? 'selected' : ''}>Week ${item.week}</option>`).join('');
}

function syncSummaryForSection() {
  const section = document.querySelector('.nav-link.active')?.dataset.section;
  const showingPicks = section === 'week';
  $('#summary-week').hidden = showingPicks;
  $('#picks-week-control').hidden = !showingPicks;
  const shownWeek = showingPicks ? selectedPicksWeekSnapshot : currentWeekSnapshot;
  if (shownWeek) $('#week-status').textContent = shownWeek.formStatus;
  $('#top-pick-link').hidden = !currentPickLinkAvailable || (showingPicks && Number(shownWeek?.week) !== Number(currentWeekSnapshot?.week));
}

function renderWeekRecords(week) {
  $('#records-heading').textContent = `Week ${week.week} standings`;
  const target = $('#week-records');
  const headings = week.games.map(game => `<th title="${game.away} @ ${game.home}">${game.away}<br>@ ${game.home}</th>`).join('');
  const byName = new Map(week.submissions.map(entry => [entry.name, entry]));
  const players = week.players || [...byName.keys()];
  const showOverall = Number(week.week) > 1;
  const rows = players.map(name => {
    const entry = byName.get(name);
    const cells = week.games.map(game => {
      if (!game.picksRevealed) return '<td class="grade-pending" title="Picks hidden until this game begins"><span>🔒</span><b>—</b></td>';
      if (!entry) return '<td class="grade-pending"><span>—</span><b>—</b></td>';
      if (!entry.picks?.[game.id]) return '<td class="grade-pending" title="No pick submitted before kickoff"><span>—</span><b>—</b></td>';
      const grade = entry.grades?.[game.id] || { result: 'pending', points: null };
      const symbol = { win: 'W', loss: 'L', push: 'P', pending: '—', invalid: '!' }[grade.result] || '—';
      const score = grade.points == null ? '' : `<small>${points(grade.points)}</small>`;
      return `<td class="grade-${grade.result}" title="${entry.picks[game.id]}: ${grade.result}"><span>${entry.picks[game.id]}</span><b>${symbol}</b>${score}</td>`;
    }).join('');
    const overall = showOverall ? `<td class="grade-total overall-total"><strong>${points(week.overallTotals?.[name] || 0)}</strong></td>` : '';
    const pointAndLaughs = Number(week.pointAndLaughTotals?.[name] || 0);
    return `<tr><th>${name}</th>${overall}<td class="grade-total"><strong>${entry ? points(entry.points) : '—'}</strong></td><td class="grade-total point-laugh-total"><strong>${pointAndLaughs}</strong></td>${cells}</tr>`;
  }).join('');
  const overallHeading = showOverall ? '<th>Overall wins</th>' : '';
  target.innerHTML = `<table><thead><tr><th>Player</th>${overallHeading}<th>Weekly wins</th><th>P&amp;Ls</th>${headings}</tr></thead><tbody>${rows}</tbody></table>`;
}

$('#records-week').addEventListener('change', async event => {
  const response = await fetch(`/api/week?week=${encodeURIComponent(event.target.value)}`);
  if (!response.ok) return;
  renderWeekRecords(await response.json());
});

$('#picks-week').addEventListener('change', async event => {
  const selected = event.target.value;
  event.target.disabled = true;
  try {
    if (Number(selected) === Number(currentWeekSnapshot?.week)) renderPicksWeek(currentWeekSnapshot);
    else {
      const response = await fetch(`/api/week?week=${encodeURIComponent(selected)}`);
      if (!response.ok) throw new Error(`Week ${selected} could not be loaded.`);
      renderPicksWeek(await response.json());
    }
  } catch {
    event.target.value = String(selectedPicksWeekSnapshot?.week || currentWeekSnapshot?.week || '');
  } finally {
    event.target.disabled = false;
  }
});

async function simulationAction(path, workingMessage) {
  const message = $('#simulation-message');
  message.className = 'simulation-message';
  message.textContent = workingMessage;
  const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const result = await response.json();
  if (!response.ok) {
    message.classList.add('error-message');
    message.textContent = result.error;
    return;
  }
  location.reload();
}

$('#mock-reset')?.addEventListener('click', () => {
  if (confirm('Start the test season over? This clears every existing test week and its picks.')) simulationAction('/api/simulation/reset-season', 'Preparing a clean Test Week 1…');
});
$('#mock-finish')?.addEventListener('click', () => simulationAction('/api/simulation/finish', 'Applying final scores and grading every pick…'));
$('#mock-next')?.addEventListener('click', () => simulationAction('/api/simulation/next-week', 'Opening the next test week while keeping the standings…'));

document.querySelectorAll('.nav-link').forEach(button => button.addEventListener('click', () => {
  document.querySelectorAll('.nav-link,.dashboard-section').forEach(item => item.classList.remove('active'));
  button.classList.add('active');
  document.getElementById(button.dataset.section).classList.add('active');
  syncSummaryForSection();
}));

if (location.pathname.replace(/\/$/, '') === '/setup') {
  document.querySelectorAll('.nav-link,.dashboard-section').forEach(item => item.classList.remove('active'));
  $('#setup').classList.add('active');
  document.title = 'Family Pool Setup';
}

const refreshDashboard = () => load({ preserveRecordWeek: true, preservePicksWeek: true });
enablePullToRefresh(refreshDashboard);
startAutoRefresh(refreshDashboard);
load().catch(error => { document.body.innerHTML = `<main class="error-card"><h1>Dashboard unavailable</h1><p>${error.message}</p></main>`; });
