# OAuth 2.1 — "Continuar con InfiniHon"

InfiniHon funciona como **proveedor de identidad (OAuth 2.1 + OIDC)** para sus
proyectos de software. Así, una app como [Atelier Graphics](https://atelier-graphics.vercel.app/)
puede ofrecer "Continuar con InfiniHon" en vez de tener su propio registro de
contraseñas, y la cuenta que se usa es la misma que ya existe en
`infinihon.vercel.app`.

Quien implementa el servidor OAuth es **Supabase Auth (gotrue)**, no este
repositorio: el proyecto de Supabase tiene activado el *OAuth 2.1 Server*, que
expone los endpoints, emite los tokens y guarda los consentimientos. Este
repositorio solo aporta **la pantalla de consentimiento** (la que dice "¿Autorizas
a Atelier Graphics?") y el redirect para que esa pantalla exista en el dominio
del sitio.

> Estado actual: la organización ya tiene implementada la pantalla; falta
> activar el OAuth Server en el panel de Supabase y registrar el cliente de
> Atelier. Ver [Puesta en marcha](#puesta-en-marcha).

## Piezas

| Pieza | Dónde vive | Qué hace |
| --- | --- | --- |
| OAuth 2.1 Server | Proyecto Supabase (Authentication → OAuth Server) | Valida `client_id`/`redirect_uri`, crea la solicitud, emite el código de autorización y los tokens; expone JWKS y discovery OIDC |
| Pantalla de consentimiento | `web/app/auth/src/oauth/` → ruta `/oauth-consent` | Muestra qué app pide acceso y con qué permisos; aprueba o deniega |
| Cliente OAuth registrado | Panel de Supabase (Authentication → OAuth Apps) | Identifica a cada app (Atelier Field, Atelier Studio…) y sus redirect URIs exactos |
| Tokens | Los consume la app cliente (Atelier) | `access_token` (JWT de Supabase, respeta RLS), `refresh_token` y, con scope `openid`, `id_token` |

## Flujo completo

```
Atelier (navegador o app de escritorio)
   │ 1. genera code_verifier + code_challenge (PKCE, obligatorio en OAuth 2.1)
   ▼
GET https://jcizfmpagprxyhvzuymx.supabase.co/auth/v1/oauth/authorize
      ?response_type=code&client_id=<uuid de Atelier>
      &redirect_uri=https://atelier-graphics.vercel.app/auth/callback
      &scope=openid%20email%20profile&state=<aleatorio>
      &code_challenge=<S256>&code_challenge_method=S256
   │ 2. Supabase valida el cliente y redirige a:
   ▼
https://infinihon.vercel.app/{authorization_path}?authorization_id=<id>   ← esta repo
   │ 3. la pantalla exige sesión de InfiniHon (si no hay, /auth?redirect=…)
   │ 4. muestra la app y los permisos
   │ 5. POST /auth/v1/oauth/authorizations/<id>/consent  { action: approve|deny }
   │    (con el JWT del usuario) → devuelve redirect_url
   ▼
https://atelier-graphics.vercel.app/auth/callback?code=<código>&state=<state>
   │ 6. Atelier cambia el código por tokens:
   ▼
POST /auth/v1/oauth/token   (grant_type=authorization_code + code_verifier)
```

Detalles que importan:

- **PKCE es obligatorio** (`code_challenge_method=S256`). No hay flujo implícito.
- **La solicitud caduca** a los ~10 minutos (`authorization_ttl`, 600 s). Por eso
  la pantalla tiene un mensaje específico de "solicitud expiró".
- **Consentimiento recordado**: al aprobar, Supabase guarda el consentimiento
  para ese usuario + cliente + scopes. La próxima vez la pantalla no se muestra
  (se autoaprueba y el `GET /authorizations/<id>` devuelve directamente
  `redirect_url`).
- **Un `authorization_id` solo sirve una vez**; al consumirse, volver atrás no
  reabre la pantalla (`window.location.replace`).
- El `nonce` (si Atelier lo envía en el `/authorize`) queda guardado **en el
  servidor** dentro de la solicitud y se incluye en el `id_token`; la pantalla
  de consentimiento no tiene que transportarlo.
- El endpoint de consentimiento exige que el `Origin` de la petición sea el
  *Site URL* del proyecto. Como esta pantalla se sirve desde
  `infinihon.vercel.app`, coincide. **Si el sitio cambia de dominio, hay que
  actualizar `site_url` en Supabase Auth** o la pantalla devolverá 400.

### Scopes soportados

| Scope | Qué comparte |
| --- | --- |
| `openid` | Permite emitir `id_token` (requiere claves de firma asimétricas) |
| `email` | `email` y `email_verified` |
| `profile` | `name` y `picture` |
| `phone` | `phone_number` y `phone_number_verified` |

Los scopes **no** limitan el acceso a la base de datos: los tokens emitidos por
OAuth llevan el claim `client_id` y las mismas políticas RLS que un token
normal. Para restringir qué puede leer una app concreta se usan políticas RLS
con `(auth.jwt() ->> 'client_id')`.

## Código de este repositorio

| Archivo | Rol |
| --- | --- |
| `web/app/auth/src/oauth/consentApi.ts` | Cliente de los dos endpoints de consentimiento (sin dependencias: usa el helper `sb()` del sitio) |
| `web/app/auth/src/oauth/ConsentApp.tsx` | La pantalla (`/oauth-consent?authorization_id=…`) |
| `web/app/auth/src/oauth/consent.css` | Estilos propios, sobre la tarjeta de cristal de `/auth` |
| `web/app/auth/src/App.tsx` | Enruta `/oauth-consent` (y `/oauth/consent`) a `ConsentApp` |
| `web/app/auth/src/lib/supabase.ts` | `getSafeRedirect()`/`destinationAfterLogin()`: tras iniciar sesión se vuelve a la solicitud en curso, incluso siendo admin |
| `vercel.json`, `server.js` | Publican las dos rutas desde `auth.html` |

La pantalla **no usa** `@supabase/supabase-js`: el sitio habla con GoTrue por
REST (`/auth/v1/...`) con su propio almacenamiento de sesión. Los endpoints
usados son los mismos que envuelve el SDK:

```
GET  /auth/v1/oauth/authorizations/{authorization_id}
POST /auth/v1/oauth/authorizations/{authorization_id}/consent   { action }
```

## Puesta en marcha

### 1. Activar el OAuth Server (panel de Supabase)

**Authentication → OAuth Server**:

1. Activar *OAuth 2.1 server capabilities*.
2. **Authorization Path**: `/oauth-consent` (o `/oauth/consent`: el sitio
   acepta las dos). No confundir con la ruta del sitio: Supabase la combina con
   el *Site URL*, que ya es `https://infinihon.vercel.app`.
3. *Dynamic client registration*: dejar **desactivado** (solo hacen falta los
   clientes que registremos a mano).

### 2. Claves de firma asimétricas (obligatorio para `id_token`)

Hoy el proyecto firma los JWT con HS256 (secreto compartido). Con HS256 el
`id_token` de OIDC **falla**, y una app de terceros tendría que conocer el
secreto del proyecto para validar tokens. Antes de registrar clientes:

**Project Settings → JWT Keys** → migrar a claves asimétricas (ES256/RS256,
las de rotación). Después de eso los tokens se validan con el JWKS público:
`https://jcizfmpagprxyhvzuymx.supabase.co/auth/v1/.well-known/jwks.json`.

> Cambiar la firma invalida las sesiones abiertas (los usuarios vuelven a
> iniciar sesión una vez). Hacerlo en una ventana de poco tráfico.

### 3. Registrar el cliente de Atelier

**Authentication → OAuth Apps → Add a new client**:

- **Name**: `Atelier Graphics`
- **Client type**: `Public` (Field es una SPA y Studio es una app de escritorio:
  ninguna puede guardar un secret)
- **Redirect URIs** (coincidencia exacta, sin comodines y sin query string):
  - `https://atelier-graphics.vercel.app/auth/callback`
  - opcional, para Studio de escritorio: el deep link que use, p. ej.
    `atelier://auth/callback`

Guardar el **Client ID** (es público). Con cliente público **no hay secret**, y
el intercambio de tokens se autentica solo con `client_id` (PKCE es lo que da
la seguridad).

### 4. Verificar

1. Abrir el `/authorize` de arriba con el `client_id` real en una pestaña.
2. Debe caer en `https://infinihon.vercel.app/oauth-consent?authorization_id=…`,
   pedir sesión si no la hay, y mostrar la tarjeta de Atelier.
3. Al autorizar, el navegador debe volver a Atelier con `?code=…`.

## Lado de Atelier (resumen para implementar)

La app cliente necesita cinco cosas; no hace falta ninguna librería.

```ts
// 1. PKCE
const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
const challenge = base64url(new Uint8Array(
  await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
));
sessionStorage.setItem("atelier.pkce", verifier);

// 2. Redirigir a InfiniHon
const params = new URLSearchParams({
  response_type: "code",
  client_id: ATELIER_CLIENT_ID,
  redirect_uri: "https://atelier-graphics.vercel.app/auth/callback",
  scope: "openid email profile",
  state: crypto.randomUUID(),
  code_challenge: challenge,
  code_challenge_method: "S256",
});
sessionStorage.setItem("atelier.state", params.get("state")!);
location.assign(`https://jcizfmpagprxyhvzuymx.supabase.co/auth/v1/oauth/authorize?${params}`);

// 3. En /auth/callback: comprobar `state`, y canjear el código
const res = await fetch("https://jcizfmpagprxyhvzuymx.supabase.co/auth/v1/oauth/token", {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({
    grant_type: "authorization_code",
    code: new URL(location.href).searchParams.get("code")!,
    redirect_uri: "https://atelier-graphics.vercel.app/auth/callback",
    client_id: ATELIER_CLIENT_ID,
    code_verifier: sessionStorage.getItem("atelier.pkce")!,
  }),
});
const { access_token, refresh_token, id_token } = await res.json();

// 4. Conocer a la persona: id_token (validar con JWKS) o UserInfo
const me = await fetch("https://jcizfmpagprxyhvzuymx.supabase.co/auth/v1/oauth/userinfo", {
  headers: { Authorization: `Bearer ${access_token}` },
}).then((r) => r.json()); // { sub, email, email_verified, name?, picture? }

// 5. Cuando caduque (1 h): POST /oauth/token con
//    grant_type=refresh_token, refresh_token, client_id
```

Notas para Atelier:

- `code_verifier` y `state` deben sobrevivir a la ida y vuelta: `sessionStorage`
  está bien en Field (misma pestaña). En Studio (app de escritorio) hay que
  guardarlos en memoria/persistencia propia y abrir el navegador del sistema con
  el flujo de loopback o el deep link registrado.
- Nunca poner `client_secret` en una SPA.
- Si se quiere "recordar la cuenta" más allá de la sesión del navegador, hay que
  guardar el `refresh_token` de forma segura.
- El `sub` del `id_token` es el **UUID de la cuenta de Supabase** (`auth.users.id`),
  el mismo valor de `profiles.id`: sirve como clave estable para relacionar
  datos entre InfiniHon y Atelier.

## Seguridad

- El código de autorización es de un solo uso y caduca; PKCE impide que lo
  intercepte otro cliente.
- La pantalla exige sesión de InfiniHon y, si la cuenta es administradora,
  **no** la manda a `/admin` a mitad del flujo (`destinationAfterLogin`).
- `isSafeRedirect()` valida el destino antes de mandar el navegador allí.
- Revocar el acceso: hoy Supabase no expone una API pública de "mis apps
  autorizadas" en el portal de usuario
  ([discusión](https://github.com/orgs/supabase/discussions/38022)); el
  consentimiento se puede borrar desde el panel (o cuando exista esa API,
  añadir una sección en `/portal-cliente`).
- Si un `refresh_token` se filtra, rotarlo no invalida automáticamente la
  sesión de la app: rotar el `client_secret` (clientes confidenciales) o borrar
  el consentimiento.
