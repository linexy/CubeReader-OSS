import { mkdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';

const dataDir = path.resolve(process.env.DATA_DIR || '/data');
await mkdir(dataDir, { recursive: true, mode: 0o750 });
const args = process.argv.slice(2);
if (!args.length) throw new Error('Usage: with-data-lock.mjs <node entry> [arguments]');
const lockFile = path.join(dataDir, '.reader.lock');
const env = { ...process.env, DATA_DIR: dataDir, READER_DATA_LOCK_HELD: '1' };
// macOS ships Python; production Linux uses the image's util-linux flock.
const python =
  'import os,sys,fcntl\nf=open(sys.argv[1],"a")\ntry: fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)\nexcept BlockingIOError: sys.exit("CubeReader data directory is already in use")\nos.set_inheritable(f.fileno(),True)\nos.execvpe(sys.argv[2],sys.argv[2:],os.environ)\n';
const child =
  process.platform === 'darwin'
    ? spawn('python3', ['-c', python, lockFile, process.execPath, ...args], {
        stdio: 'inherit',
        env,
      })
    : spawn('flock', ['--nonblock', '--no-fork', lockFile, process.execPath, ...args], {
        stdio: 'inherit',
        env,
      });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('error', (error) => {
  process.stderr.write(`Cannot acquire data lock: ${error.message}\n`);
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
