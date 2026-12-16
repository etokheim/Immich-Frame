import { describe, expect, it, vi } from 'vitest';
import { ApiError, httpApi } from '../src/api.js';

const token = 'fixture-display';
const asset = 'photo id/with spaces';

describe('hide photo HTTP client', () => {
  it('posts the photo id as a single encoded path segment', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, {status:204}));
    await httpApi(token, '/api', fetch).hidePhoto(asset);
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/f/fixture-display/photo/photo%20id%2Fwith%20spaces/hide', expect.objectContaining({method:'POST'}));
  });

  it('never issues the request in preview mode', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    await httpApi(token, '/api', fetch, true).hidePhoto(asset);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('propagates a server failure so focus can offer a retry', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({error:'rate_limited'}, {status:429}));
    await expect(httpApi(token, '/api', fetch).hidePhoto(asset)).rejects.toEqual(new ApiError(429, 'rate_limited'));
  });
});
