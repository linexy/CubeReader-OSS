import { parseArgs } from 'node:util';
import { readConfig } from './config';
import { RestoreService } from './maintenance/RestoreService';

const usage = [
  'CubeReader offline maintenance (stop the server first)',
  '  check-config',
  '  verify --source /path/to/backup',
  '  restore --source /path/to/backup [--resume]',
  '  cancel-restore --id <restoreId>  (before replacement starts)',
  '  cleanup-restore --id <restoreId> (after successful acceptance)',
].join('\n');

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      source: { type: 'string' },
      id: { type: 'string' },
      resume: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [command] = positionals;
  if (values.help || !command) process.stdout.write(usage + '\n');
  else {
    if (positionals.length !== 1) throw new Error('Expected one maintenance command');
    const config = readConfig();
    if (command === 'check-config') {
      if (values.source || values.id || values.resume) throw new Error('Unexpected options');
      process.stdout.write(
        JSON.stringify({ status: 'valid', authentication: Boolean(config.password) }) + '\n',
      );
    } else {
      if (process.env.READER_DATA_LOCK_HELD !== '1')
        throw new Error('Run maintenance through pnpm maintenance or the Docker entrypoint');
      const service = new RestoreService(config.dataDir, async (phase) => {
        process.stderr.write(JSON.stringify({ event: 'restore.phase', phase }) + '\n');
      });
      let result: unknown;
      if ((command === 'verify' || command === 'restore') && values.source && !values.id) {
        if (command === 'verify' && values.resume) throw new Error('--resume is only for restore');
        result =
          command === 'verify'
            ? await service.verify(values.source)
            : await service.restore(values.source, values.resume);
      } else if (
        (command === 'cleanup-restore' || command === 'cancel-restore') &&
        values.id &&
        !values.source &&
        !values.resume
      ) {
        result =
          command === 'cleanup-restore'
            ? await service.cleanup(values.id)
            : await service.cancel(values.id);
      } else throw new Error(usage);
      process.stdout.write(JSON.stringify(result) + '\n');
    }
  }
} catch (error) {
  process.stderr.write(
    JSON.stringify({
      status: 'error',
      message: error instanceof Error ? error.message : 'Maintenance failed',
    }) + '\n',
  );
  process.exitCode = 1;
}
