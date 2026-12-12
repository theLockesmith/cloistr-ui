import { createContext, useContext, type ReactNode } from 'react';

export interface NotificationState {
  unreadCount: number;
  /** Where the bell leads. When set, the bell is a link. */
  href?: string;
  /** Called when the bell is clicked. With `href`, a plain click calls this instead of following the link. */
  onOpen?: () => void;
}

const NotificationContext = createContext<NotificationState | null>(null);

export function useNotifications(): NotificationState | null {
  return useContext(NotificationContext);
}

export interface NotificationProviderProps {
  value: NotificationState;
  children: ReactNode;
}

export function NotificationProvider({ value, children }: NotificationProviderProps) {
  return (
    <NotificationContext.Provider value={value}>
      {children}
    </NotificationContext.Provider>
  );
}
