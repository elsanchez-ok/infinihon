/**
 * ATELIER — acceso con la cuenta de InfiniHon (OAuth 2.1 + PKCE).
 *
 * Es el MISMO InfiniHon el que actúa como proveedor de identidad: el usuario
 * autoriza a "InfiniHon (acceso a la propia cuenta)" en la pantalla de
 * consentimiento y vuelve aquí con un código. Como el cliente es público no
 * hay `client_secret`: lo que protege el intercambio es PKCE (S256).
 *
 * Este módulo no debe confundirse con `lib/supabase.ts`, que gestiona la
 * sesión nativa de Supabase (correo/contraseña y Google). Aquí la sesión es
 * del propio OAuth Server y se guarda aparte, para no mezclar formatos.
 */

const AUTHORIZE_URL = "https://jcizfmpagprxyhvzuymx.supabase.co/auth/v1/oauth/authorize";
const TOKEN_URL = "https://jcizfmpagprxyhvzuymx.supabase.co/auth/v1/oauth/token";
const USERINFO_URL = "https://jcizfmpagprxyhvzuymx.supabase.co/auth/v1/oauth/userinfo";

/** Cliente público registrado para este mismo sitio (sin secret). */
const CLIENT_ID = "fee06c34-5fce-448a-9edb-3f096d3e282a";
const SCOPES = "openid email profile";
const REDIRECT_PATH = "/oauth/callback";

const PKCE_KEY = "infinihon.oauth.pkce.v1";

export interface InfiniHonProfile {
  id: string;
  email: string;
  name: string;
  picture: string;
  emailVerified: boolean;
}

export interface InfiniHonSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  idToken: string;
  profile: InfiniHonProfile;
  returnTo: string;
}

export type StartResult = { ok: true } | { ok: false; error: string };
export type CompleteResult =
  | { ok: true; session: InfiniHonSession }
  | { ok: false; error: string };

/* ─────────── base64url / PKCE ─────────── */

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomVerifier(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32))); // 43 caracteres
}

async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

function redirectUri(): string {
  return `${window.location.origin}${REDIRECT_PATH}`;
}

/* ─────────── flujo ─────────── */

/**
 * Paso 1: sale del sitio hacia la pantalla de consentimiento de InfiniHon.
 * El `code_verifier` y el `state` quedan en `sessionStorage`: viven solo en
 * esta pestaña y se borran en cuanto se usan.
 */
export async function startInfiniHonLogin({ returnTo = "/portal-cliente" } = {}): Promise<StartResult> {
  try {
    const verifier = randomVerifier();
    const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
    window.sessionStorage.setItem(PKCE_KEY, JSON.stringify({ verifier, state, returnTo, ts: Date.now() }));

    const params = new URLSearchParams({
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: redirectUri(),
      scope: SCOPES,
      state,
      code_challenge: await challengeFor(verifier),
      code_challenge_method: "S256",
    });
    window.location.assign(`${AUTHORIZE_URL}?${params.toString()}`);
    return { ok: true };
  } catch {
    return { ok: false, error: "El navegador bloqueó el almacenamiento de la sesión." };
  }
}

async function tokenRequest(body: Record<string, string>) {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.access_token) {
    return {
      ok: false as const,
      error: String(data?.error_description || data?.error || `InfiniHon respondió ${response.status}.`),
    };
  }
  return { ok: true as const, data };
}

/** El perfil se lee del endpoint OIDC (respuesta del servidor sobre TLS). */
async function fetchProfile(accessToken: string) {
  const response = await fetch(USERINFO_URL, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.sub) return { ok: false as const, error: "No se pudo leer tu perfil de InfiniHon." };
  const profile: InfiniHonProfile = {
    id: String(data.sub),
    email: String(data.email ?? ""),
    name: String(data.name ?? "").trim() || String(data.email ?? ""),
    picture: String(data.picture ?? ""),
    emailVerified: data.email_verified === true,
  };
  return { ok: true as const, profile };
}

/**
 * Paso 2: vuelta a `/oauth/callback?code=…&state=…`. Valida el `state`,
 * canjea el código y guarda la sesión de InfiniHon.
 */
export async function completeInfiniHonLogin(search = window.location.search): Promise<CompleteResult> {
  const query = new URLSearchParams(search);

  const error = query.get("error");
  if (error) {
    return {
      ok: false,
      error:
        error === "access_denied"
          ? "Cancelaste el acceso con InfiniHon."
          : query.get("error_description") || "InfiniHon no pudo completar el acceso.",
    };
  }

  const code = query.get("code");
  if (!code) return { ok: false, error: "La respuesta de InfiniHon llegó incompleta." };

  let stored: { verifier?: string; state?: string; returnTo?: string } | null = null;
  try {
    stored = JSON.parse(window.sessionStorage.getItem(PKCE_KEY) || "null");
  } catch {
    stored = null;
  }
  window.sessionStorage.removeItem(PKCE_KEY);

  if (!stored?.verifier) {
    return { ok: false, error: "Tu navegador perdió el estado del acceso. Inténtalo de nuevo desde el inicio de sesión." };
  }
  if (stored.state !== query.get("state")) {
    return { ok: false, error: "La verificación de seguridad del acceso falló. Inténtalo de nuevo." };
  }

  const tokens = await tokenRequest({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri(),
    client_id: CLIENT_ID,
    code_verifier: stored.verifier,
  });
  if (!tokens.ok) return { ok: false, error: tokens.error };

  const profile = await fetchProfile(tokens.data.access_token);
  if (!profile.ok) return { ok: false, error: profile.error };

  return {
    ok: true,
    session: {
      accessToken: tokens.data.access_token,
      refreshToken: tokens.data.refresh_token ?? "",
      expiresAt: Date.now() + (Number(tokens.data.expires_in) || 3600) * 1000,
      idToken: tokens.data.id_token ?? "",
      profile: profile.profile,
      returnTo: typeof stored.returnTo === "string" ? stored.returnTo : "/portal-cliente",
    },
  };
}
