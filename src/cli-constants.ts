export const CLI_COMMANDS = {
  start: 'start',
  status: 'status',
  stop: 'stop',
  dashboard: 'dashboard',
} as const;

export const CLI_FLAGS = {
  help: '--help',
  shortHelp: '-h',
  noOpen: '--no-open',
} as const;
