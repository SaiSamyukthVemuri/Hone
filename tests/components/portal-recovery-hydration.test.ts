// @vitest-environment jsdom

import { act, createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { hydrateRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { RequestNewLink } from '@/app/portal/verify/[token]/RequestNewLink';

vi.mock('@/app/portal/verify/[token]/actions', () => ({
  requestReplacementPortalLink: vi.fn(async () => 'requested'),
}));

it('prevents a native recovery POST until its no-referrer page has hydrated', async () => {
  const page = createElement(RequestNewLink, { token: 'SyntheticRecoveryToken'.padEnd(43, '0') });
  const host = document.createElement('div');
  host.innerHTML = renderToString(page);
  document.body.appendChild(host);
  const button = host.querySelector('button');
  if (!button) throw new Error('Missing recovery submit button');

  const previous = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let root: ReturnType<typeof hydrateRoot> | undefined;
  try {
    expect(button.disabled).toBe(true);
    await act(async () => { root = hydrateRoot(host, page); });
    expect(host.querySelector('button')).toBe(button);
    expect(button.disabled).toBe(false);
  } finally {
    await act(async () => root?.unmount());
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: previous });
    host.remove();
  }
});
