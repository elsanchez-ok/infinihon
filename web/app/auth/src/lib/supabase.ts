/**
 * Cliente mínimo de Supabase (REST + GoTrue) sin dependencias externas.
 * Usado por /auth, /account y /admin. La sesión se guarda en el navegador:
 * localStorage si el usuario marca "Recordarme", sessionStorage si no.
 */

export const SUPABASE_URL = "https://jcizfmpagprxyhvzuymx.supabase.co";
const PUBLISHABLE_KEY = "sb_publishable_f8X-zd5BTDecZwdGSKLZsw_9P6Dm8Uf";

const LS_KEY = "infinihon.auth.session";
const SS_KEY = "infinihon.auth.session.mem";

interface Tokens { access_token: string; refresh_token: string; expires_at: number }
export type PendingTokens = Tokens;
export interface AuthUser { id: string; email: string; firstName: string; lastName: string }

export class SupabaseError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

/* ─────────── REST helper ─────────── */

export async function sb(path: string, opts: { method?: string; body?: unknown; token?: string | null; prefer?: string } = {}) {
  const headers: Record<string, string> = { apikey: PUBLISHABLE_KEY, "Content-Type": "application/json" };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.prefer) headers.Prefer = opts.prefer;
  let res: Response;
  try {
    res = await fetch(`${SUPABASE_URL}${path}`, {
      method: opts.method ?? "GET",
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new SupabaseError(0, "network");
  }
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const j = await res.json();
      msg = j.message ?? j.error_description ?? j.msg ?? msg;
    } catch { /* sin cuerpo JSON */ }
    throw new SupabaseError(res.status, msg);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

/* ─────────── Sesión ─────────── */

function readStorage(key: string): Tokens | null {
  try {
    const raw = window.localStorage.getItem(key) ?? window.sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Tokens) : null;
  } catch { return null; }
}

function writeStorage(t: Tokens, remember: boolean) {
  try {
    window.localStorage.removeItem(LS_KEY);
    window.sessionStorage.removeItem(SS_KEY);
    (remember ? window.localStorage : window.sessionStorage).setItem(remember ? LS_KEY : SS_KEY, JSON.stringify(t));
  } catch { /* almacenamiento no disponible */ }
}

export function clearSession() {
  try {
    window.localStorage.removeItem(LS_KEY);
    window.sessionStorage.removeItem(SS_KEY);
  } catch { /* noop */ }
}

/** Refresca el access token si expiró (o si se fuerza). Devuelve tokens válidos o null. */
async function validTokens(force = false): Promise<Tokens | null> {
  const t = readStorage(LS_KEY) ?? readStorage(SS_KEY);
  if (!t?.refresh_token) return null;
  if (!force && t.expires_at > Date.now() + 30_000) return t;
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: PUBLISHABLE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: t.refresh_token }),
    });
    if (!res.ok) { clearSession(); return null; }
    const j = await res.json();
    const next: Tokens = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in ?? 3600) * 1000 };
    const remembered = Boolean(window.localStorage.getItem(LS_KEY));
    writeStorage(next, remembered);
    return next;
  } catch {
    return t.expires_at > Date.now() ? t : null; // sin red: usa lo vigente
  }
}

export async function getAccessToken(): Promise<string | null> {
  return (await validTokens())?.access_token ?? null;
}

export interface SessionUser { id: string; email: string; firstName: string; lastName: string }

/** Usuario de la sesión actual (o null). Refresca el token si hace falta. */
export async function getSessionUser(): Promise<SessionUser | null> {
  const t = await validTokens();
  if (!t) return null;
  try {
    const u = await sb("/auth/v1/user", { token: t.access_token }) as {
      id: string; email?: string; user_metadata?: Record<string, string>;
    };
    if (!u?.id) { clearSession(); return null; }
    return {
      id: u.id,
      email: u.email ?? "",
      firstName: u.user_metadata?.firstName ?? "",
      lastName: u.user_metadata?.lastName ?? "",
    };
  } catch (e) {
    if (e instanceof SupabaseError && (e.status === 401 || e.status === 403)) { clearSession(); return null; }
    return null;
  }
}

/* ─────────── OAuth (Google / Microsoft) ─────────── */

export type OAuthProvider = "google" | "azure";

/**
 * Construye la URL de autorización de GoTrue para iniciar el flujo OAuth.
 * Es una redirección de página completa: el navegador sale del sitio hacia
 * el proveedor (Google/Microsoft) y luego Supabase trae de vuelta al usuario
 * a `redirectTo`, con los tokens de sesión en el fragmento `#` de la URL.
 * No funciona hasta que el provider correspondiente esté activado con sus
 * credenciales en Supabase → Authentication → Providers.
 */
export function oauthAuthorizeUrl(provider: OAuthProvider, redirectTo: string): string {
  const params = new URLSearchParams({ provider, redirect_to: redirectTo });
  return `${SUPABASE_URL}/auth/v1/authorize?${params.toString()}`;
}

export type OAuthCallbackOutcome = "signed-in" | "error" | "none";

/**
 * Si la URL actual trae el fragmento que GoTrue añade al volver de un login
 * OAuth (`#access_token=...` o `#error=...`), guarda la sesión (o detecta el
 * fallo) y limpia el fragmento de la URL. Debe llamarse una sola vez al
 * montar la página de destino (`/auth`).
 */
export function consumeOAuthRedirect(): OAuthCallbackOutcome {
  const hash = window.location.hash;
  if (hash.length < 2) return "none";
  const params = new URLSearchParams(hash.slice(1));
  const accessToken = params.get("access_token");
  const refreshToken = params.get("refresh_token");
  const hasOAuthParams = accessToken || params.has("error") || params.has("error_description");
  if (!hasOAuthParams) return "none";
  // Limpia el fragmento para no dejar tokens ni errores visibles en la URL/historial.
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  if (!accessToken || !refreshToken) return "error";
  const expiresIn = Number(params.get("expires_in") ?? 3600);
  writeStorage({ access_token: accessToken, refresh_token: refreshToken, expires_at: Date.now() + expiresIn * 1000 }, true);
  return "signed-in";
}

/* ─────────── Auth ─────────── */

export type AuthOutcome =
  | { ok: true }
  | { ok: false; reason: "invalid-credentials" | "rate-limited" | "network" | "email-unconfirmed" };

function mapAuthError(status: number, message?: string): AuthOutcome {
  if (status === 429) return { ok: false, reason: "rate-limited" };
  if (status === 0) return { ok: false, reason: "network" };
  // Defensa en profundidad: si alguna vez se reactiva la confirmación de correo
  // (mailer_autoconfirm = false en Supabase), un intento de login con cuenta sin
  // confirmar no debe reportarse como "contraseña incorrecta".
  if (status === 400 && /confirm/i.test(message ?? "")) return { ok: false, reason: "email-unconfirmed" };
  return { ok: false, reason: "invalid-credentials" };
}

/**
 * Guarda en el navegador unos tokens ya obtenidos (login o registro). Se
 * expone por separado de `authSignIn`/`authSignUp` a propósito: entre
 * obtener los tokens y persistirlos, el llamador (authService) decide si la
 * cuenta ya está verificada (ver `isEmailVerified`) — si no lo está, NO se
 * debe llamar a esta función todavía, para que una pestaña nueva en /account
 * no entre con una sesión que aún no pasó el código de verificación.
 */
export function persistSession(tokens: Tokens, remember: boolean) {
  writeStorage(tokens, remember);
}

export async function authSignIn(email: string, password: string): Promise<AuthOutcome & { tokens?: Tokens }> {
  try {
    const j = await sb("/auth/v1/token?grant_type=password", { method: "POST", body: { email, password, gotrue_meta_security: { captcha_token: undefined } } });
    const t: Tokens = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in ?? 3600) * 1000 };
    return { ok: true, tokens: t };
  } catch (e) {
    return e instanceof SupabaseError ? mapAuthError(e.status, e.message) : { ok: false, reason: "network" };
  }
}

export async function authSignUp(input: { firstName: string; lastName: string; email: string; password: string }): Promise<AuthOutcome & { session: boolean; tokens?: Tokens }> {
  try {
    const j = await sb("/auth/v1/signup", {
      method: "POST",
      body: { email: input.email, password: input.password, data: { firstName: input.firstName, lastName: input.lastName } },
    });
    if (j?.access_token && j?.refresh_token) {
      // confirmación de correo (de Supabase) desactivada: tokens inmediatos.
      // No se persisten aún — ver `persistSession` y el flujo de verificación
      // por código de 6 dígitos en authService.register.
      const t: Tokens = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in ?? 3600) * 1000 };
      return { ok: true, session: true, tokens: t };
    }
    return { ok: true, session: false }; // requiere confirmar correo
  } catch (e) {
    const base = e instanceof SupabaseError ? mapAuthError(e.status, e.message) : ({ ok: false, reason: "network" } as const);
    return { ...base, session: false };
  }
}

/**
 * Inicia sesión con el ID token que entrega Google Identity Services en el
 * propio navegador (sin redirección completa de página). GoTrue valida la
 * firma del token y el `nonce` directamente; no depende del Client Secret
 * configurado en el provider.
 */
export async function authSignInWithIdToken(provider: "google", idToken: string, nonce: string, remember: boolean): Promise<AuthOutcome> {
  try {
    const j = await sb("/auth/v1/token?grant_type=id_token", { method: "POST", body: { provider, id_token: idToken, nonce } });
    const t: Tokens = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in ?? 3600) * 1000 };
    writeStorage(t, remember);
    return { ok: true };
  } catch (e) {
    return e instanceof SupabaseError ? mapAuthError(e.status, e.message) : { ok: false, reason: "network" };
  }
}

export async function authRecover(email: string): Promise<AuthOutcome> {
  try {
    await sb("/auth/v1/recover", { method: "POST", body: { email } });
    return { ok: true };
  } catch (e) {
    return e instanceof SupabaseError ? mapAuthError(e.status, e.message) : { ok: false, reason: "network" };
  }
}

/* ─────────── Recuperación de contraseña ─────────── */

/**
 * Tokens de recuperación pendientes, guardados en `sessionStorage` (no en
 * `localStorage`: la capacidad de cambiar la contraseña no debe sobrevivir al
 * cierre de la pestaña).
 */
const RECOVERY_KEY = "infinihon.auth.recovery";

export interface RecoverySession {
  access_token: string;
  refresh_token?: string;
  expires_at: number;
}

export type RecoveryCapture = "captured" | "expired" | "none";

/**
 * Supabase Auth devuelve, al abrir el enlace del correo de recuperación, una de
 * dos formas:
 *
 *   a) `#access_token=…&refresh_token=…&type=recovery` (fragmento, flujo
 *      implícito: es lo que llega tras `/auth/v1/verify?…&type=recovery`).
 *   b) `?code=…&type=recovery` (flujo PKCE, `/auth/v1/verify` con redirect).
 *
 * Esta función normaliza ambas, exige que el tipo sea `recovery` (para no
 * confundir la vuelta de un login normal con un cambio de contraseña) y guarda
 * los tokens en `sessionStorage`. Devuelve `"none"` si la URL no trae nada de
 * recuperación, así la pantalla puede decidir si redirige a /auth.
 */
export async function captureRecoveryTokens(): Promise<RecoveryCapture> {
  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const queryParams = new URLSearchParams(window.location.search);
  const type = hashParams.get("type") ?? queryParams.get("type");
  const errorCode = hashParams.get("error_code") ?? queryParams.get("error_code");
  const error = hashParams.get("error") ?? queryParams.get("error");

  // Enlaces caducados o ya usados: Supabase vuelve con error explícito.
  if (type === "recovery" && (errorCode || error)) {
    clearRecoverySession();
    window.history.replaceState(null, "", "/auth/reset-password");
    return "expired";
  }
  if (type !== "recovery") return "none";

  const accessToken = hashParams.get("access_token");
  const refreshToken = hashParams.get("refresh_token") ?? undefined;
  const expiresIn = Number(hashParams.get("expires_in") ?? 3600);

  if (accessToken) {
    writeRecoverySession({ access_token: accessToken, refresh_token: refreshToken, expires_at: Date.now() + expiresIn * 1000 });
    // Limpia el fragmento: los tokens no deben quedar en la barra de
    // direcciones ni en el historial.
    window.history.replaceState(null, "", "/auth/reset-password");
    return "captured";
  }

  // Flujo PKCE: se canjea el código por una sesión de recuperación.
  const code = queryParams.get("code");
  if (code) {
    try {
      const j = await sb("/auth/v1/token?grant_type=pkce", { method: "POST", body: { auth_code: code } });
      writeRecoverySession({
        access_token: j.access_token,
        refresh_token: j.refresh_token,
        expires_at: Date.now() + Number(j.expires_in ?? 3600) * 1000,
      });
      window.history.replaceState(null, "", "/auth/reset-password");
      return "captured";
    } catch {
      clearRecoverySession();
      window.history.replaceState(null, "", "/auth/reset-password");
      return "expired";
    }
  }

  return "none";
}

function writeRecoverySession(session: RecoverySession) {
  try { window.sessionStorage.setItem(RECOVERY_KEY, JSON.stringify(session)); } catch { /* sin almacenamiento */ }
}

export function readRecoverySession(): RecoverySession | null {
  try {
    const raw = window.sessionStorage.getItem(RECOVERY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RecoverySession;
    return parsed?.access_token ? parsed : null;
  } catch { return null; }
}

export function clearRecoverySession() {
  try { window.sessionStorage.removeItem(RECOVERY_KEY); } catch { /* noop */ }
}

export type ChangePasswordOutcome =
  | { ok: true; redirect: string }
  | { ok: false; reason: "expired" | "same-password" | "weak" | "rate-limited" | "network" | "missing-session" };

/**
 * Cambia la contraseña de la sesión de recuperación y, si sale bien, persiste
 * esa misma sesión como sesión normal (el usuario queda con la sesión iniciada,
 * igual que en Supabase: cambiar la contraseña autentica).
 */
export async function changeRecoveryPassword(password: string): Promise<ChangePasswordOutcome> {
  const recovery = readRecoverySession();
  if (!recovery) return { ok: false, reason: "missing-session" };
  try {
    await sb("/auth/v1/user", { method: "PUT", token: recovery.access_token, body: { password } });
  } catch (e) {
    if (!(e instanceof SupabaseError)) return { ok: false, reason: "network" };
    if (e.status === 401 || e.status === 403) { clearRecoverySession(); return { ok: false, reason: "expired" }; }
    if (e.status === 429) return { ok: false, reason: "rate-limited" };
    if (e.status === 422 || e.status === 400) {
      if (/same|different from the old/i.test(e.message)) return { ok: false, reason: "same-password" };
      return { ok: false, reason: "weak" };
    }
    return { ok: false, reason: "network" };
  }

  // Sesión normal a partir de los tokens de recuperación.
  const tokens: Tokens = {
    access_token: recovery.access_token,
    refresh_token: recovery.refresh_token ?? "",
    expires_at: recovery.expires_at,
  };
  persistSession(tokens, true);
  clearRecoverySession();
  const admin = await isAdminUser();
  return { ok: true, redirect: destinationAfterLogin(admin) };
}

export async function authSignOut(): Promise<void> {
  const t = await validTokens(true);
  if (t) {
    try { await sb("/auth/v1/logout", { method: "POST", token: t.access_token }); } catch { /* cerrar igual */ }
  }
  clearSession();
}

/**
 * Lee `?redirect=` de la URL actual (p. ej. cuando /tienda envía al checkout
 * a registrarse). Solo acepta rutas relativas internas para evitar open-redirect
 * y nunca reenvía de vuelta a /auth.
 */
export function getSafeRedirect(): string | null {
  try {
    const r = new URLSearchParams(window.location.search).get("redirect");
    if (!r) return null;
    if (!r.startsWith("/") || r.startsWith("//") || r.includes("://")) return null;
    if (r.startsWith("/auth")) return null;
    // El OAuth Server de Supabase manda aquí con ?authorization_id=... :
    // tras iniciar sesión hay que devolver a la persona a esa solicitud de
    // consentimiento, no a /account. Se reconstruye en vez de confiar en la
    // cadena recibida, así no se puede colar una ruta arbitraria bajo
    // /oauth-consent. Sin identificador, esa pantalla no sirve de nada.
    if (r.startsWith("/oauth-consent") || r.startsWith("/oauth/consent")) {
      const authorizationId = new URLSearchParams(r.split("?")[1] ?? "").get("authorization_id");
      if (!authorizationId) return null;
      return `/oauth-consent?authorization_id=${encodeURIComponent(authorizationId)}`;
    }
    return r;
  } catch {
    return null;
  }
}

/** A dónde ir después de iniciar sesión, según la app actual (o el redirect pedido). */
export function postLoginPath(): string {
  return getSafeRedirect() ?? (window.location.pathname.startsWith("/admin") ? "/admin" : "/portal-cliente");
}

/**
 * Destino final tras autenticarse, cuando además se sabe si la cuenta es
 * administradora. Orden de prioridad:
 *   1. Lo que pidió la URL (`?redirect=...`): si alguien venía a mitad de un
 *      flujo — p. ej. la pantalla de consentimiento OAuth con
 *      `?authorization_id=...` — tiene que volver ahí, aunque sea admin.
 *   2. El centro de control, si es administrador.
 *   3. El portal de cuenta.
 */
export function destinationAfterLogin(isAdmin: boolean): string {
  return getSafeRedirect() ?? (isAdmin ? "/admin" : postLoginPath());
}

/**
 * Destino final tras autenticarse, cuando además se sabe si la cuenta es
 * administradora. Orden de prioridad:
 *   1. Lo que pidió la URL (`?redirect=...`): si alguien venía a mitad de un
 *      flujo — p. ej. la pantalla de consentimiento OAuth con
 *      `?authorization_id=...` — tiene que volver ahí, aunque sea admin.
 *   2. El centro de control, si es administrador.
 *   3. El portal de cuenta.
 */
export function destinationAfterLogin(isAdmin: boolean): string {
  return getSafeRedirect() ?? (isAdmin ? "/admin" : postLoginPath());
}

/**
 * Dispara (sin esperar su resultado) el correo de bienvenida de Zuri tras un
 * login exitoso, por correo/contraseña o con Google. La función de
 * servidor (`welcome-email`) es idempotente: solo envía el correo la
 * PRIMERA vez que se llama para cada cuenta — en cada inicio de sesión
 * posterior no hace nada. Por eso es seguro llamarla en todo login, sin
 * tener que distinguir aquí si es la primera vez.
 *
 * Se llama "a fuego y olvido" (no se espera la respuesta) para no retrasar
 * la redirección al portal: si falla, el usuario ya entró a su cuenta sin
 * problema, solo no recibió el correo.
 */
export function triggerWelcomeEmail(accessToken: string) {
  try {
    void fetch(`${SUPABASE_URL}/functions/v1/welcome-email`, {
      method: "POST",
      headers: { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    }).catch(() => { /* best-effort: no bloquea el login si falla */ });
  } catch { /* noop */ }
}

/** Consulta si la sesión actual pertenece a un administrador (profiles.is_admin). */
export async function isAdminUser(token?: string | null): Promise<boolean> {
  try {
    const t = token ?? (await getAccessToken());
    if (!t) return false;
    const rows = (await sb("/rest/v1/profiles?select=is_admin&limit=1", { token: t })) as { is_admin?: boolean }[];
    return Boolean(rows?.[0]?.is_admin);
  } catch {
    return false;
  }
}

/* ─────────── Verificación de correo por código de 6 dígitos ─────────── */

/** Consulta si profiles.email_verified_at ya está marcado para esta sesión. */
export async function isEmailVerified(token: string): Promise<boolean> {
  try {
    const rows = (await sb("/rest/v1/profiles?select=email_verified_at&limit=1", { token })) as { email_verified_at?: string | null }[];
    return Boolean(rows?.[0]?.email_verified_at);
  } catch {
    return false;
  }
}

/** Pide a la función de servidor que genere y envíe un código nuevo de 6 dígitos. */
export async function sendVerificationCode(token: string): Promise<boolean> {
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/send-verification-code`, {
      method: "POST",
      headers: { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    });
    return res.ok;
  } catch {
    return false;
  }
}

export type VerifyCodeReason = "invalid-code" | "expired" | "too-many-attempts" | "rate-limited" | "network";
export type VerifyCodeOutcome = { ok: true } | { ok: false; reason: VerifyCodeReason };

/** Confirma el código de 6 dígitos ingresado por el usuario. */
export async function verifyEmailCode(token: string, code: string): Promise<VerifyCodeOutcome> {
  try {
    const j = await sb("/functions/v1/verify-email-code", { method: "POST", token, body: { code } }) as { ok?: boolean; reason?: VerifyCodeReason };
    if (j?.ok) return { ok: true };
    return { ok: false, reason: j?.reason ?? "invalid-code" };
  } catch {
    return { ok: false, reason: "network" };
  }
}
