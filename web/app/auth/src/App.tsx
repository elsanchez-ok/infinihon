import { useCallback, useEffect, useState } from "react";
import StoreApp from "./store/StoreApp";
import AuthApp from "./auth/AuthApp";
import ConsentApp from "./oauth/ConsentApp";
import OAuthCallback from "./auth/OAuthCallback";

export default function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname);

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = useCallback((to: string) => {
    // `to` puede traer query string (p. ej. "/auth/register?redirect=..."). La URL
    // del navegador se actualiza completa, pero el estado de ruta interno solo
    // guarda el path: así la comparación de rutas no se rompe con el query string.
    const current = window.location.pathname + window.location.search;
    if (current !== to) window.history.pushState(null, "", to);
    setPathname(to.split("?")[0]);
    window.scrollTo({ top: 0, behavior: "instant" });
  }, []);

  // Pantalla de consentimiento del OAuth 2.1 Server ("Continuar con
  // InfiniHon" para apps de terceros, p. ej. Atelier Graphics). Supabase
  // manda aquí con ?authorization_id=... (ver web/app/auth/src/oauth).
  //
  // Se aceptan las dos formas porque el "Authorization Path" del panel de
  // Supabase se configura a mano y es fácil que quede como /oauth/consent
  // (que es el ejemplo de la documentación de Supabase) en vez de
  // /oauth-consent. La ruta canónica del sitio es /oauth-consent.
  if (pathname === "/oauth-consent" || pathname === "/oauth/consent") {
    return <ConsentApp navigate={navigate} />;
  }

  // Vuelta del consentimiento cuando el usuario autoriza a InfiniHon con su
  // propia cuenta (botón "Continuar con InfiniHon" del login). Va antes que la
  // rama de /auth porque comparte prefijo conceptual pero no es /auth.
  if (pathname === "/oauth/callback") {
    return <OAuthCallback navigate={navigate} />;
  }

  if (pathname === "/auth" || pathname.startsWith("/auth/")) {
    return <AuthApp pathname={pathname} navigate={navigate} />;
  }

  return <StoreApp />;
}
