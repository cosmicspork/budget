import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { me } from './api';

describe('me', () => {
  const fetching = spyOn(globalThis, 'fetch');
  afterEach(() => fetching.mockReset());

  it('returns who is signed in', async () => {
    fetching.mockResolvedValue(Response.json({ email: 'sam@example.test', name: 'sam' }));
    expect(await me()).toEqual({ email: 'sam@example.test', name: 'sam' });
  });

  it('fails when the Worker refuses, rather than showing the refusal as a person', async () => {
    fetching.mockResolvedValue(new Response('Forbidden\n', { status: 403 }));
    expect(me()).rejects.toThrow('403');
  });
});
