import React, { useEffect, useState } from 'react';
import { Lock, KeyRound, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api';

interface StudioAuthGateProps {
  token: string | null;
  onAuthenticated: (token: string) => void;
  children: React.ReactNode;
}

export const StudioAuthGate: React.FC<StudioAuthGateProps> = ({
  token,
  onAuthenticated,
  children,
}) => {
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [envManaged, setEnvManaged] = useState(false);

  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api
      .getAuthStatus(token)
      .then((status) => {
        if (!active) return;
        setNeedsSetup(status.needsSetup);
        setAuthenticated(status.authenticated);
        setEnvManaged(status.envManaged);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to verify studio access');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  if (loading) {
    return (
      <div className="max-w-md mx-auto my-16 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-8 text-center">
        <p className="text-sm text-zinc-500 dark:text-zinc-400">Verifying studio session...</p>
      </div>
    );
  }

  if (authenticated) {
    return <>{children}</>;
  }

  const handleSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (passcode.trim().length < 6) {
      setError('Passphrase must be at least 6 characters.');
      return;
    }
    if (passcode !== confirmPasscode) {
      setError('Passphrases do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.setupAdmin(passcode.trim());
      setNeedsSetup(false);
      setAuthenticated(true);
      onAuthenticated(res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Setup failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!passcode.trim()) {
      setError('Enter your studio passphrase.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.loginAdmin(passcode.trim());
      setAuthenticated(true);
      onAuthenticated(res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid passphrase');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-md mx-auto my-12 px-4">
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/80 p-6 sm:p-8 space-y-6">
        <div className="space-y-2">
          <div className="w-10 h-10 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-100 dark:bg-zinc-950 flex items-center justify-center">
            {needsSetup ? (
              <KeyRound className="w-5 h-5 text-amber-500" />
            ) : (
              <Lock className="w-5 h-5 text-amber-500" />
            )}
          </div>
          <h1 className="font-display text-2xl font-bold text-zinc-950 dark:text-zinc-50">
            {needsSetup ? 'Claim Admin Studio' : 'Admin Studio Access'}
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 leading-relaxed">
            {needsSetup
              ? 'Create a broadcaster passphrase to secure live streaming, media uploads, logo branding, and station analytics.'
              : envManaged
              ? 'Enter the station passphrase configured in your environment secrets.'
              : 'Enter your studio passphrase to unlock live broadcasting and station controls.'}
          </p>
        </div>

        {error && (
          <div className="p-3 rounded-lg border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400">
            {error}
          </div>
        )}

        <form onSubmit={needsSetup ? handleSetup : handleLogin} className="space-y-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
              {needsSetup ? 'Create Studio Passphrase' : 'Studio Passphrase'}
            </label>
            <input
              type="password"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              placeholder="Minimum 6 characters"
              autoComplete={needsSetup ? 'new-password' : 'current-password'}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-amber-500"
            />
          </div>

          {needsSetup && (
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Confirm Passphrase
              </label>
              <input
                type="password"
                value={confirmPasscode}
                onChange={(e) => setConfirmPasscode(e.target.value)}
                placeholder="Re-enter passphrase"
                autoComplete="new-password"
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-amber-500"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-amber-500 text-zinc-950 text-sm font-semibold hover:bg-amber-400 disabled:opacity-50 transition-colors"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>{submitting ? 'Verifying...' : needsSetup ? 'Claim Studio & Enter' : 'Unlock Studio'}</span>
          </button>
        </form>
      </div>
    </div>
  );
};
