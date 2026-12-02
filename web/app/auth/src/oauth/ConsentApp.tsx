import { useCallback, useEffect, useState } from "react";
import { AuthBrandPanel, AuthMark } from "../auth/AuthVisual";
import { authSignOut, clearSession, getAccessToken, getSessionUser, type SessionUser } from "../lib/supabase";
import {
  SCOPE_LABELS,
  getAuthorizationDetails,
  isSafeRedirect,
  submitConsent,
  type OAuthAuthorizationDetails,
} from "./consentApi";
import "./consent.css";

/**
 * Pantalla de consentimiento del OAuth 2.1 Server de InfiniHon.
 *
 * Supabase Auth actúa como proveedor de identidad ("Continuar con InfiniHon")
 * para apps de terceros — hoy Atelier Graphics. El flujo completo:
 *
 *   1. Atelier manda a la persona a
 *      /auth/v1/oauth/authorize?client_id=…&redirect_uri=…&code_challenge=…
 *   2. Supabase valida y redirige AQUÍ con ?authorization_id=…
 *   3. Esta pantalla exige sesión de InfiniHon (si no hay, manda a /auth
 *      conservando el authorization_id).
 *   4. Muestra qué app pide acceso y con qué permisos (scopes).
 *   5. Al aprobar/denegar, Supabase emite el código y devuelve la URL a la
 *      que hay que volver (la app cliente).
 *
 * Si la persona ya autorizó antes a ese cliente, Supabase autoaprueba y esta
 * pantalla no se muestra: se redirige directo.
 */

/** A dónde mandar a iniciar sesión, conservando la solicitud pendiente.
 * /auth lee `?redirect=` (validado contra rutas internas) y, tras un login
 * correcto, regresa exactamente aquí. */
function loginUrlWithReturn(authorizationId: string | null): string {
  if (!authorizationId) return "/auth";
  return `/auth?redirect=${encodeURIComponent(`/oauth-consent?authorization_id=${authorizationId}`)}`;
}

type View =
  | { kind: "loading" }
  | { kind: "need-login" }
  | { kind: "consent"; details: OAuthAuthorizationDetails }
  | { kind: "working"; details: OAuthAuthorizationDetails }
  | { kind: "error"; reason: "missing" | "expired" | "unauthorized" | "unavailable" | "network" | "storage" };

const ERROR_COPY: Record<Extract<View, { kind: "error" }>["reason"], { title: string; body: string }> = {
  missing: {
    title: "Solicitud incompleta.",
    body: "Esta pantalla necesita el identificador de la autorización que envió la aplicación. Vuelve a intentar el acceso desde la app.",
  },
  expired: {
    title: "La solicitud expiró.",
    body: "Las solicitudes de autorización duran unos 10 minutos. Regresa a la aplicación e inicia el acceso otra vez.",
  },
  unauthorized: {
    title: "Tu sesión ya no es válida.",
    body: "Inicia sesión de nuevo en InfiniHon para continuar con la autorización.",
  },
  unavailable: {
    title: "Acceso con InfiniHon no disponible.",
    body: "El proveedor de identidad todavía no responde desde este proyecto. Inténtalo más tarde o usa tu correo y contraseña.",
  },
  network: {
    title: "Sin conexión con InfiniHon.",
    body: "No se pudo hablar con el servicio de cuentas. Revisa tu conexión e inténtalo de nuevo.",
  },
  storage: {
    title: "No se pudo guardar la sesión.",
    body: "Tu navegador bloqueó el almacenamiento local. Desactiva el modo privado o permite datos del sitio para continuar.",
  },
};

export default function ConsentApp({ navigate }: { navigate: (to: string) => void }) {
  const [view, setView] = useState<View>({ kind: "loading" });
  const [user, setUser] = useState<SessionUser | null>(null);
  const authorizationId = new URLSearchParams(window.location.search).get("authorization_id");

  // Carga inicial: exige sesión y pide los datos de la solicitud pendiente.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!authorizationId) {
        setView({ kind: "error", reason: "missing" });
        return;
      }
      const token = await getAccessToken();
      if (cancelled) return;
      if (!token) {
        setView({ kind: "need-login" });
        return;
      }
      const sessionUser = await getSessionUser();
      if (cancelled) return;
      if (!sessionUser) {
        setView({ kind: "need-login" });
        return;
      }
      setUser(sessionUser);

      const result = await getAuthorizationDetails(authorizationId, token);
      if (cancelled) return;
      if (!result.ok) {
        // 401/403 con token en mano = la sesión dejó de servir a mitad de
        // camino: se limpia y se ofrece volver a entrar.
        if (result.reason === "unauthorized") clearSession();
        setView({ kind: "error", reason: result.reason });
        return;
      }
      if (result.alreadyApproved) {
        // Ya había consentimiento para este cliente: no se pregunta otra vez.
        window.location.assign(isSafeRedirect(result.redirectUrl) ? result.redirectUrl : "/portal-cliente");
        return;
      }
      setView({ kind: "consent", details: result.details });
    })();
    return () => { cancelled = true; };
  }, [authorizationId]);

  const decide = useCallback(
    async (action: "approve" | "deny") => {
      if (view.kind !== "consent" || !authorizationId) return;
      const details = view.details;
      setView({ kind: "working", details });
      const token = await getAccessToken();
      if (!token) {
        setView({ kind: "need-login" });
        return;
      }
      const result = await submitConsent(authorizationId, action, token);
      if (!result.ok) {
        if (result.reason === "unauthorized") clearSession();
        setView({ kind: "error", reason: result.reason });
        return;
      }
      if (!isSafeRedirect(result.redirectUrl)) {
        setView({ kind: "error", reason: "unavailable" });
        return;
      }
      // Sustituye la entrada del historial: volver atrás no debe reabrir esta
      // pantalla con un código de autorización ya consumido.
      window.location.replace(result.redirectUrl);
    },
    [authorizationId, view],
  );

  async function switchAccount() {
    // Cerrar sesión aquí NO cierra la sesión de Google del navegador (igual
    // que en /auth): solo la de InfiniHon. Luego se vuelve a la solicitud.
    await authSignOut();
    setUser(null);
    setView({ kind: "need-login" });
  }

  return (
    <div className="auth-page consent-page">
      <main className="auth-stage">
        <AuthBrandPanel />

        <section className="auth-panel consent-panel" id="consent" aria-label="Autorización de acceso a tu cuenta de InfiniHon">
          <div className="auth-panel-inner">
            <div className="auth-panel-topbar">
              <AuthMark compact />
              <div className="auth-panel-topbar-actions">
                <a className="auth-exit-link" href="/">Cancelar <span aria-hidden="true">↗</span></a>
              </div>
            </div>

            {view.kind === "loading" && (
              <div className="auth-oauth-loading" role="status" aria-live="polite">
                <span className="auth-oauth-spinner" aria-hidden="true" />
                <p>Comprobando la solicitud de acceso...</p>
              </div>
            )}

            {view.kind === "need-login" && (
              <div className="auth-view-transition">
                <div className="auth-form-heading">
                  <div className="auth-form-eyebrow">
                    <span className="auth-form-eyebrow-line" aria-hidden="true" />
                    <span>Cuenta InfiniHon</span>
                    <span className="auth-form-eyebrow-separator" aria-hidden="true">/</span>
                    <span>Acceso a aplicación</span>
                  </div>
                  <h1 tabIndex={-1}>Primero inicia sesión.</h1>
                  <p>
                    Para autorizar el acceso, InfiniHon necesita saber que esta cuenta es tuya.
                    Te llevamos al acceso del sitio y regresas aquí automáticamente.
                  </p>
                </div>
                <button
                  type="button"
                  className="auth-submit consent-primary"
                  onClick={() => navigate(loginUrlWithReturn(authorizationId))}
                >
                  Iniciar sesión y continuar <span className="auth-submit-arrow" aria-hidden="true">↗</span>
                </button>
                <p className="consent-fineprint">
                  ¿Todavía no tienes cuenta de InfiniHon? Puedes <a className="auth-inline-link" href={`/auth/register?redirect=${encodeURIComponent(`/oauth-consent?authorization_id=${authorizationId ?? ""}`)}`}>crear una</a> y volver a esta solicitud.
                </p>
              </div>
            )}

            {(view.kind === "consent" || view.kind === "working") && (
              <div className="auth-view-transition" key="consent-card">
                <div className="auth-form-heading">
                  <div className="auth-form-eyebrow">
                    <span className="auth-form-eyebrow-line" aria-hidden="true" />
                    <span>Solicitud de acceso</span>
                  </div>
                  <h1 tabIndex={-1}>¿Autorizas a {view.details.client.name}?</h1>
                  <p>
                    Esta aplicación quiere usar tu cuenta de InfiniHon. Si autorizas, podrá entrar
                    con tu identidad sin ver ni guardar tu contraseña.
                  </p>
                </div>

                <div className="consent-client">
                  <div className="consent-client-mark" aria-hidden="true">
                    {view.details.client.logo_uri
                      ? <img src={view.details.client.logo_uri} alt="" />
                      : view.details.client.name.trim().charAt(0).toUpperCase()}
                  </div>
                  <div className="consent-client-copy">
                    <strong>{view.details.client.name}</strong>
                    <span>{view.details.client.uri ?? view.details.redirect_uri}</span>
                  </div>
                  <span className="consent-badge">Verificado por InfiniHon</span>
                </div>

                <ul className="consent-scopes" aria-label="Permisos solicitados">
                  {(view.details.scope?.trim() ? view.details.scope.split(" ") : ["openid", "email"]).map((scope) => {
                    const label = SCOPE_LABELS[scope];
                    return (
                      <li key={scope}>
                        <span className="consent-scope-check" aria-hidden="true">✓</span>
                        <span>
                          <strong>{label?.title ?? scope}</strong>
                          {label && <em>{label.detail}</em>}
                        </span>
                      </li>
                    );
                  })}
                </ul>

                {user && (
                  <p className="consent-account">
                    Autorizas con <strong>{user.email}</strong>
                    {" · "}
                    <button type="button" className="consent-link" onClick={switchAccount} disabled={view.kind === "working"}>
                      usar otra cuenta
                    </button>
                  </p>
                )}

                <div className="consent-actions">
                  <button
                    type="button"
                    className="auth-submit consent-approve"
                    onClick={() => decide("approve")}
                    disabled={view.kind === "working"}
                    aria-busy={view.kind === "working"}
                  >
                    {view.kind === "working" ? <span className="auth-submit-spinner" aria-hidden="true" /> : null}
                    {view.kind === "working" ? "Autorizando..." : "Autorizar acceso"}
                  </button>
                  <button
                    type="button"
                    className="consent-deny"
                    onClick={() => decide("deny")}
                    disabled={view.kind === "working"}
                  >
                    Denegar
                  </button>
                </div>

                <p className="consent-fineprint">
                  Puedes revocar este acceso más adelante desde tu portal de cuenta. InfiniHon no
                  comparte tu contraseña con la aplicación.
                </p>
              </div>
            )}

            {view.kind === "error" && (
              <div className="auth-view-transition">
                <div className="auth-form-heading">
                  <div className="auth-form-eyebrow">
                    <span className="auth-form-eyebrow-line" aria-hidden="true" />
                    <span>No se pudo autorizar</span>
                  </div>
                  <h1 tabIndex={-1}>{ERROR_COPY[view.reason].title}</h1>
                  <p>{ERROR_COPY[view.reason].body}</p>
                </div>
                <div className="consent-actions">
                  {(view.reason === "expired" || view.reason === "missing" || view.reason === "unavailable") && (
                    <button type="button" className="auth-submit consent-approve" onClick={() => navigate("/portal-cliente")}>
                      Ir a mi cuenta <span className="auth-submit-arrow" aria-hidden="true">↗</span>
                    </button>
                  )}
                  {(view.reason === "unauthorized" || view.reason === "network") && (
                    <button type="button" className="auth-submit consent-approve" onClick={() => navigate(loginUrlWithReturn(authorizationId))}>
                      Volver a iniciar sesión <span className="auth-submit-arrow" aria-hidden="true">↗</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
