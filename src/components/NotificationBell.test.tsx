// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { NotificationBell } from './NotificationBell.js';
import { NotificationProvider, type NotificationState } from './NotificationProvider.js';

// The plain bell's markup, for unreadCount 0 and 3: as in 0.52.2, plus the 44px
// hit area (0.54.0), which also moved the badge to keep it on the icon's corner.
const BELL_STYLE =
  'position:relative;box-sizing:border-box;min-width:44px;min-height:44px;display:inline-flex;align-items:center;justify-content:center;background:transparent;border:none;cursor:pointer;padding:0.35rem;color:var(--cloistr-text-muted, #888);line-height:1';
const ICON =
  '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 2a5 5 0 0 0-5 5c0 4-2 5-2 5h14s-2-1-2-5a5 5 0 0 0-5-5"></path><path d="M8.5 17a1.5 1.5 0 0 0 3 0"></path></svg>';
const BADGE_STYLE =
  'position:absolute;top:8px;right:6px;min-width:16px;height:16px;border-radius:8px;background:var(--cloistr-accent, #a78bfa);color:#fff;font-size:10px;font-weight:600;display:flex;align-items:center;justify-content:center;padding:0 4px;line-height:1';
const BEFORE_0 = `<button type="button" class="cloistr-notification-bell" aria-label="No unread notifications" style="${BELL_STYLE}">${ICON}</button>`;
const BEFORE_3 = `<button type="button" class="cloistr-notification-bell" aria-label="3 unread notifications" style="${BELL_STYLE}">${ICON}<span class="cloistr-notification-badge" aria-hidden="true" style="${BADGE_STYLE}">3</span></button>`;

function markup(value: NotificationState) {
  return renderToStaticMarkup(h(NotificationProvider, { value, children: h(NotificationBell) }));
}

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

function mount(value: NotificationState): HTMLElement {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(h(NotificationProvider, { value, children: h(NotificationBell) })));
  return host.querySelector('.cloistr-notification-bell') as HTMLElement;
}

/** Click the bell; returns whether the browser would still follow the link. */
function click(el: HTMLElement, init: MouseEventInit = {}): boolean {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
  act(() => {
    el.dispatchEvent(event);
  });
  return !event.defaultPrevented;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe('NotificationBell', () => {
  it('renders nothing when no provider is mounted', () => {
    expect(renderToStaticMarkup(h(NotificationBell))).toBe('');
  });

  it('renders the bell and badge under a provider', () => {
    expect(markup({ unreadCount: 3 })).toContain('3 unread notifications');
  });

  it('with neither href nor onOpen, renders the plain button', () => {
    expect(markup({ unreadCount: 0 })).toBe(BEFORE_0);
    expect(markup({ unreadCount: 3 })).toBe(BEFORE_3);
  });

  it.each([
    ['plain button', {}],
    ['link', { href: '/notifications' }],
    ['button with onOpen', { onOpen: () => {} }],
  ])('as a %s, has a hit area of at least 44x44 px', (_kind, extra) => {
    const el = mount({ unreadCount: 2, ...extra });
    const style = getComputedStyle(el);
    // border-box: padding counts inside the minimum, so the box is never smaller.
    expect(style.boxSizing).toBe('border-box');
    expect(parseFloat(style.minWidth)).toBeGreaterThanOrEqual(44);
    expect(parseFloat(style.minHeight)).toBeGreaterThanOrEqual(44);
    expect(style.display).toBe('inline-flex');
    // The icon itself stays 20px.
    expect(el.querySelector('svg')?.getAttribute('width')).toBe('20');
  });

  it('with href, renders a link to it with the same label, icon and badge', () => {
    const el = mount({ unreadCount: 3, href: '/notifications' });
    expect(el.tagName).toBe('A');
    expect(el.getAttribute('href')).toBe('/notifications');
    expect(el.getAttribute('aria-label')).toBe('3 unread notifications');
    expect(el.querySelector('svg')).not.toBeNull();
    expect(el.querySelector('.cloistr-notification-badge')?.textContent).toBe('3');
    expect(host!.querySelector('button')).toBeNull();
    // A link with no onOpen navigates normally.
    expect(click(el)).toBe(true);
  });

  it('with href and onOpen, a click calls onOpen and does not follow the link', () => {
    const onOpen = vi.fn();
    const el = mount({ unreadCount: 1, href: '/notifications', onOpen });
    expect(click(el)).toBe(false);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('with href and onOpen, a click meant for a new tab or window follows the link instead', () => {
    const onOpen = vi.fn();
    const el = mount({ unreadCount: 1, href: '/notifications', onOpen });
    expect(click(el, { ctrlKey: true })).toBe(true);
    expect(click(el, { metaKey: true })).toBe(true);
    expect(click(el, { shiftKey: true })).toBe(true);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('with onOpen only, the bell stays a button and a click calls onOpen', () => {
    const onOpen = vi.fn();
    const el = mount({ unreadCount: 0, onOpen });
    expect(el.tagName).toBe('BUTTON');
    expect(el.getAttribute('type')).toBe('button');
    click(el);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
