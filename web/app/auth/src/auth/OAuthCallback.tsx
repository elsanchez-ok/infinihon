import { useEffect, useState } from "react";
import { AuthBrandPanel, AuthMark } from "./AuthVisual";
import { AuthLink, AuthFeedback } from "./AuthFields";
import { completeInfiniHonLogin } from "./infinihon";
import "./auth.css";

type State = "working" | "done" | "error";

/**
 * `/oauth/callback` — vuelta del consentimiento de InfiniHon.
 *
 * Aterriza aquí tras autorizar el acceso con la propia cuenta. Canjea el
 * código (PKCE), guarda la sesión de InfiniHon y vuelve al portal. El código
 * es de un solo uso: la URL se limpia al terminar para que recargar no intente
 * canjearlo otra vez.
 */
export default function OAuthCallback({ navigate }: { navigate: (to: string) => void }) {
  const [state, setState] = useState<State>("working");
  const [message, setMessage] = useState("");
  const [target, setTarget] = useState("/portal-cliente");

  useEffect(() => {
    let cancelled = false;
    document.title = "Conectando tu cuenta | InfiniHon Corp.";
    (async () => {
      const result = await completeInfiniHonLogin();
      if (cancelled) return;
      if (!result.ok) {
        window.history.replaceState(null, "", "/oauth/callback");
        setState("error");
        setMessage(result.error);
        return;
      }
      const destination = result.session.returnTo || "/portal-cliente";
      setTarget(destination);
      setMessage(result.session.profile.email);
      setState("done");
      window.history.replaceState(null, "", "/oauth/callback");
      // Deja ver la confirmación y sigue al portal.
      window.setTimeout(() => {
        if (!cancelled) window.location.assign(destination);
      }, 1100);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="auth-page">
      <main className="auth-stage">
        <AuthBrandPanel />
        <section className="auth-panel" aria-labelledby="oauth-callback-title">
          <div className="auth-panel-inner">
            <div className="auth-panel-topbar">
              <AuthMark compact />
              <div className="auth-panel-topbar-actions">
                <a className="auth-exit-link" href="/">Volver al sitio <span aria-hidden="true">↗</span></a>
              </div>
            </div>

          {state === "working" && (
            <div className="auth-oauth-loading" role="status" aria-live="polite">
              <span className="auth-oauth-spinner" aria-hidden="true" />
              <p>Verificando tu cuenta de InfiniHon...</p>
            </div>
          )}

          {state === "done" && (
            <div role="status" aria-live="polite">
              <div className="auth-form-heading">
                <div className="auth-form-eyebrow">
                  <span className="auth-form-eyebrow-line" /> 04 <span className="auth-form-eyebrow-separator">/</span> ACCESO CON INFINIHON
                </div>
                <h1 id="oauth-callback-title" tabIndex={-1}>Acceso autorizado.</h1>
                <p>Entraste como <strong>{message}</strong>. Te llevamos a tu portal.</p>
              </div>
              <AuthLink href={target} navigate={navigate} className="auth-completion-action">
                Continuar ahora <span aria-hidden="true">↗</span>
              </AuthLink>
            </div>
          )}

          {state === "error" && (
            <div role="alert">
              <div className="auth-form-heading">
                <div className="auth-form-eyebrow">
                  <span className="auth-form-eyebrow-line" /> 04 <span className="auth-form-eyebrow-separator">/</span> ACCESO CON INFINIHON
                </div>
                <h1 id="oauth-callback-title" tabIndex={-1}>No se pudo entrar.</h1>
                <p>InfiniHon no completó la autorización.</p>
              </div>
              <AuthFeedback type="error">{message}</AuthFeedback>
              <div className="auth-form-switch">
                <AuthLink href="/auth" navigate={navigate}>&larr; Volver al inicio de sesión</AuthLink>
              </div>
            </div>
          )}
          </div>
        </section>
      </main>
    </div>
  );
}
