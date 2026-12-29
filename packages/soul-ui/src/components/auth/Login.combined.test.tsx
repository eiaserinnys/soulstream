// @vitest-environment happy-dom
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createI18n } from '@soulstream/i18n';
import { expect, it, vi } from 'vitest';
import { AuthProvider } from '../../providers/AuthProvider';
import { AuthGate } from './AuthGate';

it('offers password alongside Tailscale and logs in with it', async () => {
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  let authenticated = false;
  const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/auth/config') return Response.json({ authEnabled: true, devModeEnabled: false, passwordLoginEnabled: true, tailscaleAuthEnabled: true });
    if (url === '/api/auth/status') return Response.json({ authenticated, user: authenticated ? { email: 'owner@local', name: 'Owner' } : null });
    if (url === '/api/auth/password-login') {
      expect(JSON.parse(String(init?.body))).toEqual({ password: 'test-password' });
      authenticated = true;
      return Response.json({ success: true });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchStub);
  try {
    flushSync(() => root.render(createElement(I18nextProvider, { i18n: createI18n('en') }, createElement(AuthProvider, null,
      createElement(AuthGate, { children: createElement('div', { 'data-testid': 'dashboard' }, 'dashboard') })))));
    await vi.waitFor(() => expect(host.querySelector('[data-testid="password-login-input"]')).not.toBeNull());
    expect(host.textContent).toContain('Tailscale');
    const input = host.querySelector<HTMLInputElement>('[data-testid="password-login-input"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'test-password');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(host.querySelector('[data-testid="dashboard"]')).not.toBeNull());
    expect(fetchStub).toHaveBeenCalledWith('/api/auth/password-login', expect.objectContaining({ method: 'POST' }));
  } finally { flushSync(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
