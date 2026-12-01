try {
  const port = process.env.PORT || '8787';
  const response = await fetch('http://127.0.0.1:' + port + '/api/v1/health', {
    signal: AbortSignal.timeout(4000),
  });
  const body = await response.json();
  process.exitCode = response.ok && body.data?.status === 'ok' ? 0 : 1;
} catch {
  process.exitCode = 1;
}
