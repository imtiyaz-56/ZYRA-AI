
import { useState } from "react";
import { supabase } from "./supabase";
import "./Auth.css";

function Auth({ passwordRecovery = false, onPasswordUpdated }) {
  const [mode, setMode] = useState(
    passwordRecovery ? "recovery" : "login"
  );

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  function clearMessages() {
    setError("");
    setNotice("");
  }

  function changeMode(newMode) {
    if (loading || passwordRecovery) return;

    setMode(newMode);
    clearMessages();
    setPassword("");
    setConfirmPassword("");
  }

  async function handleSubmit(event) {
    event.preventDefault();

    if (loading) return;

    clearMessages();
    setLoading(true);

    const normalizedEmail = email.trim().toLowerCase();

    try {
      if (mode === "login") {
        const { error } = await supabase.auth.signInWithPassword({
          email: normalizedEmail,
          password,
        });

        if (error) throw error;

      } else if (mode === "signup") {
        const { data, error } = await supabase.auth.signUp({
          email: normalizedEmail,
          password,
          options: {
            emailRedirectTo: window.location.origin,
          },
        });

        if (error) throw error;

        if (!data.session) {
          setNotice(
            "Registration successful! Please check your email to confirm your account."
          );
        } else {
          setNotice("Your account has been created successfully.");
        }

      } else if (mode === "reset") {
        const { error } = await supabase.auth.resetPasswordForEmail(
          normalizedEmail,
          {
            redirectTo: window.location.origin,
          }
        );

        if (error) throw error;

        setNotice(
          "Password reset instructions have been sent to your email address."
        );

      } else if (mode === "recovery") {
        if (password !== confirmPassword) {
          throw new Error("Passwords do not match.");
        }

        const { error } = await supabase.auth.updateUser({
          password,
        });

        if (error) throw error;

        setNotice("Your password has been updated successfully.");
      }

    } catch (error) {
      setError(error.message || "Something went wrong.");
    } finally {
      setLoading(false);
    }
  }

  async function handleSocialSignIn(provider) {
    if (loading) return;

    clearMessages();
    setLoading(true);

    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: window.location.origin,
        },
      });

      if (error) throw error;

    } catch (error) {
      setError(error.message || `${provider} sign-in failed.`);
      setLoading(false);
    }
  }

  const isLogin = mode === "login";
  const isSignup = mode === "signup";
  const isReset = mode === "reset";
  const isRecovery = mode === "recovery";

  return (
    <div className="auth-page">
      <div className="auth-card">

        <div className="auth-brand">
          <div className="auth-logo">A</div>
          <h1>ASIM AI</h1>
          <span>ZYRA</span>
        </div>

        <h2>
          {isLogin && "Welcome back"}
          {isSignup && "Create your account"}
          {isReset && "Reset your password"}
          {isRecovery && "Create a new password"}
        </h2>

        <p className="auth-description">
          {isLogin && "Sign in to continue using ZYRA AI."}

          {isSignup &&
            "Register to start using your AI assistant."}

          {isReset &&
            "Enter your email address and we'll send you password reset instructions."}

          {isRecovery &&
            "Choose a new password for your ZYRA AI account."}
        </p>

        <form onSubmit={handleSubmit}>

          {!isRecovery && (
            <>
              <label htmlFor="auth-email">
                Email address
              </label>

              <input
                id="auth-email"
                type="email"
                placeholder="Enter your email"
                value={email}
                onChange={(event) =>
                  setEmail(event.target.value)
                }
                autoComplete="email"
                disabled={loading}
                required
              />
            </>
          )}

          {!isReset && !isRecovery && (
            <>
              <label htmlFor="auth-password">
                Password
              </label>

              <input
                id="auth-password"
                type="password"
                placeholder="Enter your password"
                value={password}
                onChange={(event) =>
                  setPassword(event.target.value)
                }
                autoComplete={
                  isLogin ? "current-password" : "new-password"
                }
                minLength={6}
                disabled={loading}
                required
              />
            </>
          )}

          {isRecovery && (
            <>
              <label htmlFor="new-password">
                New password
              </label>

              <input
                id="new-password"
                type="password"
                placeholder="Enter your new password"
                value={password}
                onChange={(event) =>
                  setPassword(event.target.value)
                }
                autoComplete="new-password"
                minLength={6}
                disabled={loading}
                required
              />

              <label htmlFor="confirm-password">
                Confirm new password
              </label>

              <input
                id="confirm-password"
                type="password"
                placeholder="Confirm your new password"
                value={confirmPassword}
                onChange={(event) =>
                  setConfirmPassword(event.target.value)
                }
                autoComplete="new-password"
                minLength={6}
                disabled={loading}
                required
              />
            </>
          )}

          {error && (
            <div className="auth-error" role="alert">
              {error}
            </div>
          )}

          {notice && (
            <div className="auth-notice" role="status">
              {notice}
            </div>
          )}

          {isRecovery && notice ? (
            <button
              type="button"
              onClick={onPasswordUpdated}
              disabled={loading}
            >
              Continue to ZYRA AI
            </button>
          ) : (
            <button type="submit" disabled={loading}>
              {loading
                ? "Please wait..."
                : isLogin
                  ? "Sign In"
                  : isSignup
                    ? "Create Account"
                    : isReset
                      ? "Send Reset Link"
                      : "Update Password"}
            </button>
          )}

        </form>

        {isLogin && (
          <div className="forgot-password">
            <button
              type="button"
              onClick={() => changeMode("reset")}
              disabled={loading}
            >
              Forgot password?
            </button>
          </div>
        )}

        {(isLogin || isSignup) && (
          <>
            <div className="auth-divider">
              <span>OR</span>
            </div>

            <button
              type="button"
              className="google-signin-button"
              onClick={() => handleSocialSignIn("google")}
              disabled={loading}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 48 48"
                aria-hidden="true"
              >
                <path
                  fill="#EA4335"
                  d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                />
                <path
                  fill="#4285F4"
                  d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.76 7.18l7.73 6C44.42 37.95 46.98 31.73 46.98 24.55z"
                />
                <path
                  fill="#FBBC05"
                  d="M10.53 28.59A14.4 14.4 0 0 1 9.75 24c0-1.59.27-3.13.76-4.59l-7.98-6.19A23.9 23.9 0 0 0 0 24c0 3.87.93 7.52 2.56 10.78l7.97-6.19z"
                />
                <path
                  fill="#34A853"
                  d="M24 48c6.48 0 11.93-2.13 15.91-5.8l-7.73-6c-2.15 1.45-4.91 2.3-8.18 2.3-6.26 0-11.57-4.22-13.46-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                />
              </svg>

              Continue with Google
            </button>

            <button
              type="button"
              className="github-signin-button"
              onClick={() => handleSocialSignIn("github")}
              disabled={loading}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M12 .9a11.1 11.1 0 0 0-3.51 21.63c.56.1.76-.24.76-.54v-2.1c-3.1.67-3.76-1.32-3.76-1.32-.5-1.29-1.23-1.63-1.23-1.63-1.01-.69.08-.68.08-.68 1.12.08 1.71 1.15 1.71 1.15.99 1.7 2.6 1.21 3.23.92.1-.72.39-1.21.71-1.49-2.47-.28-5.07-1.23-5.07-5.48 0-1.21.43-2.2 1.15-2.98-.12-.28-.5-1.41.11-2.94 0 0 .94-.3 3.05 1.14a10.6 10.6 0 0 1 5.55 0c2.11-1.44 3.05-1.14 3.05-1.14.61 1.53.23 2.66.11 2.94.72.78 1.15 1.77 1.15 2.98 0 4.26-2.61 5.19-5.09 5.47.4.35.76 1.02.76 2.06v3.1c0 .3.2.65.77.54A11.1 11.1 0 0 0 12 .9Z" />
              </svg>

              Continue with GitHub
            </button>
          </>
        )}

        <div className="auth-switch">

          {isLogin && (
            <>
              Don't have an account?

              <button
                type="button"
                onClick={() => changeMode("signup")}
                disabled={loading}
              >
                Sign Up
              </button>
            </>
          )}

          {isSignup && (
            <>
              Already have an account?

              <button
                type="button"
                onClick={() => changeMode("login")}
                disabled={loading}
              >
                Sign In
              </button>
            </>
          )}

          {(isReset || isRecovery) && (
            <button
              type="button"
              onClick={() => changeMode("login")}
              disabled={loading}
            >
              Back to Sign In
            </button>
          )}

        </div>

      </div>
    </div>
  );
}

export default Auth;
