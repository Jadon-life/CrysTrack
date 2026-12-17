import type { ReactNode } from 'react';

/** Auth owns its glass effect instead of inheriting the retired card system. */
export function AuthPanel({ children, variant }: { children: ReactNode; variant?: 'preview' | 'recovery' }) {
  return (
    <div
      className={variant ? `auth-card auth-card--${variant}` : 'auth-card'}
      style={{ backdropFilter: 'blur(28px) saturate(1.12)', WebkitBackdropFilter: 'blur(28px) saturate(1.12)', backgroundColor: 'rgba(15,28,34,.78)' }}
    >
      {children}
    </div>
  );
}
