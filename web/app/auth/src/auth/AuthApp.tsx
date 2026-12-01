import { useEffect, useRef, useState } from "react";
import { AuthBrandPanel, AuthMark } from "./AuthVisual";
import { ForgotPasswordForm, LoginForm, RegisterForm, ResetPasswordForm } from "./AuthForms";
import { captureRecoveryTokens, consumeOAuthRedirect, isAdminUser, postLoginPath } from "../lib/supabase";
import "./auth.css";

type AuthMode = "login" | "register" | "recovery" | "reset";

function modeFromPath(pathname: string): AuthMode {
  const clean = pathname.replace(/\/$/, "");
  if (clean === "/auth/register") return "register";
  if (clean === "/auth/forgot-password") return "recovery";
  // Pantalla final de recuperación: escribe la contraseña nueva. Se sirve en
  // /auth/reset-password (el enlace del correo llega a /auth con el token).
  if (clean === "/auth/reset-password") return "reset";
  return "login";
}

/** "checking"/"redirecting" mientras se procesa una vuelta de Microsoft (redirección completa). */
type OAuthStatus = "idle" | "checking" | "redirecting";

/** Aviso flotante sobre el escenario (fuera de la tarjeta de cristal) para
 * fallos de login social, tanto el de Google (ID token, sin redirección)
 * como el de Microsoft (redirección completa, ver consumeOAuthRedirect). */
function SocialAuthErrorToast({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="auth-toast auth-toast-error" role="alert">
      <span className="auth-toast-icon" aria-hidden="true">!</span>
      <p>No pudimos completar el acceso con ese proveedor. Inténtalo de nuevo o usa tu correo y contraseña.</p>
      <button type="button" className="auth-toast-dismiss" onClick={onDismiss} aria-label="Cerrar aviso">×</button>
    </div>
  );
}

export default function AuthApp({ pathname, navigate }: { pathname: string; navigate: (to: string) => void }) {
  const mode = modeFromPath(pathname);
  const lastMode = useRef<AuthMode>(mode);
  const [oauthStatus, setOauthStatus] = useState<OAuthStatus>(
    () => (window.location.hash.length > 1 ? "checking" : "idle"),
  );
  const [socialAuthError, setSocialAuthError] = useState(false);
  // "capturing" mientras se lee el enlace del correo de recuperación, que llega
  // con los tokens en el fragmento (#access_token=…&type=recovery) o en ?code=.
  const [recoveryStatus, setRecoveryStatus] = useState<"idle" | "capturing">(mode === "reset" ? "idle" : "capturing");

  useEffect(() => {
    if (recoveryStatus !== "capturing") return;
    let cancelled = false;
    (async () => {
      const captured = await captureRecoveryTokens();
      if (cancelled) return;
      setRecoveryStatus("idle");
      if (captured === "captured") {
        // Hay una sesión de recuperación válida: a la pantalla de contraseña.
        window.location.assign("/auth/reset-password");
        return;
      }
      if (captured === "expired") {
        navigate("/auth/reset-password");
      }
    })();
    return () => { cancelled = true; };
  }, [recoveryStatus, navigate]);

  useEffect(() => {
    if (oauthStatus !== "checking") return;
    let cancelled = false;
    (async () => {
      const outcome = consumeOAuthRedirect();
      if (outcome === "none") { if (!cancelled) setOauthStatus("idle"); return; }
      if (outcome === "error") { if (!cancelled) { setOauthStatus("idle"); setSocialAuthError(true); } return; }
      if (!cancelled) setOauthStatus("redirecting");
      const admin = await isAdminUser();
      window.location.assign(admin ? "/admin" : postLoginPath());
    })();
    return () => { cancelled = true; };
  }, [oauthStatus]);

  useEffect(() => {
    const pageTitles: Record<AuthMode, string> = {
      login: "Acceso | InfiniHon Corp.",
      register: "Crear cuenta | InfiniHon Corp.",
      recovery: "Recuperar acceso | InfiniHon Corp.",
      reset: "Nueva contraseña | InfiniHon Corp.",
    };
    document.title = pageTitles[mode];
    document.querySelector('meta[name="description"]')?.setAttribute(
      "content",
      "Portal de acceso de InfiniHon Corp. Inicia sesión, crea tu cuenta o recupera el acceso al ecosistema tecnológico.",
    );
    if (lastMode.current !== mode) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>(".auth-view-transition h1")?.focus());
      lastMode.current = mode;
    }
    return () => {
      document.title = "InfiniHon Corp. Store — Tecnología e infraestructura";
      document.querySelector('meta[name="description"]')?.setAttribute(
        "content",
        "InfiniHon Corp. Store — tecnología, infraestructura y servicios para construir lo que sigue.",
      );
    };
  }, [mode]);

  return (
    <div className="auth-page">
      <a className="auth-skip" href="#auth-form">Saltar al formulario</a>

      {/* Escenario de pantalla completa: la imagen de marca cubre todo el
          fondo y la tarjeta de cristal flota centrada sobre ella, con
          espacio holgado alrededor en cualquier tamaño de pantalla. */}
      <main className="auth-stage">
        <AuthBrandPanel />

        {/* Aviso de fallo de login social: vive sobre el escenario, fuera de
            la tarjeta, para no interferir con el formulario. */}
        {socialAuthError && <SocialAuthErrorToast onDismiss={() => setSocialAuthError(false)} />}

        <section className="auth-panel" id="auth-form" aria-label="Acceso a InfiniHon Corp.">
          <div className="auth-panel-inner">
            <div className="auth-panel-topbar">
              <AuthMark compact />
              <div className="auth-panel-topbar-actions">
                <a className="auth-exit-link" href="/">Volver al sitio <span aria-hidden="true">↗</span></a>
              </div>
            </div>

            {(oauthStatus === "checking" || oauthStatus === "redirecting" || recoveryStatus === "capturing") ? (
              <div className="auth-oauth-loading" role="status" aria-live="polite">
                <span className="auth-oauth-spinner" aria-hidden="true" />
                <p>{recoveryStatus === "capturing" ? "Comprobando el enlace de recuperación..." : "Conectando tu cuenta..."}</p>
              </div>
            ) : (
              <div key={mode} className="auth-view-transition">
                {mode === "login" && <LoginForm navigate={navigate} onSocialAuthError={() => setSocialAuthError(true)} />}
                {mode === "register" && <RegisterForm navigate={navigate} />}
                {mode === "recovery" && <ForgotPasswordForm navigate={navigate} />}
                {mode === "reset" && <ResetPasswordForm navigate={navigate} />}
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
