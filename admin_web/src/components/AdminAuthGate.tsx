import { useState, useEffect, type FC, type FormEvent, type ReactNode } from 'react';
import {
  fetchAuthSession,
  getCurrentUser,
  signIn,
  confirmSignIn,
  signOut,
} from 'aws-amplify/auth';
import {
  ShieldCheck,
  Lock,
  Mail,
  LogOut,
  AlertTriangle,
  Bus as BusIcon,
  KeyRound,
  Eye,
  EyeOff,
} from 'lucide-react';

interface AdminSessionInfo {
  email: string;
  signOut: () => Promise<void>;
}

interface AdminAuthGateProps {
  children: (session: AdminSessionInfo) => ReactNode;
}

export const AdminAuthGate: FC<AdminAuthGateProps> = ({ children }) => {
  const [status, setStatus] = useState<'checking' | 'unauthenticated' | 'unauthorized' | 'authenticated'>('checking');
  const [adminEmail, setAdminEmail] = useState<string>('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [needsNewPassword, setNeedsNewPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showSetupHint, setShowSetupHint] = useState(false);

  const verifyAdminSession = async () => {
    const user = await getCurrentUser();
    const session = await fetchAuthSession({ forceRefresh: false });
    const rawGroups = session.tokens?.accessToken?.payload?.['cognito:groups'];
    const groups = Array.isArray(rawGroups) ? rawGroups.map(String) : [];

    const displayEmail =
      (session.tokens?.idToken?.payload?.email as string | undefined) ??
      user.signInDetails?.loginId ??
      user.username;

    setAdminEmail(displayEmail);

    if (groups.includes('ADMINS')) {
      setStatus('authenticated');
    } else {
      setStatus('unauthorized');
    }
  };

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const user = await getCurrentUser();
        const session = await fetchAuthSession({ forceRefresh: false });
        if (!active) return;

        const rawGroups = session.tokens?.accessToken?.payload?.['cognito:groups'];
        const groups = Array.isArray(rawGroups) ? rawGroups.map(String) : [];
        const displayEmail =
          (session.tokens?.idToken?.payload?.email as string | undefined) ??
          user.signInDetails?.loginId ??
          user.username;

        setAdminEmail(displayEmail);
        setStatus(groups.includes('ADMINS') ? 'authenticated' : 'unauthorized');
      } catch {
        if (active) setStatus('unauthenticated');
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleSignIn = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setIsSubmitting(true);

    try {
      if (needsNewPassword) {
        const res = await confirmSignIn({ challengeResponse: newPassword });
        if (res.isSignedIn) {
          setNeedsNewPassword(false);
          setNewPassword('');
          await verifyAdminSession();
        } else {
          setErrorMsg(`Additional challenge required: ${res.nextStep.signInStep}`);
        }
        return;
      }

      const res = await signIn({
        username: email.trim(),
        password,
      });

      if (res.isSignedIn) {
        await verifyAdminSession();
      } else if (res.nextStep.signInStep === 'CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED') {
        setNeedsNewPassword(true);
        setErrorMsg('First-time sign in requires setting a permanent password.');
      } else {
        setErrorMsg(`Sign-in incomplete: ${res.nextStep.signInStep}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Authentication failed.';
      setErrorMsg(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    await signOut();
    setAdminEmail('');
    setPassword('');
    setNewPassword('');
    setNeedsNewPassword(false);
    setStatus('unauthenticated');
  };

  if (status === 'checking') {
    return (
      <div className="min-h-screen bg-[#0b0d14] text-[#eef0f5] flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3 text-[#7a8296]">
          <ShieldCheck size={24} strokeWidth={1.5} className="text-[#10b981]" />
          <span className="text-sm font-medium">Verifying admin session</span>
        </div>
      </div>
    );
  }

  if (status === 'unauthorized') {
    return (
      <div className="min-h-screen bg-[#0b0d14] text-[#eef0f5] flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-[#11141c] border border-[rgba(229,72,77,0.3)] rounded-2xl p-6">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-9 h-9 rounded-lg bg-[#1a1e28] border border-[rgba(238,240,245,0.08)] flex items-center justify-center text-[#e5484d]">
              <AlertTriangle size={18} strokeWidth={1.5} />
            </div>
            <div>
              <h2 className="text-base font-medium text-[#eef0f5]">Admin access required</h2>
              <p className="text-xs text-[#7a8296]">Signed in as {adminEmail}</p>
            </div>
          </div>
          <p className="text-sm text-[#a3a9b8] leading-relaxed mb-5">
            Your Cognito account is signed in, but is not assigned to the{' '}
            <code className="text-[#eef0f5] bg-[#1a1e28] px-1.5 py-0.5 rounded font-mono text-xs">
              ADMINS
            </code>{' '}
            group in AWS Cognito.
          </p>
          <button
            type="button"
            onClick={handleSignOut}
            className="btn-secondary w-full"
          >
            <LogOut size={16} strokeWidth={1.5} />
            <span>Sign out</span>
          </button>
        </div>
      </div>
    );
  }

  if (status === 'authenticated') {
    return <>{children({ email: adminEmail, signOut: handleSignOut })}</>;
  }

  return (
    <div className="min-h-screen bg-[#0b0d14] text-[#eef0f5] flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-[#11141c] border border-[rgba(238,240,245,0.1)] rounded-2xl p-6">
        <div className="flex items-center gap-3 mb-6">
          <div className="brand-mark">
            <BusIcon size={18} strokeWidth={1.5} />
          </div>
          <div>
            <h1 className="text-lg font-medium text-[#eef0f5]">VahanSync Admin Console</h1>
            <p className="text-xs text-[#7a8296]">Protected by AWS Cognito</p>
          </div>
        </div>

        {errorMsg && (
          <div className="mb-4 p-3 rounded-lg bg-[rgba(229,72,77,0.1)] border border-[rgba(229,72,77,0.28)] text-xs text-[#eef0f5] flex items-start gap-2">
            <AlertTriangle size={16} strokeWidth={1.5} className="shrink-0 mt-0.5 text-[#e5484d]" />
            <span>{errorMsg}</span>
          </div>
        )}

        <form onSubmit={handleSignIn} className="flex flex-col gap-4">
          {!needsNewPassword ? (
            <>
              <div className="form-group">
                <label className="flex items-center gap-2">
                  <Mail size={14} strokeWidth={1.5} className="text-[#7a8296]" />
                  <span>Admin email</span>
                </label>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  placeholder="admin@campus.edu"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="flex items-center gap-2">
                  <Lock size={14} strokeWidth={1.5} className="text-[#7a8296]" />
                  <span>Password</span>
                </label>
                <div className="relative flex items-center">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    placeholder="Enter password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-3 text-[#7a8296] hover:text-[#eef0f5] transition-colors"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    title={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff size={16} strokeWidth={1.5} /> : <Eye size={16} strokeWidth={1.5} />}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="form-group">
              <label className="flex items-center gap-2">
                <KeyRound size={14} strokeWidth={1.5} className="text-[#7a8296]" />
                <span>Set permanent password</span>
              </label>
              <div className="relative flex items-center">
                <input
                  type={showNewPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  placeholder="Minimum 8 characters with symbol"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowNewPassword((prev) => !prev)}
                  className="absolute right-3 text-[#7a8296] hover:text-[#eef0f5] transition-colors"
                  aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                  title={showNewPassword ? 'Hide password' : 'Show password'}
                >
                  {showNewPassword ? <EyeOff size={16} strokeWidth={1.5} /> : <Eye size={16} strokeWidth={1.5} />}
                </button>
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            className="btn-primary w-full h-10 mt-1"
          >
            <ShieldCheck size={16} strokeWidth={1.5} />
            <span>
              {isSubmitting
                ? 'Signing in'
                : needsNewPassword
                ? 'Save password'
                : 'Sign in to console'}
            </span>
          </button>
        </form>

        <div className="mt-5 pt-4 border-t border-[rgba(238,240,245,0.08)]">
          <button
            type="button"
            className="text-xs text-[#7a8296] hover:text-[#eef0f5] transition-colors"
            onClick={() => setShowSetupHint((prev) => !prev)}
          >
            {showSetupHint ? 'Hide AWS setup notes' : 'First time setting up an admin user?'}
          </button>
          {showSetupHint && (
            <ol className="mt-2.5 text-xs text-[#a3a9b8] space-y-1.5 list-decimal list-inside leading-relaxed">
              <li>Open AWS Amplify Console, Authentication, User management.</li>
              <li>Create an admin user with an email and temporary password.</li>
              <li>Assign that user to the ADMINS group, then sign in above.</li>
            </ol>
          )}
        </div>
      </div>
    </div>
  );
};
