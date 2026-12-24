// @vitest-environment jsdom

import { Component, act, createElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { redirect } from 'next/navigation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppointmentNotesEditor } from '@/app/(app)/calendar/AppointmentNotesEditor';

const { save, load, refresh } = vi.hoisted(() => ({
  save: vi.fn(), load: vi.fn(), refresh: vi.fn(),
}));
vi.mock('@/app/(app)/calendar/appointment-repair-actions', () => ({
  setAppointmentNotesAction: save,
  loadLatestAppointmentNotesAction: load,
}));
vi.mock('next/navigation', async (orig) => ({ ...(await orig<object>()), useRouter: () => ({ refresh }) }));

const appointmentId = 'c0d8c6b8-da6a-4a05-a756-6f138d8c1336';

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(notes: string | null) {
  await act(async () => root.render(createElement(AppointmentNotesEditor, { appointmentId, notes })));
}
function button(label: string) {
  const match = [...host.querySelectorAll('button')].find((item) => item.textContent === label);
  if (!match) throw new Error(`Missing button ${label}`);
  return match;
}
function textarea() {
  const input = host.querySelector('textarea');
  if (!input) throw new Error('Missing notes editor');
  return input;
}
async function click(label: string) {
  await act(async () => button(label).click());
}
async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(textarea(), value);
    textarea().dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('appointment note editing across a refresh or concurrent save', () => {
  it('keeps the snapshot and draft until the editor reviews and accepts the current saved notes', async () => {
    save.mockResolvedValueOnce({ ok: false, code: 'notes_changed', error: 'These notes changed.' });
    save.mockResolvedValueOnce({ ok: true });
    load.mockResolvedValueOnce({ ok: true, notes: 'Colleague’s saved notes' });
    await render('Opening snapshot  ');
    await click('Edit');
    await type('My draft');
    await render('Newer background props');
    await click('Save notes');
    expect(save).toHaveBeenNthCalledWith(1, { appointmentId, notes: 'My draft', expectedNotes: 'Opening snapshot  ' });
    expect(textarea().value).toBe('My draft');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('These notes changed.');
    expect(load).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(button('Save notes').disabled).toBe(true);
    await click('Load latest saved notes');
    expect(load).toHaveBeenCalledExactlyOnceWith(appointmentId);
    expect(host.textContent).toContain('Colleague’s saved notes');
    expect(textarea().value).toBe('My draft');
    expect(button('Save notes').disabled).toBe(true);
    await click('Use latest notes as base');
    expect(save).toHaveBeenCalledTimes(1);
    await type('My draft with colleague’s changes');
    await render('Even newer background props');
    await click('Save notes');
    expect(save).toHaveBeenNthCalledWith(2, { appointmentId, notes: 'My draft with colleague’s changes', expectedNotes: 'Colleague’s saved notes' });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('keeps the draft on a failed reload and preserves an explicitly reviewed null snapshot', async () => {
    save.mockResolvedValueOnce({ ok: false, code: 'notes_changed', error: 'These notes changed.' });
    save.mockResolvedValueOnce({ ok: true });
    load.mockResolvedValueOnce({ ok: false, error: 'Could not load notes.' });
    load.mockResolvedValueOnce({ ok: true, notes: null });
    await render('Initial notes');
    await click('Edit');
    await type('Keep this draft');
    await click('Save notes');
    await click('Load latest saved notes');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not load notes.');
    expect(textarea().value).toBe('Keep this draft');
    expect(button('Save notes').disabled).toBe(true);
    await click('Load latest saved notes');
    expect(host.textContent).toContain('No notes are currently saved.');
    await click('Use latest notes as base');
    await click('Save notes');
    expect(save).toHaveBeenNthCalledWith(2, { appointmentId, notes: 'Keep this draft', expectedNotes: null });
  });

  it('keeps a null opening snapshot when a refresh adds saved notes', async () => {
    save.mockResolvedValueOnce({ ok: false, code: 'notes_changed', error: 'These notes changed.' });
    await render(null);
    await click('Add notes');
    await type('My first draft');
    await render('Notes another editor saved');
    await click('Save notes');
    expect(save).toHaveBeenCalledExactlyOnceWith({ appointmentId, notes: 'My first draft', expectedNotes: null });
    expect(textarea().value).toBe('My first draft');
    expect(button('Save notes').disabled).toBe(true);
  });

  it('captures the latest visible notes when editing is reopened after cancelling', async () => {
    save.mockResolvedValueOnce({ ok: true });
    await render('Original saved notes');
    await click('Edit');
    await type('Draft I cancel');
    await render('Latest visible saved notes');
    await click('Cancel');
    await click('Edit');
    expect(textarea().value).toBe('Latest visible saved notes');
    await type('Reviewed draft');
    await render('A later background refresh');
    await click('Save notes');
    expect(save).toHaveBeenCalledExactlyOnceWith({ appointmentId, notes: 'Reviewed draft', expectedNotes: 'Latest visible saved notes' });
  });
});

class Boundary extends Component<{ children?: ReactNode }, { error: { digest?: string } | null }> {
  state = { error: null as { digest?: string } | null };
  static getDerivedStateFromError(error: { digest?: string }) { return { error }; }
  render() { return this.state.error ? createElement('p', { 'data-boundary': this.state.error.digest ?? 'crash' }) : this.props.children; }
}

describe('an appointment note request that rejects', () => {
  const open = async () => {
    await act(async () => root.render(createElement(Boundary, null, createElement(AppointmentNotesEditor, { appointmentId, notes: 'Saved' }))));
    await click('Edit');
    await type('Typed note');
  };
  const lost = new TypeError('Failed to fetch');
  const signedOut = new Error('An unexpected response was received from the server.');

  it.each([['a lost connection', lost, /may not have saved/], ['a sign-in page instead of an answer', signedOut, /did not save.*signed in/]])('keeps the text when saving meets %s, and Save works again', async (_name, error, message) => {
    save.mockRejectedValueOnce(error).mockResolvedValueOnce({ ok: true });
    await open();
    await click('Save notes');
    expect(host.querySelector('[data-boundary]')).toBeNull();
    expect(textarea().value).toBe('Typed note');
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(message);
    await click('Save notes');
    expect(save).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it.each([['a lost connection', lost], ['a sign-in page instead of an answer', signedOut]])('keeps the text when loading the latest notes meets %s', async (_name, error) => {
    save.mockResolvedValueOnce({ ok: false, code: 'notes_changed', error: 'These notes changed.' });
    load.mockRejectedValueOnce(error);
    await open();
    await click('Save notes');
    await click('Load latest saved notes');
    expect(host.querySelector('[data-boundary]')).toBeNull();
    expect(textarea().value).toBe('Typed note');
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/Could not load the latest saved notes/);
    expect(button('Load latest saved notes').disabled).toBe(false);
  });

  it('lets a Next.js redirect through', async () => {
    save.mockImplementationOnce(async () => redirect('/login'));
    await open();
    await click('Save notes');
    expect(host.querySelector<HTMLElement>('[data-boundary]')?.dataset.boundary).toMatch(/^NEXT_REDIRECT;.*\/login/);
  });
});
