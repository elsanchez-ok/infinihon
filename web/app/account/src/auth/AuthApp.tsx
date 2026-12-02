import { useEffect, useRef } from "react";
import { AuthBrandPanel, AuthMark } from "./AuthVisual";
import { ThemeToggle } from "../components/ui";
import { ForgotPasswordForm, LoginForm, RegisterForm } from "./AuthForms";
import { startDemoSession } from "../account/accountService";
import "./auth.css";

type AuthMode = "login" | "register" | "recovery";

function modeFromPath(pathname: string): AuthMode {
  if (pathname.replace(/\/$/, "") === "/auth/register") return "register";
  if (pathname.replace(/\/$/, "") === "/auth/forgot-password") return "recovery";
  return "login";
}

export default function AuthApp({ pathname, navigate }: { pathname: string; navigate: (to: string) => void }) {
  const mode = modeFromPath(pathname);
  const lastMode = useRef<AuthMode>(mode);

  useEffect(() => {
    const pageTitles: Record<AuthMode, string> = {
      login: "Acceso | InfiniHon Corp.",
      register: "Crear cuenta | InfiniHon Corp.",
      recovery: "Recuperar acceso | InfiniHon Corp.",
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

      <header className="auth-header">
        <AuthMark compact />
        <div className="auth-header-actions">
          <ThemeToggle />
          <a className="auth-exit-link" href="/">Volver al sitio <span aria-hidden="true">↗</span></a>
        </div>
      </header>

      <main className="auth-shell">
        <AuthBrandPanel />
        <section className="auth-panel" id="auth-form" aria-label="Acceso a InfiniHon Corp.">
          <div className="auth-panel-inner">
            <div className="auth-panel-brand">
              <AuthMark />
              <span className="auth-panel-brand-index">/ CUENTA</span>
            </div>

            <div key={mode} className="auth-view-transition">
              {mode === "login" && <LoginForm navigate={navigate} />}
              {mode === "register" && <RegisterForm navigate={navigate} />}
              {mode === "recovery" && <ForgotPasswordForm navigate={navigate} />}
            </div>

            <div className="auth-panel-footnote">
              <span className="auth-footnote-dash" />
              Un espacio para gestionar tu acceso al ecosistema InfiniHon Corp.
            </div>
          </div>
          <footer className="auth-panel-footer">
            <span>© {new Date().getFullYear()} InfiniHon Corp.</span>
            <span>PORTAL DIGITAL <span className="auth-footer-separator">/</span> HONDURAS</span>
          </footer>
          <a
            href="/portal-cliente"
            onClick={(e) => { e.preventDefault(); startDemoSession(); navigate("/portal-cliente"); }}
            className="auth-demo-entry"
          >
            <span>Explorar el portal en modo demostración <span aria-hidden="true">→</span></span>
            <small>Autenticación segura por correo y contraseña. Tus datos quedan protegidos en tu cuenta.</small>
          </a>
        </section>
      </main>
    </div>
  );
}