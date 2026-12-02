# Supabase (proyecto "Infinihon Vanguard")

Esta carpeta es documentación/versionado de lo que vive en Supabase; no se
construye ni se despliega con el build de `web/`. Los cambios reales se
aplican con la Supabase CLI o el MCP de Supabase, no copiando estos archivos.

- `migrations/` — espejo de las migraciones SQL aplicadas al proyecto.
- `functions/contact-form/` — copia de referencia de la Edge Function que
  recibe los envíos de `/contacto` (ver comentarios en el propio archivo).
- `functions/ai-chat/` — copia de referencia de la Edge Function que atiende
  el asistente "Zuri IA" del portal de usuario (`/portal-cliente`): recibe el
  historial de chat de un usuario autenticado, arma un contexto con SUS
  propios datos (perfil, pedidos, solicitudes, tickets — vía su propio JWT,
  filtrado por las políticas RLS de cada tabla) y llama a la API de NVIDIA
  NIM del lado del servidor. La clave de NVIDIA nunca llega al navegador.

## Secrets del proyecto

| Secret             | Uso                                                        |
| ------------------ | ----------------------------------------------------------- |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `GMAIL_SENDER_ADDRESS` | Credenciales OAuth2 de `infinihon.hn@gmail.com` para el correo de notificación de `/contacto` y el de bienvenida. |
| `CONTACT_TO_EMAIL` | Buzón de destino de esas notificaciones (`infinihon.hn@gmail.com`). |
| `NVIDIA_API_KEY`   | API key de [build.nvidia.com](https://build.nvidia.com) (`nvapi-...`) para el asistente "Zuri IA" de `/account` (función `ai-chat`). |

## Auth

- `mailer_autoconfirm = true` — el registro en `/auth` deja sesión iniciada de
  inmediato, sin depender del mailer de confirmación de Supabase (muy limitado
  en el plan gratuito). Si se vuelve a desactivar, revisar que los correos de
  confirmación realmente lleguen antes de hacerlo.
- Los correos de "recuperar contraseña" siguen usando el mailer por defecto de
  Supabase (no hay SMTP propio configurado). Para mejorarlo: Project Settings →
  Auth → Emails → SMTP Settings en el dashboard de Supabase.

### Proveedor de identidad OAuth 2.1 ("Continuar con InfiniHon")

Supabase Auth puede actuar como servidor OAuth 2.1/OIDC para que otras apps del
corporativo (Atelier Graphics) usen la misma cuenta de InfiniHon. Hoy el panel
del proyecto lo tiene **desactivado**:

```
oauth_server_enabled = false
oauth_server_authorization_path = null
```

Para activarlo: Authentication → OAuth Server (activar + path
`/oauth-consent`) y registrar el cliente en Authentication → OAuth Apps. La
pantalla de consentimiento ya existe en el sitio (`/oauth-consent`, ver
`web/app/auth/src/oauth/`). Requiere además claves de firma asimétricas para
poder emitir `id_token`. Guía completa, flujo y ejemplos para la app cliente:
[`docs/oauth-infinihon.md`](../docs/oauth-infinihon.md).

### Recuperación de contraseña

El flujo completo ya existe en el sitio: `/auth/forgot-password` (pide el
correo) → correo de Supabase → `/auth/reset-password` (escribe la contraseña
nueva, guarda con `PUT /auth/v1/user` y deja la sesión iniciada).

Para que funcione de punta a punta hacen falta dos ajustes en el panel:

1. **Redirect URLs** (Authentication → URL Configuration): que
   `https://infinihon.vercel.app/**` esté permitido —ya lo está— y que el
   `redirect_to` del correo apunte a `/auth`. Con esa lista, el enlace del
   correo vuelve a `/auth#access_token=…&type=recovery` y el sitio detecta el
   tipo `recovery`, guarda los tokens en `sessionStorage` y manda a
   `/auth/reset-password`.
2. **Correo de recuperación**. Hoy los correos de Auth salen por el mailer
   compartido de Supabase: límite de unos pocos por hora y alta probabilidad de
   caer en spam. **No se usa Resend** (su plan gratis solo entrega al dueño de
   la cuenta hasta verificar un dominio propio; por eso `/contacto` y el correo
   de bienvenida usan Gmail OAuth2, ver `functions/contact-form/index.ts`).

   El plan gratuito de Supabase **no permite SMTP propio**, así que por ahora
   se deja el mailer compartido y se avisa en la pantalla de revisar spam. Si
   más adelante hace falta entregabilidad real, las dos salidas son el plan
   Pro (SMTP propio) o una Edge Function con Gmail OAuth2 para el enlace de
   recuperación, igual que ya se hace con `/contacto`.

Nota de producto: las cuentas creadas con Google **no tienen contraseña**, así
que no pueden usar la recuperación. La pantalla lo dice explícitamente
(ofreciendo «Continuar con Google») sin revelar si un correo existe o no.

## Entregabilidad del correo de `/contacto`

Mientras el remitente sea el dominio compartido `onboarding@resend.dev`,
Gmail puede clasificar el correo como Spam (ya probado: llega, pero a veces
cae ahí). Para que siempre llegue a la bandeja principal:

1. Verificar un dominio propio en <https://resend.com/domains> (agregar los
   registros DNS que indique Resend: SPF, DKIM, idealmente DMARC).
2. Cambiar el `from` en `functions/contact-form/index.ts` (y en el despliegue
   real vía MCP/CLI) de `onboarding@resend.dev` a una dirección de ese
   dominio verificado, p. ej. `contacto@infinihon.com`.

## Auditoría de seguridad (nov-2026)

Ver `migrations/20261117100000_security_hardening_profiles_storage_contact.sql`.
Hallazgos corregidos:

- **Crítico — auto-escalación a administrador.** Cualquier usuario autenticado
  podía hacer `PATCH /rest/v1/profiles?id=eq.<su-id>` con `{"is_admin": true}`
  y volverse administrador: la política RLS `profiles update own` solo exigía
  ser dueño de la fila, sin restringir columnas, y Postgres tenía `GRANT
  UPDATE` sobre `is_admin` para `authenticated`/`anon`. Se agregó el trigger
  `protect_profile_privileged_fields_trigger`, que revierte cambios a
  `is_admin`, `role_id`, `role_label` y `platform_status` salvo que quien edita
  ya sea admin o sea `service_role`. Verificado en vivo: el intento de
  auto-escalación ya no tiene efecto.
- **Alto — bucket `app-updates` (APKs) editable por cualquier autenticado.**
  Las políticas de `storage.objects` para ese bucket exigían solo
  `auth.role() = 'authenticated'`; ahora exigen además `is_admin()`, igual que
  `product-images`.
- **Medio — sin rate limiting en `contact-form`.** La Edge Function pública
  ahora rechaza (`429`) más de 3 envíos en 10 minutos desde la misma IP o más
  de 5 por hora desde el mismo email, usando la nueva columna
  `contact_submissions.client_ip`.

Pendiente de criterio del dueño del proyecto (no bloqueante, requiere decisión
de producto): activar CAPTCHA en Auth (`security_captcha_enabled` está en
`false`), revisar por qué el servicio `realtime` aparece `UNHEALTHY` en
`get_project_health`, y considerar subir `db_max_pool_size` (hoy 10) si el
tráfico concurrente crece.
