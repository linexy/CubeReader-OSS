#!/bin/sh
set -e

if [ -z "$DATA_DIR" ]; then
  DATA_DIR=/data
  export DATA_DIR
fi

# Parse exactly the same configuration as the server before touching the data.
node /app/apps/server/dist/maintenance.js check-config >/dev/null
if [ ! -d "$DATA_DIR" ] || [ -L "$DATA_DIR" ] || [ ! -r "$DATA_DIR" ] || [ ! -w "$DATA_DIR" ]; then
  echo "DATA_DIR must be a readable, writable real directory: $DATA_DIR (UID=$(id -u), GID=$(id -g))" >&2
  exit 1
fi
if [ -L "$DATA_DIR/.reader.lock" ]; then
  echo "Refusing a symbolic data lock: $DATA_DIR/.reader.lock" >&2
  exit 1
fi
export READER_DATA_LOCK_HELD=1
# Keep the lock inode and let the kernel release it on exit. Exit 73 means in use.
exec flock --nonblock --no-fork --conflict-exit-code 73 "$DATA_DIR/.reader.lock" "$@"
