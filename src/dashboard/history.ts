import { createHash } from 'node:crypto';

import type { SessionSummary } from '../activity.ts';

export type HistoryFilters = {
  repository?: string;
  from?: string;
  to?: string;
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
  filters: HistoryFilters;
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

export function readHistoryFilters(params: URLSearchParams): HistoryFilters {
  const repository = params.get('repository');
  return {
    repository: repository && /^[a-f0-9]{64}$/.test(repository) ? repository : undefined,
    from: readDate(params.get('from')),
    to: readDate(params.get('to')),
  };
}

export function historyQuery({ repository, from, to }: HistoryFilters): string {
  const params = new URLSearchParams();
  if (repository) params.set('repository', repository);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  return params.size ? '?' + params : '';
}

export function localDate(timestamp: number): string {
  const date = new Date(timestamp);
  return [String(date.getFullYear()).padStart(4, '0'), String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')].join('-');
}

export function selectHistory(sessions: SessionSummary[], filters: HistoryFilters): HistorySelection {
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
    filters,
    repositories: [...repositories.values()].sort((a, b) => a.name.localeCompare(b.name) || a.context.localeCompare(b.context)),
    sessions: entries.filter(({ session, repository }) => {
      if (filters.repository && repository.id !== filters.repository) return false;
      if (!filters.from && !filters.to) return true;
      const date = localDate(session.startedAt);
      return (!filters.from || date >= filters.from) && (!filters.to || date <= filters.to);
    }),
    hasSessions: sessions.length > 0,
  };
}
