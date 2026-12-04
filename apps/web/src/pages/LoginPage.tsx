import React, { useState } from 'react';
import { Cloud, HardDrive, ShieldCheck, Sparkles, Zap } from 'lucide-react';
import { motion } from 'framer-motion';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiRequest } from '../lib/api';

export function LoginPage() {
  const { features, refreshUser } = useAuth();
  const [searchParams] = useSearchParams();
  const resetToken = searchParams.get('token');
  const oauthError = searchParams.get('error');
  const verified = searchParams.get('verified');
  const verifyPending = searchParams.get('verifyPending');
  const verifyEmailParam = searchParams.get('email') || '';
  const emailError = searchParams.get('emailError');

  const [mode, setMode] = useState<'login' | 'register' | 'forgot' | 'reset'>(
    resetToken ? 'reset' : 'login',
  );
  const [name, setName] = useState('');
  const [email, setEmail] = useState(verifyEmailParam);
  const [password, setPassword] = useState('');
  const [passwordConfirmation, setPasswordConfirmation] = useState('');
  const [error, setError] = useState(
    oauthError
      ? `OAuth error: ${oauthError}`
      : verifyPending && emailError
        ? 'Account created, but verification email could not be sent. Check email (Resend) settings.'
        : '',
  );
  const [notice, setNotice] = useState(
    verified
      ? 'Email verified. You may now sign in.'
      : verifyPending && !emailError
        ? `Account created! Please check ${verifyEmailParam || 'your email'} and verify your email before signing in.`
        : '',
  );
  const [pendingVerifyEmail, setPendingVerifyEmail] = useState(verifyPending ? verifyEmailParam : '');
  const [busy, setBusy] = useState(false);

  const resendVerification = async () => {
    const targetEmail = (pendingVerifyEmail || email).trim();
    if (!targetEmail) return;
    setBusy(true);
    setError('');
    try {
      await apiRequest('/api/auth/resend-verification', {
        method: 'POST',
        body: JSON.stringify({ email: targetEmail }),
      });
      setNotice(`Verification link sent to ${targetEmail} (if unverified). Check your inbox or server logs.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resend verification email');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    if (mode === 'register' && password !== passwordConfirmation) {
      setError('Passwords do not match');
      return;
    }
    setBusy(true);
    try {
      if (mode === 'login') {
        await apiRequest('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        await refreshUser();
      } else if (mode === 'register') {
        const res = await apiRequest<{ verificationRequired?: boolean; emailSent?: boolean }>(
          '/api/auth/register',
          {
            method: 'POST',
            body: JSON.stringify({ name, email, password, passwordConfirmation }),
          },
        );
        if (res.verificationRequired) {
          setPendingVerifyEmail(email.trim());
          setMode('login');
          setPassword('');
          setPasswordConfirmation('');
          if (res.emailSent === false) {
            setError(
              'Account created, but verification email could not be sent. Check email (Resend) settings.',
            );
          } else {
            setNotice(
              `Account created! Please check ${email.trim()} and verify your email before signing in.`,
            );
          }
        } else {
          await refreshUser();
        }
      } else if (mode === 'forgot') {
        await apiRequest('/api/auth/forgot-password', {
          method: 'POST',
          body: JSON.stringify({ email }),
        });
        setNotice('If that email exists, a password reset link has been sent.');
      } else if (mode === 'reset' && resetToken) {
        await apiRequest('/api/auth/reset-password', {
          method: 'POST',
          body: JSON.stringify({ token: resetToken, password }),
        });
        setNotice('Password reset successful. Please sign in.');
        setMode('login');
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EMAIL_NOT_VERIFIED') {
        setPendingVerifyEmail(email.trim());
      }
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative min-h-dvh flex items-center justify-center p-3.5 sm:p-6 md:p-8 overflow-x-clip bg-slate-100 dark:bg-[#050816]">
      <div aria-hidden="true" className="pointer-events-none fixed inset-0">
        <div className="animate-float-slow absolute -top-24 -left-24 w-[460px] h-[460px] rounded-full bg-indigo-500/25 blur-[120px]" />
        <div className="animate-float-reverse absolute bottom-0 right-0 w-[440px] h-[440px] rounded-full bg-cyan-500/20 blur-[120px]" />
      </div>

      <div className="relative z-10 w-full max-w-5xl grid grid-cols-1 lg:grid-cols-2 gap-6 items-center">
        {/* Interactive 3D Hero Stage */}
        <motion.div
          initial={{ opacity: 0, x: -20 }}
          animate={{ opacity: 1, x: 0 }}
          className="hidden lg:flex flex-col justify-between p-8 rounded-3xl glass-panel min-h-[520px]"
        >
          <div className="space-y-2">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-500/15 border border-indigo-400/30 text-xs font-semibold text-indigo-600 dark:text-indigo-300">
              <Sparkles className="w-3.5 h-3.5" /> Unified Google Drive Mesh
            </div>
            <h2 className="text-3xl font-extrabold tracking-tight leading-tight">
              All your Google Drives.{' '}
              <span className="bg-gradient-to-r from-indigo-500 to-cyan-400 bg-clip-text text-transparent">
                One intelligent core.
              </span>
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Stream multi-GB uploads directly to the Drive account with the most room—zero local disk buffering.
            </p>
          </div>

          <div className="relative h-72 w-full flex items-center justify-center overflow-hidden rounded-2xl border border-slate-200/60 dark:border-slate-800/70 bg-slate-950/85 p-6">
            <div aria-hidden="true" className="absolute inset-0 bg-[radial-gradient(circle_at_50%_45%,rgba(99,102,241,0.35),rgba(6,182,212,0.16)_45%,transparent_75%)]" />
            <div className="relative flex flex-col items-center gap-5 w-full max-w-xs">
              <div className="relative flex items-center justify-center">
                <div className="absolute w-24 h-24 rounded-full bg-cyan-400/20 blur-xl animate-pulse" />
                <div className="relative w-16 h-16 rounded-2xl bg-gradient-to-br from-indigo-500 to-cyan-400 flex items-center justify-center shadow-xl shadow-indigo-500/30">
                  <Cloud className="w-8 h-8 text-white" />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2.5 w-full text-[11px] text-slate-200">
                <div className="rounded-xl border border-white/10 bg-white/5 px-2.5 py-2 flex flex-col items-center gap-1">
                  <HardDrive className="w-4 h-4 text-cyan-300" />
                  <span className="font-medium">Multi-Drive</span>
                </div>
                <div className="rounded-xl border border-white/10 bg-white/5 px-2.5 py-2 flex flex-col items-center gap-1">
                  <Zap className="w-4 h-4 text-indigo-300" />
                  <span className="font-medium">16 MiB Stream</span>
                </div>
                <div className="rounded-xl border border-white/10 bg-white/5 px-2.5 py-2 flex flex-col items-center gap-1">
                  <ShieldCheck className="w-4 h-4 text-emerald-300" />
                  <span className="font-medium">AES-256-GCM</span>
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Zero local disk buffering</span>
            <span>AES-256-GCM Encrypted</span>
          </div>
        </motion.div>

        {/* Auth Glass Card */}
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full max-w-md mx-auto rounded-3xl glass-panel p-5 sm:p-7 md:p-8 space-y-5 sm:space-y-6"
        >
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-2xl bg-gradient-to-br from-indigo-500 to-cyan-500 text-white shadow-lg shadow-indigo-500/30">
              <Cloud className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-extrabold tracking-tight">AkaiDrive</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Unified Google Drive Cloud Platform
              </p>
            </div>
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-300 text-sm space-y-1.5">
              <div>{error}</div>
              {pendingVerifyEmail && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void resendVerification()}
                  className="text-xs font-semibold underline hover:opacity-80"
                >
                  Resend verification email
                </button>
              )}
            </div>
          )}
          {notice && (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 dark:text-emerald-300 text-sm space-y-1.5">
              <div>{notice}</div>
              {pendingVerifyEmail && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void resendVerification()}
                  className="text-xs font-semibold underline hover:opacity-80"
                >
                  Resend verification email
                </button>
              )}
            </div>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            {mode === 'register' && (
              <div>
                <label htmlFor="auth-name" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  Name
                </label>
                <input
                  id="auth-name"
                  name="name"
                  type="text"
                  autoComplete="name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            )}

            {mode !== 'reset' && (
              <div>
                <label htmlFor="auth-email" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  Email
                </label>
                <input
                  id="auth-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            )}

            {mode !== 'forgot' && (
              <div>
                <label htmlFor="auth-password" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  {mode === 'reset' ? 'New Password' : 'Password'}
                </label>
                <input
                  id="auth-password"
                  name="password"
                  type="password"
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            )}

            {mode === 'register' && (
              <div>
                <label htmlFor="auth-password-confirm" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  Confirm Password
                </label>
                <input
                  id="auth-password-confirm"
                  name="passwordConfirmation"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  value={passwordConfirmation}
                  onChange={(e) => setPasswordConfirmation(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 disabled:opacity-50 text-white text-sm font-semibold shadow-lg shadow-indigo-500/25 transition-all"
            >
              {busy
                ? 'Please wait...'
                : mode === 'login'
                  ? 'Sign In'
                  : mode === 'register'
                    ? 'Create Account'
                    : mode === 'forgot'
                      ? 'Send Reset Link'
                      : 'Reset Password'}
            </button>
          </form>

          {features.googleOAuthEnabled && mode === 'login' && (
            <a
              href="/api/auth/google/start?mode=login"
              className="block w-full text-center py-2.5 px-4 rounded-xl border border-slate-300/80 dark:border-slate-700 hover:bg-slate-200/50 dark:hover:bg-slate-800/70 text-sm font-semibold transition-colors"
            >
              Continue with Google
            </a>
          )}

          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            {mode === 'login' ? (
              <>
                <button type="button" onClick={() => setMode('forgot')} className="hover:underline">
                  Forgot password?
                </button>
                {features.allowRegistration && (
                  <button type="button" onClick={() => setMode('register')} className="hover:underline">
                    Create account
                  </button>
                )}
              </>
            ) : (
              <button type="button" onClick={() => setMode('login')} className="hover:underline">
                Back to sign in
              </button>
            )}
          </div>

          <div className="pt-3 border-t border-slate-200/70 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>Zero-disk streaming</span>
            <div className="flex items-center gap-3">
              <Link to="/privacy" className="hover:underline font-medium">
                Privacy Policy
              </Link>
              <Link to="/terms" className="hover:underline font-medium">
                Terms
              </Link>
            </div>
          </div>
        </motion.div>
      </div>
    </div>
  );
}
