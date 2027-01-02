'use client';

import React, { createContext, useContext, useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { isRestrictedPreview, previewMode } from '@/lib/preview/mode';
import { User } from '@supabase/supabase-js';
import { pendingCount, setOfflineOwner } from '@/lib/offline-first';
import { disablePushNotifications } from '@/lib/push';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  signOut: () => Promise<void>;
  refreshUser: () => Promise<User | null>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  signOut: async () => {},
  refreshUser: async () => null,
});

function purgeAttendanceKeys(keepOwner: string | null) {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('crystrack-attendance-') && !(keepOwner && key.startsWith(`crystrack-attendance-${keepOwner}-`))) localStorage.removeItem(key);
    }
  } catch { /* storage unavailable */ }
}

export function useAuth() {
  return useContext(AuthContext);
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const transition = React.useRef(0);
  const lastOwner = React.useRef<string | null>(null);

  const supabase = React.useMemo(() => isRestrictedPreview() ? null : createClient(), []);

  const refreshUser = React.useCallback(async () => {
    if (!supabase) {
      // Lazy: demo identity must not ship in the production bundle.
      const demoUser = previewMode() === 'preview-demo' ? (await import('@/lib/preview/identity')).DEMO_USER as User : null;
      setUser(demoUser);
      return demoUser;
    }
    const epoch=transition.current;
    try {
      const {
        data: { user: refreshedUser },
        error,
      } = await supabase.auth.getUser();

      if (error) {
        console.error('Auth refresh failed:', error);
        return null;
      }

      if(epoch!==transition.current) return null;
      setUser(refreshedUser ?? null);
      return refreshedUser ?? null;
    } catch (error) {
      console.error('Auth refresh failed:', error);
      return null;
    }
  }, [supabase]);

  useEffect(() => {
    const invalidate=()=>{ ++transition.current; };
    const epoch=transition.current;
    const initialize = async () => {
      // Render from the locally stored session first: getSession() reads
      // device storage and needs no network, so a slow connection can no
      // longer hold the whole app on a spinner. The server-validated
      // getUser() refresh runs right after in the background; every API
      // route still verifies the session server-side, so this only
      // affects how fast the shell paints, never who is trusted.
      if (supabase) {
        try {
          // getSession() can still hit the network to refresh an expired
          // token; cap it so a hanging EU round-trip can never hold the
          // shell on a spinner (Nigeria loading-forever report).
          const sessionResult = await Promise.race([
            supabase.auth.getSession(),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
          ]);
          const session = sessionResult?.data.session;
          if (session?.user && epoch===transition.current) setUser(session.user);
        } catch {
          // Fall through to the network refresh below.
        }
      }
      if (!supabase) await refreshUser(); // demo identity resolves before routing
      setLoading(false);
      if (supabase) void refreshUser();
    };

    void initialize();

    if (!supabase) return;
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      ++transition.current;
      const nextOwner=session?.user.id??null;
      if(_event==='SIGNED_OUT'||(lastOwner.current&&lastOwner.current!==nextOwner)){void disablePushNotifications(lastOwner.current);purgeAttendanceKeys(nextOwner);window.dispatchEvent(new Event('crystrack-auth-owner-changed'));}
      setOfflineOwner(nextOwner);
      lastOwner.current=nextOwner;
      setUser(session?.user ?? null);
    });

    return () => { invalidate(); listener.subscription.unsubscribe(); };
  }, [refreshUser, supabase]);

  // Offline-first engine follows the signed-in owner: device cache/outbox
  // are locked on sign-out and restored only after server verification.
  // Wait for the local session check so a slow start never purges data
  // that belongs to the user who is about to be restored.
  useEffect(() => {
    if (!loading) setOfflineOwner(user?.id ?? null);
  }, [loading, user?.id]);

  const signOut = async () => {
    if (!supabase) return; // No real session exists in the synthetic demo.
    if(!window.dispatchEvent(new Event('crystrack-before-signout',{cancelable:true})))return;
    // Sign-out locks changes. Only explicit device deletion discards them.
    const epoch=transition.current;
    const pending = await pendingCount();
    if (epoch!==transition.current) return;
    if (pending > 0 && !window.confirm(
      `${pending} change${pending === 1 ? '' : 's'} saved on this device ha${pending === 1 ? 's' : 've'} not synced yet. They will stay locked until you sign back in online. Sign out?`,
    )) return;
    purgeAttendanceKeys(null);
    await disablePushNotifications(user?.id);
    if (epoch!==transition.current) return;
    setOfflineOwner(null);
    const {error}=await supabase.auth.signOut();
    if (error && lastOwner.current===user?.id) setOfflineOwner(lastOwner.current);
  };

  return (
    <AuthContext.Provider value={{ user, loading, signOut, refreshUser }}>
      <React.Fragment key={user?.id ?? 'signed-out'}>{children}</React.Fragment>
    </AuthContext.Provider>
  );
}
