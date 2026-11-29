import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { Lock, Mail, User as UserIcon, Phone, Sparkles, Eye, EyeOff, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext.js';
import { api } from '../services/api.js';

declare global {
  interface Window {
    google?: any;
    FB?: any;
    fbAsyncInit?: () => void;
  }
}

export const AuthPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const dialogRef = useRef<HTMLDivElement>(null);
  const { user, login, register, adminLogin, loginWithGoogle, resetPassword, updatePassword, isPasswordRecovery, clearPasswordRecovery, setAuthToken } = useAuth();

  const requestedRedirect = searchParams.get('redirect') || '/account';
  const redirectPath = /^\/(?![\/\\])/.test(requestedRedirect) ? requestedRedirect : '/account';

  const handleClose = () => {
    if (window.history.length > 2) {
      navigate(-1);
    } else {
      navigate('/');
    }
  };

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    return () => previousFocus?.focus();
  }, []);

  const handleDialogKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const controls = event.currentTarget.querySelectorAll<HTMLElement>(
      'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'
    );
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === event.currentTarget)) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === event.currentTarget)) {
      event.preventDefault();
      first?.focus();
    }
  };

  const isRecoveryIntent = () => {
    const search = new URLSearchParams(window.location.search);
    const hash = new URLSearchParams(window.location.hash.slice(1));
    return (
      search.get('mode') === 'reset' ||
      search.get('type') === 'recovery' ||
      hash.get('type') === 'recovery' ||
      search.get('error_code') === 'otp_expired' ||
      hash.get('error_code') === 'otp_expired'
    );
  };

  const [mode, setMode] = useState<'LOGIN' | 'REGISTER' | 'RECOVERY'>(() => {
    return isRecoveryIntent() || isPasswordRecovery ? 'RECOVERY' : 'LOGIN';
  });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [oauthStatus, setOauthStatus] = useState<string | null>(null);
  const [showForgotNotice, setShowForgotNotice] = useState(false);
  const [recoverySuccess, setRecoverySuccess] = useState(false);
  const [recoveryExpired, setRecoveryExpired] = useState(false);
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [freshLinkSent, setFreshLinkSent] = useState(false);

  // Auto-navigate if already authenticated or newly authenticated
  useEffect(() => {
    // CRITICAL: Block auto-redirect when user is in recovery flow!
    if (mode === 'RECOVERY' || isPasswordRecovery || isRecoveryIntent()) {
      return;
    }
    if (user) {
      if (redirectPath === '/admin') {
        navigate(user.role === 'ADMIN' ? '/admin' : '/account', { replace: true });
      } else if (redirectPath && redirectPath !== '/auth') {
        navigate(redirectPath, { replace: true });
      } else {
        navigate(user.role === 'ADMIN' ? '/admin' : '/account', { replace: true });
      }
    }
  }, [user, redirectPath, navigate, mode, isPasswordRecovery]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Sync recovery state when auth event fires or URL parameters change
  useEffect(() => {
    if (isPasswordRecovery || isRecoveryIntent()) {
      setMode('RECOVERY');
    }

    const hashParams = new URLSearchParams(window.location.hash.slice(1));
    const errorCode = searchParams.get('error_code') || hashParams.get('error_code');
    const errorDescription = searchParams.get('error_description') || hashParams.get('error_description');

    if (errorCode === 'otp_expired' || errorDescription?.toLowerCase().includes('expired') || errorDescription?.toLowerCase().includes('invalid')) {
      setMode('RECOVERY');
      setRecoveryExpired(true);
      setErrorMsg(errorDescription ? errorDescription : 'This password reset link has expired or is invalid. Please request a fresh reset link below.');
    }
  }, [isPasswordRecovery, searchParams]);

  // Handle callback return from traditional Passport Google OAuth or direct code redirect
  useEffect(() => {
    // Block OAuth processing if in password recovery flow!
    if (mode === 'RECOVERY' || isPasswordRecovery || isRecoveryIntent()) {
      return;
    }
    const oauth = searchParams.get('oauth');
    const token = new URLSearchParams(window.location.hash.slice(1)).get('token') || searchParams.get('token');
    const error = searchParams.get('error');
    const code = searchParams.get('code');

    if (oauth === 'success' && token) {
      window.history.replaceState(null, '', window.location.pathname + '?oauth=success');
      setIsLoading(true);
      setOauthStatus('Signing in with Google Account...');
      setAuthToken(token)
        .then(() => {
          navigate(redirectPath, { replace: true });
        })
        .catch((err) => {
          console.error('Session establishment error:', err);
          setErrorMsg('Authentication succeeded but session could not be established.');
        })
        .finally(() => {
          setIsLoading(false);
          setOauthStatus(null);
        });
    } else if (code) {
      setIsLoading(true);
      setOauthStatus('Completing Google authentication...');
      const redirectUri = window.location.origin + window.location.pathname;
      api.auth
        .exchangeGoogleCode(code, redirectUri)
        .then(async (data: any) => {
          await setAuthToken(data.token);
          navigate(redirectPath, { replace: true });
        })
        .catch((err: any) => {
          console.error('Google code exchange error:', err);
          setErrorMsg(err.message || 'Failed to complete Google authentication.');
        })
        .finally(() => {
          setIsLoading(false);
          setOauthStatus(null);
        });
    } else if (error) {
      const errorDesc = searchParams.get('error_description');
      setErrorMsg(errorDesc ? errorDesc : 'Google Sign-In failed or was cancelled.');
    }
  }, [searchParams, redirectPath, navigate, setAuthToken]);

  const handleGoogleClick = async () => {
    setIsLoading(true);
    setErrorMsg(null);
    setOauthStatus('Redirecting to Google Sign-In...');
    try {
      await loginWithGoogle();
    } catch (err: any) {
      console.error('Google Sign-In error:', err);
      setErrorMsg(err?.message || 'Failed to connect to Google Sign-In. Please try again.');
      setIsLoading(false);
      setOauthStatus(null);
    }
  };

  const handleForgotPassword = async () => {
    if (!email.trim()) {
      setErrorMsg('Please enter your email in the field above, then click "Forgot password?".');
      return;
    }
    setIsLoading(true);
    setErrorMsg(null);
    try {
      await resetPassword(email.trim());
      setShowForgotNotice(true);
    } catch (err: any) {
      setErrorMsg(err.message || 'Unable to send password reset email. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleRequestFreshLink = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!recoveryEmail.trim()) {
      setErrorMsg('Please enter your email to receive a fresh reset link.');
      return;
    }
    setIsLoading(true);
    setErrorMsg(null);
    try {
      await resetPassword(recoveryEmail.trim());
      setFreshLinkSent(true);
    } catch (err: any) {
      setErrorMsg(err.message || 'Unable to send fresh password reset email.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setErrorMsg(null);

    try {
      if (mode === 'RECOVERY') {
        if (recoveryExpired) {
          await handleRequestFreshLink(e);
          return;
        }
        if (!password || password.length < 6) {
          setErrorMsg('Password must be at least 6 characters long.');
          return;
        }
        if (password !== confirmPassword) {
          setErrorMsg('Passwords do not match. Please verify and try again.');
          return;
        }
        await updatePassword(password);
        setRecoverySuccess(true);
        setPassword('');
        setConfirmPassword('');
        clearPasswordRecovery();
        setTimeout(() => {
          setMode('LOGIN');
          setRecoverySuccess(false);
        }, 2500);
        return;
      }
      if (mode === 'LOGIN') {
        if (redirectPath === '/admin') {
          await adminLogin(email, password);
          navigate('/admin');
        } else {
          await login(email, password);
          navigate(redirectPath);
        }
      } else {
        await register(name, email, password, phone);
        navigate(redirectPath);
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Authentication failed. Please check your credentials.');
    } finally {
      setIsLoading(false);
    }
  };

  return createPortal(
    <div
      onClick={handleClose}
      className="fixed inset-0 z-[250] w-screen h-screen min-h-[100dvh] bg-black/60 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto animate-in fade-in duration-200"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-dialog-title"
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-md bg-white rounded-3xl p-6 sm:p-8 border border-[#E5E5EA] shadow-2xl space-y-6 my-auto text-[#1D1D1F] animate-in zoom-in-95 duration-200"
      >
        {/* Modal Close Button */}
        <button
          onClick={handleClose}
          aria-label="Close modal"
          className="absolute top-5 right-5 p-2 rounded-full text-[#86868B] hover:text-gray-700 hover:bg-gray-100 transition-colors"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Brand Crest & Title */}
        <div className="text-center space-y-2">
          <div className="w-12 h-12 rounded-full bg-gradient-to-tr from-[#FC3C44] to-[#FA243C] text-white flex items-center justify-center mx-auto mb-1 shadow-md border border-[#D4A017]/40">
            <Sparkles className="w-6 h-6 text-[#F5D77F]" />
          </div>
          <h1 id="auth-dialog-title" className="text-2xl font-heading font-bold text-[#1D1D1F]">
            {mode === 'RECOVERY'
              ? recoveryExpired
                ? 'Reset Link Expired'
                : 'Reset Your Password'
              : mode === 'LOGIN'
              ? "Welcome to Tony's Music"
              : "Join Tony's Music"}
          </h1>
          <p className="text-xs text-[#86868B] font-telugu">
            {mode === 'RECOVERY'
              ? recoveryExpired
                ? 'పాస్‌వర్డ్ లింక్ గడువు ముగిసింది • Reset Link Expired'
                : 'కొత్త పాస్‌వర్డ్ సెట్ చేయండి • Secure Account Recovery'
              : 'టోనీ ప్రకాష్ భక్తి సంగీత వేదిక • Official Music Portal'}
          </p>
        </div>

        {/* Mode Toggle Tabs (Sign In / Register) or Recovery Banner */}
        {mode !== 'RECOVERY' ? (
          <div className="grid grid-cols-2 bg-gray-100 p-1 rounded-2xl border border-[#E5E5EA] text-xs font-semibold">
            <button
              type="button"
              onClick={() => {
                setMode('LOGIN');
                setErrorMsg(null);
                setShowForgotNotice(false);
              }}
              className={`py-2 rounded-xl transition-all ${
                mode === 'LOGIN'
                  ? 'bg-gradient-to-r from-[#FC3C44] to-[#FA243C] text-white shadow-sm'
                  : 'text-[#86868B] hover:text-[#1D1D1F]'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('REGISTER');
                setErrorMsg(null);
                setShowForgotNotice(false);
              }}
              className={`py-2 rounded-xl transition-all ${
                mode === 'REGISTER'
                  ? 'bg-gradient-to-r from-[#FC3C44] to-[#FA243C] text-white shadow-sm'
                  : 'text-[#86868B] hover:text-[#1D1D1F]'
              }`}
            >
              Create Account
            </button>
          </div>
        ) : recoveryExpired ? (
          <div className="p-3 rounded-2xl bg-red-50 border border-red-300 text-red-800 text-xs text-center font-medium">
            This password reset link has expired or is invalid. Please request a fresh reset link below.
          </div>
        ) : (
          <div className="p-3 rounded-2xl bg-amber-50 border border-amber-300 text-amber-800 text-xs text-center font-medium">
            Enter your new secure password below to complete account recovery.
          </div>
        )}

        {recoverySuccess && (
          <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-800 text-xs font-medium text-center">
            Password updated successfully! Redirecting you to sign in...
          </div>
        )}

        {oauthStatus && (
          <div className="p-3 rounded-xl bg-red-50 border border-[#E5E5EA] text-[#FA243C] text-xs text-center font-medium animate-pulse">
            {oauthStatus}
          </div>
        )}

        {errorMsg && (
          <div role="alert" className="p-3.5 rounded-xl bg-red-50 border border-red-300 text-red-700 text-xs font-medium">
            {errorMsg}
          </div>
        )}

        {showForgotNotice && (
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-800 text-xs">
            Password reset link sent to your email. Please check your inbox and spam folder, or contact support if you need help.
          </div>
        )}

        {/* ================= PRIMARY FORM ================= */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'RECOVERY' ? (
            recoveryExpired ? (
              <div className="space-y-4">
                {freshLinkSent ? (
                  <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-800 text-xs font-medium text-center space-y-1">
                    <p className="font-bold">Fresh Link Dispatched</p>
                    <p>A new password reset link has been sent to <strong>{recoveryEmail}</strong>. Please check your inbox.</p>
                  </div>
                ) : (
                  <>
                    <div className="relative">
                      <Mail className="w-5 h-5 text-[#86868B] absolute left-4 top-3.5" />
                      <input
                        type="email"
                        required
                        placeholder="Enter your account email"
                        aria-label="Email for fresh password reset"
                        value={recoveryEmail}
                        onChange={(e) => setRecoveryEmail(e.target.value)}
                        className="w-full bg-gray-50 hover:bg-white focus:bg-white border border-[#E5E5EA] focus:border-[#FA243C] rounded-2xl pl-12 pr-4 py-3.5 text-sm text-[#1D1D1F] placeholder-gray-400 focus:outline-none transition-colors shadow-inner"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={isLoading}
                      className="w-full py-3.5 rounded-2xl bg-gradient-to-r from-[#FC3C44] to-[#FA243C] hover:brightness-110 border border-[#E5E5EA] text-white font-bold text-sm tracking-wide transition-all shadow-md hover:shadow-lg active:scale-[0.99] disabled:opacity-60"
                    >
                      {isLoading ? 'Sending Link...' : 'Send Fresh Reset Link'}
                    </button>
                  </>
                )}
                <div className="text-center pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('LOGIN');
                      setRecoveryExpired(false);
                      setErrorMsg(null);
                      clearPasswordRecovery();
                    }}
                    className="text-xs text-[#86868B] hover:text-[#FA243C] transition-colors"
                  >
                    ← Back to Sign In
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* New Password Field */}
                <div className="space-y-1.5">
                  <div className="relative">
                    <Lock className="w-5 h-5 text-[#86868B] absolute left-4 top-3.5" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      placeholder="New Password (min 6 characters)"
                      aria-label="New Password"
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full bg-gray-50 hover:bg-white focus:bg-white border border-[#E5E5EA] focus:border-[#FA243C] rounded-2xl pl-12 pr-12 py-3.5 text-sm text-[#1D1D1F] placeholder-gray-400 focus:outline-none transition-colors shadow-inner"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-4 top-3.5 text-[#86868B] hover:text-gray-700 transition-colors"
                      title={showPassword ? 'Hide password' : 'Show password'}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                    </button>
                  </div>
                </div>

                {/* Confirm New Password Field */}
                <div className="space-y-1.5">
                  <div className="relative">
                    <Lock className="w-5 h-5 text-[#86868B] absolute left-4 top-3.5" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      placeholder="Confirm New Password"
                      aria-label="Confirm New Password"
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="w-full bg-gray-50 hover:bg-white focus:bg-white border border-[#E5E5EA] focus:border-[#FA243C] rounded-2xl pl-12 pr-12 py-3.5 text-sm text-[#1D1D1F] placeholder-gray-400 focus:outline-none transition-colors shadow-inner"
                    />
                  </div>
                </div>

                {/* Recovery CTA Button */}
                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full py-3.5 rounded-2xl bg-gradient-to-r from-[#FC3C44] to-[#FA243C] hover:brightness-110 border border-[#E5E5EA] text-white font-bold text-sm tracking-wide transition-all shadow-md hover:shadow-lg active:scale-[0.99] disabled:opacity-60"
                >
                  {isLoading ? 'Updating Password...' : 'Save New Password'}
                </button>

                <div className="text-center pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('LOGIN');
                      setErrorMsg(null);
                      clearPasswordRecovery();
                    }}
                    className="text-xs text-[#86868B] hover:text-[#FA243C] transition-colors"
                  >
                    ← Back to Sign In
                  </button>
                </div>
              </>
            )
          ) : (
            <>
              {mode === 'REGISTER' && (
                <div className="space-y-1">
                  <div className="relative">
                    <UserIcon className="w-5 h-5 text-[#86868B] absolute left-4 top-3.5" />
                    <input
                      type="text"
                      required
                      placeholder="Full Name"
                      aria-label="Full name"
                      autoComplete="name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="w-full bg-gray-50 hover:bg-white focus:bg-white border border-[#E5E5EA] focus:border-[#FA243C] rounded-2xl pl-12 pr-4 py-3.5 text-sm text-[#1D1D1F] placeholder-gray-400 focus:outline-none transition-colors shadow-inner"
                    />
                  </div>
                </div>
              )}

              {/* Email Input Field */}
              <div className="relative">
                <Mail className="w-5 h-5 text-[#86868B] absolute left-4 top-3.5" />
                <input
                  type="email"
                  required
                  placeholder="Email"
                  aria-label="Email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full bg-gray-50 hover:bg-white focus:bg-white border border-[#E5E5EA] focus:border-[#FA243C] rounded-2xl pl-12 pr-4 py-3.5 text-sm text-[#1D1D1F] placeholder-gray-400 focus:outline-none transition-colors shadow-inner"
                />
              </div>

              {/* Password Input Field with Eye Toggle */}
              <div className="space-y-1.5">
                <div className="relative">
                  <Lock className="w-5 h-5 text-[#86868B] absolute left-4 top-3.5" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    placeholder="Password"
                    aria-label="Password"
                    autoComplete={mode === 'REGISTER' ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full bg-gray-50 hover:bg-white focus:bg-white border border-[#E5E5EA] focus:border-[#FA243C] rounded-2xl pl-12 pr-12 py-3.5 text-sm text-[#1D1D1F] placeholder-gray-400 focus:outline-none transition-colors shadow-inner"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-4 top-3.5 text-[#86868B] hover:text-gray-700 transition-colors"
                    title={showPassword ? 'Hide password' : 'Show password'}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    aria-pressed={showPassword}
                  >
                    {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                  </button>
                </div>

                {/* Forgot password */}
                <div className="flex justify-end pt-0.5">
                  <button
                    type="button"
                    onClick={handleForgotPassword}
                    className="text-xs text-[#86868B] hover:text-[#FA243C] transition-colors"
                  >
                    Forgot password?
                  </button>
                </div>
              </div>

              {mode === 'REGISTER' && (
                <div className="relative">
                  <Phone className="w-5 h-5 text-[#86868B] absolute left-4 top-3.5" />
                  <input
                    type="tel"
                    placeholder="Phone Number (Optional)"
                    aria-label="Phone number (optional)"
                    autoComplete="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full bg-gray-50 hover:bg-white focus:bg-white border border-[#E5E5EA] focus:border-[#FA243C] rounded-2xl pl-12 pr-4 py-3.5 text-sm text-[#1D1D1F] placeholder-gray-400 focus:outline-none transition-colors shadow-inner"
                  />
                </div>
              )}

              {/* CTA Button: Get Started */}
              <button
                type="submit"
                disabled={isLoading}
                className="w-full py-3.5 rounded-2xl bg-gradient-to-r from-[#FC3C44] to-[#FA243C] hover:brightness-110 border border-[#E5E5EA] text-white font-bold text-sm tracking-wide transition-all shadow-md hover:shadow-lg active:scale-[0.99] disabled:opacity-60"
              >
                {isLoading
                  ? 'Please wait...'
                  : mode === 'LOGIN'
                  ? 'Get Started'
                  : 'Create Account'}
              </button>
            </>
          )}
        </form>

        {mode !== 'RECOVERY' && (
          <>
            {/* ================= DIVIDER ================= */}
            <div className="relative flex items-center justify-center my-6">
              <div className="border-t border-[#E5E5EA] w-full" />
              <span className="bg-white px-4 text-xs text-[#86868B] whitespace-nowrap absolute">
                Or sign in with
              </span>
            </div>

            {/* ================= GOOGLE OAUTH SECTION ================= */}
            <div className="pt-1">
              <button
                type="button"
                onClick={handleGoogleClick}
                disabled={isLoading}
                className="w-full h-12 rounded-2xl bg-white hover:bg-gray-50 border border-[#E5E5EA] flex items-center justify-center gap-3 transition-all shadow-sm hover:shadow active:scale-[0.99] disabled:opacity-60 text-gray-700 text-sm font-semibold"
                title="Sign in with Google"
              >
            <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24">
              <path
                fill="#4285F4"
                d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.25v3.15C3.26 21.36 7.33 24 12 24z"
              />
              <path
                fill="#FBBC05"
                d="M5.28 14.27c-.25-.72-.38-1.49-.38-2.27s.13-1.55.38-2.27V6.58H1.25C.45 8.18 0 10.03 0 12s.45 3.82 1.25 5.42l4.03-3.15z"
              />
              <path
                fill="#EA4335"
                d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.33 0 3.26 2.64 1.25 6.58l4.03 3.15c.95-2.83 3.6-4.98 6.72-4.98z"
              />
            </svg>
            <span>Continue with Google</span>
          </button>
        </div>
      </>
    )}
  </div>
</div>,
document.body
);
};
