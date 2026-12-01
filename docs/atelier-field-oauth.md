# Tarea para IA — Login "Continuar con InfiniHon" en Atelier Field

Especificación lista para entregar a un agente/IA que edite el repositorio
`github.com/sarch-codelab/Atelier-Field`. Está escrita con nombres de archivo,
constantes y código reales del repo (verificados el 2026-12-01), no con
suposiciones.

> **Prompt corto para pegarle a la IA:**
> "Implementá el login OAuth 2.1 con InfiniHon en este repo de Atelier Field
> siguiendo al pie de la letra `docs/atelier-infinihon-oauth.md`: nueva ruta
> `/auth/callback`, módulo `src/infinihon.js` con PKCE, botón 'Continuar con
> InfiniHon' en `src/Auth.jsx` y el rewrite en `vercel.json`. No cambies el
> comportamiento del login por correo/contraseña existente."

---

## 1. Contexto

InfiniHon (`infinihon.vercel.app`) ya funciona como **proveedor de identidad
OAuth 2.1 / OIDC** sobre Supabase Auth. Un usuario con cuenta de InfiniHon puede
autorizar a Atelier y Atelier recibe, a cambio, un `access_token`, un
`refresh_token` y un `id_token` que identifican a esa persona.

Objetivo de esta tarea: que en Atelier Field exista un botón **"Continuar con
InfiniHon"** que haga el flujo completo y deje al usuario con sesión en Atelier.

**Alcance acordado (modo A):** el login con InfiniHon convive **en paralelo** con
el login por correo/contraseña que ya existe. No se elimina ni se modifica el
comportamiento de `src/account.js`.

## 2. Datos del proveedor (copiar tal cual)

```js
const INFINIHON_URL = 'https://jcizfmpagprxyhvzuymx.supabase.co';
const INFINIHON_CLIENT_ID = '8bc4a7c5-5578-4c98-88d1-4554ab861836'; // cliente público: NO hay secret
const INFINIHON_SCOPES = 'openid email profile';
```

Endpoints (todos bajo `${INFINIHON_URL}`):

| Uso | Endpoint |
| --- | --- |
| Autorizar (navegador) | `GET /auth/v1/oauth/authorize` |
| Canjear código por tokens | `POST /auth/v1/oauth/token` |
| Renovar | `POST /auth/v1/oauth/token` (`grant_type=refresh_token`) |
| Datos del usuario | `GET /auth/v1/oauth/userinfo` |
| Claves públicas (JWKS) | `GET /auth/v1/.well-known/jwks.json` |

Redirect URI registrado en Supabase — **coincidencia exacta, sin comodines**:

```
https://atelier-graphics.vercel.app/auth/callback
```

Para probar en local hace falta registrar **además** en Supabase
(Authentication → OAuth Apps → Atelier Graphics) el redirect
`http://localhost:5173/auth/callback`. Si no se registra, `/authorize` responde
`400 invalid redirect_uri` y no hay nada que depurar en el código.

## 3. Hechos del repo que la IA NO debe romper

- Stack: **Vite 6 + React 19**, sin router (sin react-router). El ruteo es manual.
- El ruteo vive al final de `src/main.jsx`:

  ```js
  const currentPath = location.pathname.replace(/\/$/, '') || '/';
  const isField = currentPath === '/field' || (currentPath === '/' && !!parsePairingHash(location.href));
  const isAuth = currentPath === '/auth';
  createRoot(document.getElementById('root')).render(isField ? <App/> : isAuth ? <Auth/> : currentPath === '/studio' ? <Studio/> : currentPath === '/' ? <Landing/> : <NotFound/>);
  ```

  Cualquier ruta no listada cae en `<NotFound/>` (404), que es justo lo que pasa
  hoy con `/auth/callback`.
- `vercel.json` **solo** reescribe `/studio`, `/field` y `/auth` a `/index.html`.
  Sin agregar el callback deja de funcionar en producción aunque el código esté
  bien (el build es estático).
- `src/account.js` gestiona la sesión de Atelier en `localStorage` con la clave
  `atelier.account.v1` y la forma
  `{ token, account: { id, email, name }, apiUrl }`. `saveAccount()` es privada
  (no exportada); se exportan `readAccount`, `clearAccount`, `login`,
  `register`, `studioInfo`, `apiBase`, `cleanApiUrl`.
- `src/Auth.jsx` es la página `/auth`. Ya tiene dos modos (`login` / `register`)
  con un `role="tablist"` y su propio `auth.css`.
- No hay ninguna librería JWT ni cliente de Supabase instalada. **No agregar
  dependencias nuevas**: el flujo se resuelve con `fetch` y WebCrypto.

## 4. Cambios, en orden

### 4.1 `vercel.json` — publicar la ruta

```json
{
  "rewrites": [
    { "source": "/studio", "destination": "/index.html" },
    { "source": "/field", "destination": "/index.html" },
    { "source": "/auth", "destination": "/index.html" },
    { "source": "/auth/callback", "destination": "/index.html" }
  ]
}
```

### 4.2 Nuevo archivo `src/infinihon.js`

Módulo autocontenido con el flujo PKCE. Debe exportar: `startInfiniHonLogin`,
`completeInfiniHonLogin`, `readInfiniHonSession`, `clearInfiniHonSession`,
`refreshInfiniHonSession`.

```js
/**
 * ATELIER — acceso con la cuenta de InfiniHon (OAuth 2.1 + PKCE).
 *
 * InfiniHon actúa como proveedor de identidad: no se comparte ni se pide
 * ninguna contraseña, y como el cliente es PÚBLICO no existe client_secret
 * (PKCE es lo que protege el intercambio del código).
 *
 * Flujo: /authorize → pantalla de InfiniHon → /auth/callback?code=… →
 * POST /oauth/token → userinfo.
 */

const INFINIHON_URL = 'https://jcizfmpagprxyhvzuymx.supabase.co';
const INFINIHON_CLIENT_ID = '8bc4a7c5-5578-4c98-88d1-4554ab861836';
const INFINIHON_SCOPES = 'openid email profile';
const REDIRECT_PATH = '/auth/callback';

const SESSION_KEY = 'atelier.infinihon.v1';
const PKCE_KEY = 'atelier.infinihon.pkce.v1';

/** base64url sin padding, tal como exige PKCE (RFC 7636). */
function base64url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomVerifier() {
  return base64url(crypto.getRandomValues(new Uint8Array(32))); // 43 caracteres
}

async function challengeFor(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

function redirectUri() {
  return `${location.origin}${REDIRECT_PATH}`;
}

/** 1. Manda al usuario a la pantalla de consentimiento de InfiniHon. */
export async function startInfiniHonLogin({ returnTo = '/auth' } = {}) {
  const verifier = randomVerifier();
  const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
  // El verifier y el state viven solo en esta pestaña hasta volver.
  try {
    sessionStorage.setItem(PKCE_KEY, JSON.stringify({ verifier, state, returnTo, ts: Date.now() }));
  } catch {
    return { ok: false, error: 'El navegador bloqueó el almacenamiento de la sesión.' };
  }
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: INFINIHON_CLIENT_ID,
    redirect_uri: redirectUri(),
    scope: INFINIHON_SCOPES,
    state,
    code_challenge: await challengeFor(verifier),
    code_challenge_method: 'S256',
  });
  location.assign(`${INFINIHON_URL}/auth/v1/oauth/authorize?${params.toString()}`);
  return { ok: true };
}

async function tokenRequest(body) {
  const response = await fetch(`${INFINIHON_URL}/auth/v1/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.access_token) {
    return {
      ok: false,
      error: data?.error_description || data?.error || `InfiniHon respondió ${response.status}.`,
    };
  }
  return { ok: true, data };
}

/** Perfil desde el endpoint OIDC (fuente de verdad, sobre TLS). */
async function fetchProfile(accessToken) {
  const response = await fetch(`${INFINIHON_URL}/auth/v1/oauth/userinfo`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.sub) return { ok: false, error: 'No se pudo leer tu perfil de InfiniHon.' };
  return {
    ok: true,
    profile: {
      id: String(data.sub),
      email: String(data.email || ''),
      name: String(data.name || '').trim() || String(data.email || ''),
      picture: String(data.picture || ''),
      emailVerified: data.email_verified === true,
    },
  };
}

function saveSession(session) {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    /* sin persistencia: la sesión vive hasta cerrar la pestaña */
  }
  return session;
}

/** 2. Se llama desde /auth/callback con la query string de vuelta. */
export async function completeInfiniHonLogin(search = location.search) {
  const query = new URLSearchParams(search);
  const error = query.get('error');
  if (error) {
    // El usuario denegó, o la solicitud caducó (10 minutos).
    const denied = error === 'access_denied';
    return {
      ok: false,
      error: denied
        ? 'Cancelaste el acceso con InfiniHon.'
        : query.get('error_description') || 'InfiniHon no pudo completar el acceso.',
    };
  }
  const code = query.get('code');
  if (!code) return { ok: false, error: 'La respuesta de InfiniHon llegó incompleta.' };

  let stored = null;
  try {
    stored = JSON.parse(sessionStorage.getItem(PKCE_KEY) || 'null');
  } catch {
    stored = null;
  }
  sessionStorage.removeItem(PKCE_KEY);
  if (!stored?.verifier) {
    return { ok: false, error: 'Tu navegador perdió el estado del acceso. Intentá de nuevo desde /auth.' };
  }
  // Protección CSRF: el state debe ser el mismo que generamos.
  if (stored.state !== query.get('state')) {
    return { ok: false, error: 'La verificación de seguridad del acceso falló. Intentá de nuevo.' };
  }

  const tokens = await tokenRequest({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri(),
    client_id: INFINIHON_CLIENT_ID,
    code_verifier: stored.verifier,
  });
  if (!tokens.ok) return tokens;

  const profile = await fetchProfile(tokens.data.access_token);
  if (!profile.ok) return profile;

  const session = saveSession({
    accessToken: tokens.data.access_token,
    refreshToken: tokens.data.refresh_token || '',
    expiresAt: Date.now() + (Number(tokens.data.expires_in) || 3600) * 1000,
    idToken: tokens.data.id_token || '',
    profile: profile.profile,
    returnTo: typeof stored.returnTo === 'string' ? stored.returnTo : '/auth',
  });
  return { ok: true, session };
}

export function readInfiniHonSession() {
  try {
    const parsed = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    if (!parsed || typeof parsed.accessToken !== 'string' || !parsed.profile?.id) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearInfiniHonSession() {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    /* nada que borrar */
  }
}

/** Renueva el access token cuando caduca (1 hora). */
export async function refreshInfiniHonSession() {
  const current = readInfiniHonSession();
  if (!current?.refreshToken) return { ok: false, error: 'No hay sesión de InfiniHon.' };
  const result = await tokenRequest({
    grant_type: 'refresh_token',
    refresh_token: current.refreshToken,
    client_id: INFINIHON_CLIENT_ID,
  });
  if (!result.ok) {
    clearInfiniHonSession();
    return result;
  }
  saveSession({
    ...current,
    accessToken: result.data.access_token,
    // Supabase puede rotar el refresh token: guardar siempre el nuevo si viene.
    refreshToken: result.data.refresh_token || current.refreshToken,
    expiresAt: Date.now() + (Number(result.data.expires_in) || 3600) * 1000,
    idToken: result.data.id_token || current.idToken,
  });
  return { ok: true };
}
```

**Reglas de seguridad que la IA debe respetar:**

- Nunca agregar `client_secret` al frontend: el cliente es público.
- Validar `state` antes de canjear (ya está en el código) y borrar el `verifier`
  del `sessionStorage` en cuanto se use.
- No confiar en el `id_token` decodificado a mano para tomar decisiones: la
  identidad se toma de `userinfo` (respuesta del servidor por TLS). El
  `id_token` se guarda solo por si más adelante se quiere validar la firma con
  el JWKS (`ES256`, endpoint `/auth/v1/.well-known/jwks.json`).
- No usar `localStorage` para el `code_verifier` (debe morir con la pestaña).

### 4.3 Nuevo archivo `src/AuthCallback.jsx`

Página puente: procesa la vuelta, muestra estado y redirige.

```jsx
import React, { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import './auth.css';
import { completeInfiniHonLogin } from './infinihon.js';

/**
 * /auth/callback — vuelta del consentimiento de InfiniHon.
 * No tiene UI propia más allá del estado: canjea el código y vuelve a /auth
 * (o a donde el usuario iba) con la sesión ya guardada.
 */
export default function AuthCallback() {
  const [status, setStatus] = useState('working'); // working | done | error
  const [message, setMessage] = useState('');
  const [target, setTarget] = useState('/auth');

  useEffect(() => {
    document.title = 'Conectando tu cuenta — Atelier Graphics';
    let cancelled = false;
    (async () => {
      const result = await completeInfiniHonLogin();
      if (cancelled) return;
      if (!result.ok) {
        setStatus('error');
        setMessage(result.error);
        return;
      }
      setStatus('done');
      setMessage(result.session.profile.email);
      setTarget(result.session.returnTo || '/auth');
      // Reemplaza la entrada del historial: el código ya se consumió y no
      // debe reutilizarse al volver atrás.
      window.setTimeout(() => {
        if (!cancelled) location.replace(result.session.returnTo || '/auth');
      }, 1200);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="auth-page">
      <main className="auth-main">
        <section className="auth-panel">
          <div className="auth-panel-inner">
            <div className="auth-panel-top">
              <img src="/atelier-mark.svg" alt="" />
              <span>ATELIER GRAPHICS</span>
            </div>
            <div className="auth-label">
              <span /> CUENTA INFINIHON
            </div>

            {status === 'working' && (
              <>
                <h2 id="auth-title">Conectando<span>.</span></h2>
                <p className="auth-intro">Estamos verificando tu cuenta de InfiniHon.</p>
              </>
            )}

            {status === 'done' && (
              <>
                <h2 id="auth-title">Listo<span>.</span></h2>
                <p className="auth-intro">
                  Entraste como <strong>{message}</strong>. Te llevamos de vuelta.
                </p>
                <a className="auth-login active" href={target}>
                  Continuar <ArrowRight size={18} />
                </a>
              </>
            )}

            {status === 'error' && (
              <>
                <h2 id="auth-title">No se pudo<span>.</span></h2>
                <p className="auth-intro">{message}</p>
                <a className="auth-login active" href="/auth">
                  <ArrowLeft size={18} /> Volver al acceso
                </a>
              </>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
```

> Si `auth.css` no tiene las clases usadas (`auth-panel-inner`, `auth-label`,
> `auth-login`), usar las que existan en `src/Auth.jsx` y no inventar estilos
> nuevos: la página debe verse igual que `/auth`.

### 4.4 `src/main.jsx` — ruteo

Agregar el import y una rama que tenga prioridad sobre las demás:

```js
import AuthCallback from './AuthCallback.jsx';
```

```js
const isAuthCallback = currentPath === '/auth/callback';
createRoot(document.getElementById('root')).render(
  isField ? <App/>
    : isAuthCallback ? <AuthCallback/>
    : isAuth ? <Auth/>
    : currentPath === '/studio' ? <Studio/>
    : currentPath === '/' ? <Landing/>
    : <NotFound/>
);
```

Nota: `isAuth` compara `=== '/auth'`, así que no hay colisión con
`/auth/callback`, pero el callback debe evaluarse **antes** para no caer en
`isField` ni en `NotFound`.

### 4.5 `src/Auth.jsx` — el botón

1. Importar: `import { clearInfiniHonSession, readInfiniHonSession, startInfiniHonLogin } from './infinihon.js';`
2. Estado: `const [infinihonSession, setInfinihonSession] = useState(() => readInfiniHonSession());` y `const [infinihonBusy, setInfiniHonBusy] = useState(false);`
3. Al montar, si hay query `?error=` (por ejemplo el usuario canceló y volvió a
   `/auth`), mostrar ese mensaje en el bloque de error existente.
4. Encima del `role="tablist"` de `Entrar / Crear cuenta`, agregar:

```jsx
<button
  type="button"
  className="auth-login"            /* reutilizar la clase que ya existe */
  disabled={infinihonBusy}
  onClick={async () => {
    setInfiniHonBusy(true);
    const result = await startInfiniHonLogin({ returnTo: '/auth' });
    if (!result.ok) {
      setInfiniHonBusy(false);
      setError(result.error);
    }
    // en el caso feliz el navegador ya salió hacia InfiniHon
  }}
>
  Continuar con InfiniHon <ArrowRight size={18} />
</button>
<div className="auth-separator"><span>o continúa con tu correo</span></div>
```

5. En la rama `session ? (...)`, si además hay `infinihonSession`, mostrar una
   línea extra con el correo de InfiniHon y un botón "Desconectar InfiniHon"
   que llame a `clearInfiniHonSession()` y actualice el estado.

**Importante:** no tocar `accountLogin` / `accountRegister` ni el formulario
existente. Los dos accesos conviven.

### 4.6 (Opcional, solo si se pide) relacionar con la cuenta de Atelier

Si más adelante el relay de Atelier quiere aceptar el JWT de InfiniHon, el
`sub` de `userinfo` (UUID de Supabase) es la clave estable a usar en lugar de
crear una cuenta nueva con contraseña. **No implementar esto ahora**: requiere
cambios en el servicio (`/api/accounts/*`), que no está en este repo.

## 5. Casos límite que la implementación debe cubrir

| Caso | Comportamiento esperado |
| --- | --- |
| El usuario pulsa "Denegar" en InfiniHon | Vuelve a `/auth/callback?error=access_denied`; mensaje claro y enlace a `/auth` |
| La solicitud caduca (TTL 10 min) | `error`/`error_description` de Supabase; mismo tratamiento |
| Se recarga `/auth/callback` con el mismo `code` | Segundo intento falla (`invalid_grant`): mostrar error, no bucle |
| Se abre `/auth/callback` sin `code` ni `error` | "respuesta incompleta", enlace a `/auth` |
| `state` no coincide | Abortar el canje (posible CSRF) |
| El usuario ya autorizó antes | InfiniHon no muestra la pantalla y vuelve directo con `code` (autoaprobación) |
| Access token vencido (1 h) | `refreshInfiniHonSession()` antes de llamar a `userinfo` |
| Navegador sin `sessionStorage` (modo privado estricto) | Mensaje claro al iniciar, sin romper la página |
| Se entra desde un preview de Vercel (`*.vercel.app`) | No funciona: el redirect está registrado solo para el dominio exacto. Documentarlo, no intentar arreglarlo con comodines |

## 6. Cómo probar (checklist de aceptación)

1. `npm run build` compila sin errores y sin dependencias nuevas en
   `package.json`.
2. En producción, `https://atelier-graphics.vercel.app/auth` muestra
   **"Continuar con InfiniHon"** sin romper el formulario actual.
3. Al pulsarlo, el navegador va al `/authorize` de Supabase y de ahí a la
   pantalla de InfiniHon con la tarjeta "Atelier Graphics".
4. Al autorizar, la URL final es
   `https://atelier-graphics.vercel.app/auth/callback?code=…&state=…` (ya **no**
   404) y aparece "Conectando…" → "Listo".
5. `localStorage['atelier.infinihon.v1']` contiene `accessToken`,
   `refreshToken`, `profile.id` (UUID) y `profile.email`.
6. `sessionStorage['atelier.infinihon.pkce.v1']` quedó **borrado**.
7. Entrar de nuevo: InfiniHon ya no pregunta (consentimiento recordado) y el
   flujo cierra en menos de 2 segundos.
8. `/auth` sigue funcionando con correo/contraseña, sin cambios de
   comportamiento.
9. Pulsar "Denegar" en la pantalla de InfiniHon devuelve un mensaje de error
   legible, no una pantalla en blanco.

## 7. Qué NO hacer

- No agregar `client_secret` ni variables de entorno con secretos.
- No agregar `@supabase/supabase-js` ni librerías JWT: no hacen falta.
- No cambiar el `redirect_uri` (debe ser exactamente
  `https://atelier-graphics.vercel.app/auth/callback`, o el que se registre en
  Supabase para local).
- No tocar `src/account.js`, `src/Studio.jsx` ni la lógica de conexión
  Field↔Studio.
- No crear una ruta `/oauth/consent` en Atelier: esa pantalla vive en InfiniHon.

## 8. Referencia

Documentación del lado de InfiniHon (flujo completo, diagrama y decisiones):
`https://github.com/elsanchez-ok/infinihon/blob/main/docs/oauth-infinihon.md`
