import { formatRecordedTime } from '../activity.ts';
import type { FileChange, SessionRecap } from '../activity.ts';
import { CLI_COMMANDS } from '../cli-constants.ts';
import { statsPngHeight, statsPngWidth } from './card.ts';
import { historyQuery, localDate, summarizeWeek, weekOf } from './history.ts';
import type { HistorySelection, HistoryView } from './history.ts';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const numberFormat = new Intl.NumberFormat('en-US');

function htmlText(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function sessionTime(timestamp: number): string {
  const date = new Date(timestamp);
  return `<time datetime="${date.toISOString()}">${htmlText(dateFormat.format(date))}</time>`;
}

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${htmlText(title)} | CodeLap</title>
    <link rel="stylesheet" href="/dashboard.css">
  </head>
  <body>
    <header class="masthead">
      <div class="shell masthead-inner">
        <a class="brand" href="/"><span class="brand-mark" aria-hidden="true">›_</span>CodeLap</a>
        <span class="local-label">On this device</span>
      </div>
    </header>
    <main class="shell main-content">${body}</main>
  </body>
</html>`;
}

function historyRow({ session, repository }: HistorySelection['sessions'][number], query: string): string {
  return `<tr>
    <th scope="row"><a class="repo-link" href="/sessions/${session.id}${htmlText(query)}">${htmlText(repository.name)}</a>
      ${repository.context ? `<span class="repo-context">${htmlText(repository.context)}</span>` : ''}
    </th>
    <td class="date-cell">${sessionTime(session.startedAt)}</td>
    <td class="numeric">${formatRecordedTime(session.startedAt, session.stoppedAt)}</td>
    <td class="numeric">${numberFormat.format(session.filesChanged)}</td>
    <td class="numeric positive">+${numberFormat.format(session.linesAdded)}</td>
    <td class="numeric negative">−${numberFormat.format(session.linesRemoved)}</td>
  </tr>`;
}

function historyFilters({ repositories }: HistorySelection, view: HistoryView): string {
  const { week, mode, repository, dates: { from, to } } = view;
  const weekly = mode === 'weekly';
  const hasFilters = Boolean(repository || (!weekly && (from || to)));
  const hasSelectedRepository = repositories.some(({ id }) => id === repository);
  const clearView = { ...view, repository: undefined, dates: weekly ? view.dates : {} };
  return `<form class="panel history-filters${weekly ? ' week-filters' : ''}" method="get" action="/" aria-label="Filter activity history">
    <label>Repository
      <select name="repository">
        <option value="">All repositories</option>
        ${repository && !hasSelectedRepository ? `<option value="${htmlText(repository)}" selected>Unavailable repository</option>` : ''}
        ${repositories.map(({ id, name, context }) => `<option value="${id}"${id === repository ? ' selected' : ''}>${htmlText(context ? `${name} — ${context}` : name)}</option>`).join('')}
      </select>
    </label>
    ${week ? `<input type="hidden" name="week" value="${htmlText(week.from)}">` : ''}
    ${week && !weekly ? '<input type="hidden" name="view" value="history">' : ''}
    ${weekly ? `
    ${from ? `<input type="hidden" name="from" value="${htmlText(from)}">` : ''}
    ${to ? `<input type="hidden" name="to" value="${htmlText(to)}">` : ''}` : `
    <label>Start date <input type="date" name="from" value="${htmlText(from ?? '')}"></label>
    <label>End date <input type="date" name="to" value="${htmlText(to ?? '')}"></label>`}
    <div class="filter-actions">
      <button type="submit" class="button filter-apply">Apply filters</button>
      ${hasFilters ? `<a class="filter-clear" href="/${htmlText(historyQuery(clearView))}">Clear filters</a>` : ''}
    </div>
  </form>`;
}

function weeklyOverview(view: Extract<HistoryView, { mode: 'weekly' }>, selection: HistorySelection): string {
  const { week } = view;
  const { sessions } = selection;
  const totals = summarizeWeek(selection);
  const weekHref = (day: string) => '/' + htmlText(historyQuery({ ...view, week: weekOf(day) }));
  return `<section class="week-overview" aria-labelledby="week-heading">
    <div class="week-header">
      <h2 id="week-heading">${htmlText(week.from)} to ${htmlText(week.to)}</h2>
      <nav class="history-nav" aria-label="Choose a week">
        ${week.previous ? `<a class="button history-nav-link" href="${weekHref(week.previous)}">Previous week</a>` : ''}
        ${week.next ? `<a class="button history-nav-link" href="${weekHref(week.next)}">Next week</a>` : ''}
      </nav>
    </div>
    <p class="subheading week-note">A session’s full recorded time counts toward the week of its local start date.</p>
    <dl class="metrics week-metrics" aria-label="Weekly totals">
      <div class="metric primary"><dt>Recorded time</dt><dd>${formatRecordedTime(0, totals.time)}</dd></div>
      <div class="metric"><dt>Sessions</dt><dd>${numberFormat.format(sessions.length)}</dd></div>
    </dl>
    ${totals.repositories.length ? `<div class="panel table-scroll week-breakdown">
      <h2>By repository</h2>
      <table class="week-table" aria-label="Weekly breakdown by repository">
        <thead><tr>
          <th scope="col">Repository</th>
          <th scope="col" class="numeric">Recorded time</th>
          <th scope="col" class="numeric">Sessions</th>
        </tr></thead>
        <tbody>${totals.repositories.map(({ repository, time, count }) => `<tr>
          <th scope="row">${htmlText(repository.name)}
            ${repository.context ? `<span class="repo-context">${htmlText(repository.context)}</span>` : ''}
          </th>
          <td class="numeric">${formatRecordedTime(0, time)}</td>
          <td class="numeric">${numberFormat.format(count)}</td>
        </tr>`).join('')}</tbody>
      </table>
    </div>` : ''}
  </section>`;
}

export function historyPage(selection: HistorySelection, view: HistoryView): string {
  const { sessions } = selection;
  const { repository, mode, week } = view;
  const weekly = mode === 'weekly';
  const query = historyQuery(view);
  const label = sessions.length === 1 ? '1 session' : `${numberFormat.format(sessions.length)} sessions`;
  const weeklyReview: HistoryView = { ...view, mode: 'weekly', week: week ?? weekOf(localDate(Date.now())) };
  return layout('Activity history', `
    <div class="page-heading">
      <h1>Activity history</h1>
      ${weekly ? '' : `<p class="subheading">${label}</p>`}
    </div>
    <nav class="history-nav history-views" aria-label="Activity history views">
      <a class="button history-nav-link" href="/${htmlText(historyQuery({ ...view, mode: 'history' }))}"${weekly ? '' : ' aria-current="page"'}>Session history</a>
      <a class="button history-nav-link" href="/${htmlText(historyQuery(weeklyReview))}"${weekly ? ' aria-current="page"' : ''}>Weekly review</a>
    </nav>
    ${historyFilters(selection, view)}
    ${weekly ? weeklyOverview(view, selection) : ''}
    ${sessions.length ? `<section class="panel table-scroll" aria-label="Recorded sessions" tabindex="0">
      <table class="history-table">
        <thead><tr>
          <th scope="col">Repository</th><th scope="col">Started</th><th scope="col" class="numeric">Time</th>
          <th scope="col" class="numeric">Files changed</th><th scope="col" class="numeric">Lines added</th>
          <th scope="col" class="numeric">Lines removed</th>
        </tr></thead>
        <tbody>${sessions.map((entry) => historyRow(entry, query)).join('')}</tbody>
      </table>
    </section>` : `<section class="panel empty-state">
      ${weekly && selection.hasSessions ? `<h2>${repository ? 'No sessions for this repository this week' : 'No sessions this week'}</h2>
      <p>${repository ? 'Try another week or repository.' : 'Choose another week to review more sessions.'}</p>`
      : selection.hasSessions ? `<h2>No sessions match these filters</h2>
      <p>Try a different repository or date range.</p>` : `<h2>No sessions yet</h2>
      <p>Run <code>codelap ${CLI_COMMANDS.start}</code> in a Git repository. When you finish, run <code>codelap ${CLI_COMMANDS.stop}</code> to save the session here.</p>`}
    </section>`}
  `);
}

function filePath(path: string): string {
  return htmlText(path).replaceAll('/', '/<wbr>');
}

function fileRow(file: FileChange): string {
  return `<tr>
    <th scope="row" class="file-path">${file.previousPath ? `<span class="previous-path">${filePath(file.previousPath)} <span aria-hidden="true">→</span><span class="sr-only">renamed to</span></span>` : ''}<span>${filePath(file.path)}</span></th>
    <td class="numeric positive">${file.added === null ? '<span aria-label="Unavailable">—</span>' : `+${numberFormat.format(file.added)}`}</td>
    <td class="numeric negative">${file.removed === null ? '<span aria-label="Unavailable">—</span>' : `−${numberFormat.format(file.removed)}`}</td>
  </tr>`;
}

export function recapPage(session: SessionRecap, deleteToken: string, historyHref: string): string {
  const card = `/sessions/${session.id}/card.png`;
  return layout(session.repositoryName, `
    <a class="back-link" href="${htmlText(historyHref)}"><span aria-hidden="true">←</span> Activity history</a>
    <div class="page-heading recap-heading">
      <h1>${htmlText(session.repositoryName)}</h1>
      <p class="subheading recap-times">
        <span>Started ${sessionTime(session.startedAt)}</span>
        <span>Ended ${sessionTime(session.stoppedAt)}</span>
      </p>
    </div>
    <dl class="metrics" aria-label="Session totals">
      <div class="metric primary"><dt>Total time</dt><dd>${formatRecordedTime(session.startedAt, session.stoppedAt)}</dd></div>
      <div class="metric"><dt>Files changed</dt><dd>${numberFormat.format(session.filesChanged)}</dd></div>
      <div class="metric"><dt>Lines added</dt><dd class="positive">+${numberFormat.format(session.linesAdded)}</dd></div>
      <div class="metric"><dt>Lines removed</dt><dd class="negative">−${numberFormat.format(session.linesRemoved)}</dd></div>
    </dl>
    <div class="recap-content">
      <section class="panel files-panel" aria-labelledby="files-heading">
        <h2 id="files-heading">Files changed</h2>
        <p class="panel-message">Session Changes show the differences in saved file contents between the start and end of the session.</p>
        ${session.files.length ? `<table class="file-table">
          <thead><tr><th scope="col">Path</th><th scope="col" class="numeric">Added</th><th scope="col" class="numeric">Removed</th></tr></thead>
          <tbody>${session.files.map(fileRow).join('')}</tbody>
        </table>` : '<p class="panel-message">The saved files were the same at start and stop.</p>'}
      </section>
      <section class="panel card-panel" aria-labelledby="card-heading">
        <h2 id="card-heading">Stats PNG</h2>
        <img class="card-preview" src="${card}" alt="Stats PNG for ${htmlText(session.repositoryName)}" width="${statsPngWidth}" height="${statsPngHeight}">
        <a class="button download" href="${card}?download=1"><span aria-hidden="true">↓</span> Download PNG</a>
      </section>
    </div>
    <details class="delete-session">
      <summary>Delete session</summary>
      <form method="post" action="/sessions/${session.id}/delete${htmlText(historyHref.slice(1))}">
        <input type="hidden" name="token" value="${deleteToken}">
        <p>Remove this session from your activity history?</p>
        <button type="submit" class="button destructive">Delete session</button>
      </form>
    </details>
  `);
}

export function missingPage(historyHref: string): string {
  return layout('Session unavailable', `
    <a class="back-link" href="${htmlText(historyHref)}">← Activity history</a>
    <div class="page-heading"><h1>Session unavailable</h1></div>
    <p class="subheading">This activity is no longer in your history.</p>
  `);
}
