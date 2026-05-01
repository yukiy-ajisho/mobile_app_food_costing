import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Session, User } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';

export type Tenant = {
  tenant_id: string;
  name: string;
};

type AuthState =
  | { status: 'loading' }
  | { status: 'unauthenticated' }
  | {
      status: 'authenticated';
      user: User;
      session: Session;
      tenants: Tenant[];
      tenant: Tenant;
    };

type AuthContextValue = {
  state: AuthState;
  signOut: () => Promise<void>;
  setTenant: (tenant: Tenant) => void;
  accessDeniedMessage: string | null;
  clearAccessDeniedMessage: () => void;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  const [accessDeniedMessage, setAccessDeniedMessage] = useState<string | null>(null);

  const clearAccessDeniedMessage = useCallback(() => {
    setAccessDeniedMessage(null);
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session) {
        loadTenants(session);
      } else {
        setState({ status: 'unauthenticated' });
      }
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session) {
        loadTenants(session);
      } else {
        setState({ status: 'unauthenticated' });
      }
    });

    return () => subscription.unsubscribe();
  }, []);

  const loadTenants = async (session: Session) => {
    const { data: profileRows, error } = await supabase
      .from('profiles')
      .select('tenant_id')
      .eq('user_id', session.user.id);

    if (error) {
      await supabase.auth.signOut();
      setAccessDeniedMessage(
        'Unable to load your organization. Check your connection and try again.',
      );
      setState({ status: 'unauthenticated' });
      return;
    }

    if (!profileRows || profileRows.length === 0) {
      await supabase.auth.signOut();
      setAccessDeniedMessage(
        'This account is not authorized. Only invited users with a tenant profile can sign in.',
      );
      setState({ status: 'unauthenticated' });
      return;
    }

    const orderedTenantIds: string[] = [];
    const seen = new Set<string>();
    for (const row of profileRows as { tenant_id: string }[]) {
      if (!seen.has(row.tenant_id)) {
        seen.add(row.tenant_id);
        orderedTenantIds.push(row.tenant_id);
      }
    }

    const { data: tenantRows, error: tenantsError } = await supabase
      .from('tenants')
      .select('id, name')
      .in('id', orderedTenantIds);

    if (tenantsError) {
      await supabase.auth.signOut();
      setAccessDeniedMessage(
        'Unable to load your organization. Check your connection and try again.',
      );
      setState({ status: 'unauthenticated' });
      return;
    }

    const nameById = new Map(
      (tenantRows ?? []).map((t: { id: string; name: string }) => [t.id, t.name]),
    );

    const tenants: Tenant[] = orderedTenantIds.map((tenant_id) => ({
      tenant_id,
      name: (nameById.get(tenant_id) ?? '').trim() || 'Organization',
    }));

    setState({
      status: 'authenticated',
      user: session.user,
      session,
      tenants,
      tenant: tenants[0],
    });
  };

  const setTenant = (tenant: Tenant) => {
    setState((prev) => {
      if (prev.status !== 'authenticated') return prev;
      if (!prev.tenants.some((t) => t.tenant_id === tenant.tenant_id)) return prev;
      return { ...prev, tenant };
    });
  };

  const signOut = async () => {
    await supabase.auth.signOut();
    setState({ status: 'unauthenticated' });
  };

  return (
    <AuthContext.Provider
      value={{
        state,
        signOut,
        setTenant,
        accessDeniedMessage,
        clearAccessDeniedMessage,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
