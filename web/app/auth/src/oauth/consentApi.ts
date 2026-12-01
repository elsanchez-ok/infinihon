/**
 * Cliente mínimo de la API de consentimiento del OAuth 2.1 Server de Supabase
 * Auth (GoTrue). Lo usa la pantalla /oauth-consent.
 *
 * Por qué se llama a mano en vez de usar `@supabase/supabase-js`
 * (`supabase.auth.oauth.getAuthorizationDetails` / `approveAuthorization`):
 * este repositorio no tiene dependencias externas de Supabase (ver el
 * comentario de cabecera de ../lib/supabase.ts) y la sesión ya vive en el
 * almacenamiento propio del sitio (localStorage/sessionStorage con las
 * claves infinihon.auth.session*). Los dos endpoints son estables y están
 * documentados; el SDK solo los envuelve:
 *
 *   GET  /auth/v1/oauth/authorizations/{authorization_id}
 *        → { authorization_id, redirect_uri, client: { id, name, uri,
 *            logo_uri }, user: { id, email }, scope }
 *   POST /auth/v1/oauth/authorizations/{authorization_id}/consent
 *        body { action: "approve" | "deny" }
 *        → { redirect_url }
 *
 * Ambos exigen el JWT del usuario (Authorization: Bearer) y la apikey del
 * proyecto, y solo funcionan si el OAuth Server está activado en el
 * proyecto de Supabase.
 */

import { SupabaseError, sb } from "../lib/supabase";

/** Datos del cliente OAuth que pide acceso (la app de terceros). */
export interface OAuthClientInfo {
  id: string;
  name: string;
  /** Sitio del cliente, si lo registró en Supabase. */
  uri?: string | null;
  /** Logo del cliente, si lo registró en Supabase. */
  logo_uri?: string | null;
}

export interface OAuthAuthorizationDetails {
  authorization_id: string;
  redirect_uri: string;
  client: OAuthClientInfo;
  user?: { id: string; email?: string };
  /** Scopes pedidos, separados por espacios: "openid email profile". */
  scope?: string;
}

export type ConsentResult =
  /** redirect_url: a dónde hay que llevar al navegador para volver a la app. */
  | { ok: true; redirectUrl: string }
  | { ok: false; reason: "expired" | "unauthorized" | "unavailable" | "network" };

/** Error tipado para distinguir "no hay sesión" de "la solicitud expiró". */
export type ConsentLookup =
  /** La persona ya había autorizado a este cliente: no hay que preguntar. */
  | { ok: true; alreadyApproved: true; redirectUrl: string }
  | { ok: true; alreadyApproved: false; details: OAuthAuthorizationDetails }
  | { ok: false; reason: "expired" | "unauthorized" | "unavailable" | "network" };

function classify(error: unknown): "expired" | "unauthorized" | "unavailable" | "network" {
  if (!(error instanceof SupabaseError)) return "network";
  if (error.status === 401 || error.status === 403) return "unauthorized";
  if (error.status === 404 || error.status === 400) return "expired";
  // 404 en el endpoint completo = el OAuth Server no está activado.
  if (error.status === 0) return "network";
  return "unavailable";
}

/**
 * Pide a Supabase los datos de la solicitud pendiente.
 *
 * Ojo con el caso "ya aprobado antes": según el flujo documentado, si la
 * persona ya dio consentimiento a ese cliente con los mismos scopes,
 * Supabase autoaprueba y el cuerpo que devuelve trae directamente
 * `redirect_url` en vez de los datos del cliente. En ese caso no tiene
 * sentido molestar con una pantalla de permiso: se devuelve la URL final.
 */
export async function getAuthorizationDetails(
  authorizationId: string,
  accessToken: string,
): Promise<ConsentLookup> {
  try {
    const json = (await sb(`/auth/v1/oauth/authorizations/${encodeURIComponent(authorizationId)}`, {
      token: accessToken,
    })) as Partial<OAuthAuthorizationDetails> & { redirect_url?: string };

    if (json?.redirect_url) {
      return { ok: true, alreadyApproved: true, redirectUrl: json.redirect_url };
    }
    if (!json?.client?.name) {
      // Respuesta inesperada: no se puede mostrar la pantalla con garantías.
      return { ok: false, reason: "unavailable" };
    }
    return { ok: true, alreadyApproved: false, details: json as OAuthAuthorizationDetails };
  } catch (error) {
    return { ok: false, reason: classify(error) };
  }
}

/** Envía la decisión de la persona y devuelve la URL de vuelta a la app. */
export async function submitConsent(
  authorizationId: string,
  action: "approve" | "deny",
  accessToken: string,
): Promise<ConsentResult> {
  try {
    const json = (await sb(`/auth/v1/oauth/authorizations/${encodeURIComponent(authorizationId)}/consent`, {
      method: "POST",
      token: accessToken,
      body: { action },
    })) as { redirect_url?: string };
    if (!json?.redirect_url) return { ok: false, reason: "unavailable" };
    return { ok: true, redirectUrl: json.redirect_url };
  } catch (error) {
    return { ok: false, reason: classify(error) };
  }
}

/**
 * Comprueba que la URL de vuelta sea un destino HTTP(S) navegable antes de
 * mandar el navegador allí. El destino real lo decide el `redirect_uri` que la
 * app cliente registró en Supabase (Supabase lo valida contra esa lista y no
 * admite comodines), así que aquí no se puede —ni se debe— restringir a un
 * origen concreto: es otra app, no este sitio. Esta validación solo evita
 * schemes raros (`javascript:`, `data:`…) en caso de respuesta inesperada.
 */
export function isSafeRedirect(url: string): boolean {
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.protocol === "https:") return true;
    // http solo para desarrollo local (loopback), nunca para un host público.
    return parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

/** Texto legible para cada scope estándar soportado por Supabase Auth. */
export const SCOPE_LABELS: Record<string, { title: string; detail: string }> = {
  openid: {
    title: "Identificar tu cuenta",
    detail: "Confirmar quién eres y que la sesión es de InfiniHon.",
  },
  email: {
    title: "Ver tu correo electrónico",
    detail: "Compartir el correo y si está verificado.",
  },
  profile: {
    title: "Ver tu perfil",
    detail: "Compartir tu nombre y tu foto de perfil.",
  },
  phone: {
    title: "Ver tu teléfono",
    detail: "Compartir el número y si está verificado.",
  },
};
