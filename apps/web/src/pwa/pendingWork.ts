const pending = new Set<string>();
let appUpdatePreparing = false;
const preparations = new Set<() => void>();

/** Synchronous input gate; existing writes must still be allowed to finish. */
export function isAppUpdatePreparing(): boolean {
  return appUpdatePreparing;
}

export function setAppUpdatePreparing(preparing: boolean): void {
  appUpdatePreparing = preparing;
  if (preparing) for (const prepare of preparations) prepare();
}

/** Pause media and synchronously save its local position before update ACK evaluation. */
export function onAppUpdatePreparation(prepare: () => void): () => void {
  preparations.add(prepare);
  return () => {
    preparations.delete(prepare);
  };
}

export function setPendingWork(key: string, value: boolean): void {
  if (value) pending.add(key);
  else pending.delete(key);
}
export function canApplyUpdate(): boolean {
  return pending.size === 0;
}
