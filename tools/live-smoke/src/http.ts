export function requests(base: string) {
  let cookie: string | undefined;
  return async (path: string, expected: number, method = 'GET', data?: unknown) => {
    const response = await fetch(base + path, {method, signal:AbortSignal.timeout(60_000), headers:{...(cookie ? {Cookie:cookie} : {}),
      ...(data === undefined ? {} : {'Content-Type':'application/json'})}, body:data === undefined ? undefined : JSON.stringify(data)});
    const next = response.headers.get('Set-Cookie')?.split(';')[0];
    if (next) cookie = next;
    if (response.status !== expected) {
      const payload = await response.json().catch(() => null) as { error?: unknown; detail?: unknown } | null;
      const code = typeof payload?.error === 'string' && /^[a-z_]+$/.test(payload.error) ? ` (${payload.error})` : '';
      const detail = typeof payload?.detail === 'string' && /^(Missing required permission: [a-z.]+|Immich returned HTTP \d+|Could not read the Immich response)$/.test(payload.detail) ? `: ${payload.detail}` : '';
      throw new Error(`${method} ${path.replace(/\/api\/f\/[^/]+/, '/api/f/[redacted]')} returned ${response.status}, expected ${expected}${code}${detail}`);
    }
    return response;
  };
}
