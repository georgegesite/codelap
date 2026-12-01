import { createHash } from 'node:crypto';

import type { SessionSummary } from '../activity.ts';

type HistoryDates = {
  from?: string;
  to?: string;
};

export type HistoryView = { repository?: string; dates: HistoryDates } & (
  | { mode: 'history'; week?: HistoryWeek }
  | { mode: 'weekly'; week: HistoryWeek }
);

type HistoryWeek = {
  from: string;
  to: string;
  previous?: string;
  next?: string;
};

export type HistoryRepository = {
  id: string;
  name: string;
  context: string;
};

type HistorySession = {
  session: SessionSummary;
  repository: HistoryRepository;
};

export type HistorySelection = {
  repositories: HistoryRepository[];
  sessions: HistorySession[];
  hasSessions: boolean;
};

function readDate(value: string | null): string | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(value);
  if (!Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value) return value;
  return undefined;
}

export function readHistoryView(params: URLSearchParams): HistoryView {
  const repository = params.get('repository');
  const weekDate = readDate(params.get('week'));
  const requestedWeek = weekDate && weekOf(weekDate);
  const week = requestedWeek && readDate(requestedWeek.from) && readDate(requestedWeek.to) ? requestedWeek : undefined;
  const selection = {
    repository: repository && /^[a-f0-9]{64}$/.test(repository) ? repository : undefined,
    dates: {
      from: readDate(params.get('from')),
      to: readDate(params.get('to')),
    },
  };
  return week && params.get('view') !== 'history'
    ? { ...selection, mode: 'weekly', week }
    : { ...selection, mode: 'history', week };
}

export function historyQuery({ repository, dates: { from, to }, mode, week }: HistoryView): string {
  const params = new URLSearchParams();
  if (repository) params.set('repository', repository);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (week) {
    params.set('week', week.from);
    // A week in the URL opens Weekly review unless Session history is selected explicitly.
    if (mode === 'history') params.set('view', 'history');
  }
  return params.size ? '?' + params : '';
}

export function localDate(timestamp: number): string {
  const date = new Date(timestamp);
  return [String(date.getFullYear()).padStart(4, '0'), String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')].join('-');
}

function offsetDate(date: Date, days: number): string {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().split('T')[0];
}

export function weekOf(localDay: string): HistoryWeek {
  // Work with calendar dates at UTC midnight so daylight saving does not shift the week.
  const date = new Date(localDay);
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  return {
    from: offsetDate(date, 0),
    to: offsetDate(date, 6),
    previous: readDate(offsetDate(date, -7)),
    next: readDate(offsetDate(date, 13)) ? offsetDate(date, 7) : undefined,
  };
}

export function selectHistory(sessions: SessionSummary[], view: HistoryView): HistorySelection {
  const { from, to } = view.mode === 'weekly' ? view.week : view.dates;
  const repositories = new Map<string, HistoryRepository>();
  const nameCounts = new Map<string, number>();
  const entries = sessions.map((session) => {
    const { repositoryName: name, repositoryRoot: root } = session;
    const key = root === null ? `unknown:${name}` : `checkout:${root}`;
    let repository = repositories.get(key);
    if (!repository) {
      repository = {
        id: createHash('sha256').update(key).digest('hex'),
        name,
        context: root ?? 'Checkout unknown',
      };
      repositories.set(key, repository);
      nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    }
    return { session, repository };
  });

  for (const [key, repository] of repositories) {
    if (key.startsWith('checkout:') && nameCounts.get(repository.name) === 1) repository.context = '';
  }

  return {
    repositories: [...repositories.values()].sort((a, b) => a.name.localeCompare(b.name) || a.context.localeCompare(b.context)),
    sessions: entries.filter(({ session, repository }) => {
      if (view.repository && repository.id !== view.repository) return false;
      if (!from && !to) return true;
      const date = localDate(session.startedAt);
      return (!from || date >= from) && (!to || date <= to);
    }),
    hasSessions: sessions.length > 0,
  };
}

type RepositoryTotals = {
  repository: HistoryRepository;
  count: number;
  time: number;
};

export function summarizeWeek(selection: HistorySelection): { time: number; repositories: RepositoryTotals[] } {
  let time = 0;
  const totals = new Map<string, RepositoryTotals>();
  for (const { session, repository } of selection.sessions) {
    const duration = Math.max(0, session.stoppedAt - session.startedAt);
    time += duration;
    const previous = totals.get(repository.id);
    totals.set(repository.id, {
      repository,
      count: (previous?.count ?? 0) + 1,
      time: (previous?.time ?? 0) + duration,
    });
  }
  const repositories = selection.repositories.flatMap(({ id }) => {
    const entry = totals.get(id);
    return entry ? [entry] : [];
  });
  return { time, repositories };
}
