import type { Config } from '../config';

export type Logger = (
  level: 'debug' | 'info' | 'warn' | 'error',
  event: string,
  fields?: Record<string, string | number | boolean | null>,
) => void;
export function createLogger(level: Config['logLevel']): Logger {
  const levels = { debug: 0, info: 1, warn: 2, error: 3, silent: 4 };
  return (severity, event, fields = {}) => {
    if (levels[severity] < levels[level]) return;
    process.stdout.write(
      `${JSON.stringify({ time: new Date().toISOString(), level: severity, event, ...fields })}\n`,
    );
  };
}
