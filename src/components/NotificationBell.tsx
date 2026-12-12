import type { CSSProperties, MouseEvent } from 'react';
import { useNotifications } from './NotificationProvider.js';

// A 44x44 px hit area (the minimum tap target), as the header's other
// controls have; the 20px icon is unchanged, so the header looks the same.
export const BELL_HIT_AREA_PX = 44;

const bellStyle: CSSProperties = {
  position: 'relative',
  boxSizing: 'border-box',
  minWidth: `${BELL_HIT_AREA_PX}px`,
  minHeight: `${BELL_HIT_AREA_PX}px`,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'transparent',
  border: 'none',
  cursor: 'pointer',
  padding: '0.35rem',
  color: 'var(--cloistr-text-muted, #888)',
  lineHeight: 1,
};

/** A click the browser would open somewhere else (new tab, window, download). */
function opensElsewhere(event: MouseEvent): boolean {
  return event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

/**
 * The header's notification bell.
 *
 * - `href` set: the bell is a link to it.
 * - `onOpen` set: a click calls it. With `href` as well, a plain click calls
 *   `onOpen` instead of following the link (single-page navigation), while a
 *   click meant for a new tab or window still opens the link there.
 * - Neither set: a plain button, as before.
 */
export function NotificationBell() {
  const state = useNotifications();
  if (!state) return null;

  const { unreadCount, href, onOpen } = state;
  const label =
    unreadCount > 0
      ? `${unreadCount} unread notification${unreadCount === 1 ? '' : 's'}`
      : 'No unread notifications';

  const content = (
    <>
      <svg
        width="20"
        height="20"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M10 2a5 5 0 0 0-5 5c0 4-2 5-2 5h14s-2-1-2-5a5 5 0 0 0-5-5" />
        <path d="M8.5 17a1.5 1.5 0 0 0 3 0" />
      </svg>
      {unreadCount > 0 && (
        <span
          className="cloistr-notification-badge"
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: '8px',
            right: '6px',
            minWidth: '16px',
            height: '16px',
            borderRadius: '8px',
            background: 'var(--cloistr-accent, #a78bfa)',
            color: '#fff',
            fontSize: '10px',
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '0 4px',
            lineHeight: 1,
          }}
        >
          {unreadCount > 99 ? '99+' : unreadCount}
        </span>
      )}
    </>
  );

  if (href) {
    return (
      <a
        href={href}
        className="cloistr-notification-bell"
        aria-label={label}
        style={{ ...bellStyle, textDecoration: 'none' }}
        onClick={
          onOpen
            ? (event) => {
                if (opensElsewhere(event)) return;
                event.preventDefault();
                onOpen();
              }
            : undefined
        }
      >
        {content}
      </a>
    );
  }

  return (
    <button
      type="button"
      className="cloistr-notification-bell"
      aria-label={label}
      style={bellStyle}
      onClick={onOpen ? () => onOpen() : undefined}
    >
      {content}
    </button>
  );
}
