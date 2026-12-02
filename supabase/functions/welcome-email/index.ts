// Edge Function: welcome-email
// Envia un correo de bienvenida profesional de Zuri (la asistente de la
// plataforma InfiniHon) la primera vez que un usuario inicia sesion — por
// correo/contrasena o con Google. /auth la llama justo despues de un login
// exitoso, pasando el access_token de la sesion recien creada.
//
// Idempotencia: public.profiles.welcome_email_sent_at es la bandera. El
// UPDATE de mas abajo solo tiene exito (devuelve una fila) la PRIMERA vez
// que se llama para un usuario — las siguientes veces (cada vez que ese
// mismo usuario vuelve a iniciar sesion) la condicion `is("welcome_email_
// sent_at", null)` ya no se cumple y no se reenvia nada. Es atomico: aunque
// esta funcion se llamara dos veces en paralelo para el mismo usuario
// (pestañas distintas, doble clic), solo una de las dos gana la carrera.
//
// verify_jwt=true: Supabase exige un JWT valido (la sesion recien creada)
// en el header Authorization antes de invocar esta funcion.
//
// Envio de correo: API de Gmail con OAuth2 (cuenta infinihon.hn@gmail.com),
// no Resend — Resend en su plan gratuito solo entrega al dueño de la cuenta
// hasta verificar un dominio propio, asi que nunca llegaba a los usuarios
// reales. La logica de envio esta duplicada en este archivo y en
// contact-form/index.ts porque el despliegue de cada funcion sube un solo
// archivo (no hay módulos compartidos entre funciones en este flujo).
//
// Nota de entregabilidad: asunto y remitente deliberadamente sin emojis ni
// signos de exclamacion para reducir la probabilidad de caer en Spam al
// enviar desde una cuenta de Gmail normal (sin dominio propio verificado).
//
// Este archivo es la copia de referencia versionada en git. El despliegue
// real vive en Supabase (proyecto "Infinihon Vanguard", funcion
// "welcome-email") y se actualiza con la Supabase CLI o el MCP de Supabase,
// no con el build de este repo.
//
// Plantilla editable: el asunto y el cuerpo (parrafos de texto, separados
// por linea en blanco) salen de public.email_templates (id='welcome'),
// editable desde /admin/emails. El resto del diseno (logo, imagen de Zuri,
// boton "Ir a mi cuenta") es fijo. Si la fila no existe, se usa un texto de
// reserva igual al original para que el flujo nunca se rompa.
//
// Secrets requeridos en el proyecto de Supabase:
//   GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN,
//   GMAIL_SENDER_ADDRESS (infinihon.hn@gmail.com)

import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = "https://jcizfmpagprxyhvzuymx.supabase.co";
// Clave "publishable" (anonima): es la misma que ya viaja en el bundle del
// navegador en lib/supabase.ts, no es secreta.
const PUBLISHABLE_KEY = "sb_publishable_f8X-zd5BTDecZwdGSKLZsw_9P6Dm8Uf";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

/* ───────────── Envio de correo via la API de Gmail (OAuth2) ───────────── */

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function getGmailAccessToken(): Promise<string | null> {
  const clientId = Deno.env.get("GMAIL_CLIENT_ID");
  const clientSecret = Deno.env.get("GMAIL_CLIENT_SECRET");
  const refreshToken = Deno.env.get("GMAIL_REFRESH_TOKEN");
  if (!clientId || !clientSecret || !refreshToken) return null;
  try {
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
    });
    if (!res.ok) {
      console.error("welcome-email: gmail token refresh failed", res.status, await res.text().catch(() => ""));
      return null;
    }
    const data = await res.json();
    return data.access_token ?? null;
  } catch (e) {
    console.error("welcome-email: gmail token refresh error", e);
    return null;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function encodeHeaderWord(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return `=?UTF-8?B?${base64UrlEncode(bytes).replace(/-/g, "+").replace(/_/g, "/")}?=`;
}

function renderTemplate(body: string, vars: Record<string, string>): string {
  let out = body;
  for (const [key, value] of Object.entries(vars)) {
    if (!value) {
      // Quita con elegancia ", {{key}}" cuando el valor viene vacío
      // (p.ej. "Hola, {{firstName}}." -> "Hola.") en vez de dejar ", .".
      out = out.replace(new RegExp(`,?\\s*\\{\\{\\s*${key}\\s*\\}\\}`, "g"), "");
    } else {
      out = out.replace(new RegExp(`\\{\\{\\s*${key}\\s*\\}\\}`, "g"), value);
    }
  }
  return out;
}

const DEFAULT_SUBJECT = "Bienvenido a InfiniHon";
const DEFAULT_BODY = [
  "Hola, {{firstName}}.",
  "",
  "Soy Zuri, la asistente virtual de la plataforma InfiniHon. Quería darte una bienvenida personal ahora que ya tienes acceso a tu cuenta.",
  "",
  "Desde tu portal puedes dar seguimiento a tus solicitudes y pedidos, gestionar tus datos y resolver dudas sobre nuestros servicios. Y si en algún momento necesitas ayuda, solo abre el ícono de chat dentro de tu cuenta, con gusto te atiendo ahí mismo.",
  "",
  "Un gusto tenerte con nosotros.",
].join("\n");

async function sendGmail(to: string, subject: string, text: string, fromName?: string, html?: string): Promise<boolean> {
  const accessToken = await getGmailAccessToken();
  if (!accessToken) return false;
  const senderAddress = Deno.env.get("GMAIL_SENDER_ADDRESS") ?? "infinihon.hn@gmail.com";
  const fromHeader = fromName ? `${encodeHeaderWord(fromName)} <${senderAddress}>` : senderAddress;

  let lines: string[];
  if (html) {
    // multipart/alternative: incluye texto plano Y html. Los clientes de
    // correo modernos muestran la parte html (con logo/diseño); el texto
    // plano queda como respaldo para clientes antiguos y, ademas, un
    // correo "multipart" bien formado suele puntuar mejor en los filtros
    // antispam que uno que es solo HTML sin alternativa de texto.
    const boundary = `----=_InfiniHon_${crypto.randomUUID().replace(/-/g, "")}`;
    lines = [
      `From: ${fromHeader}`,
      `To: ${to}`,
      `Subject: ${encodeHeaderWord(subject)}`,
      "MIME-Version: 1.0",
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      text,
      "",
      `--${boundary}`,
      "Content-Type: text/html; charset=UTF-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      html,
      "",
      `--${boundary}--`,
    ];
  } else {
    lines = [
      `From: ${fromHeader}`,
      `To: ${to}`,
      `Subject: ${encodeHeaderWord(subject)}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      text,
    ];
  }
  const raw = base64UrlEncode(new TextEncoder().encode(lines.join("\r\n")));
  try {
    const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ raw }),
    });
    if (!res.ok) {
      console.error("welcome-email: gmail send failed", res.status, await res.text().catch(() => ""));
      return false;
    }
    return true;
  } catch (e) {
    console.error("welcome-email: gmail send error", e);
    return false;
  }
}

/* ───────────────────────────────────────────────────────────────────── */

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return json({ ok: false, error: "method-not-allowed" }, 405);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ ok: false, error: "missing-auth" }, 401);
  const userToken = authHeader.replace(/^Bearer\s+/i, "");

  // Identifica al dueño de la sesion con SU PROPIO token: las RLS de
  // profiles solo dejan ver la fila propia, asi que esta consulta nunca
  // puede devolver (ni confirmar la existencia de) la cuenta de otra persona.
  let userId: string;
  try {
    const whoRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${userToken}` },
    });
    if (!whoRes.ok) return json({ ok: false, error: "invalid-token" }, 401);
    const who = await whoRes.json();
    if (!who?.id) return json({ ok: false, error: "invalid-token" }, 401);
    userId = who.id as string;
  } catch {
    return json({ ok: false, error: "auth-lookup-failed" }, 502);
  }

  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const admin = createClient(SUPABASE_URL, serviceRoleKey);

  // Marca atomica: solo la primera llamada "gana" (actualiza una fila y la
  // devuelve). Si el usuario ya tenia welcome_email_sent_at, el filtro
  // `.is(...)` no encuentra ninguna fila y no se reenvia el correo.
  const { data: claimed, error: claimError } = await admin
    .from("profiles")
    .update({ welcome_email_sent_at: new Date().toISOString() })
    .eq("id", userId)
    .is("welcome_email_sent_at", null)
    .select("email, first_name")
    .maybeSingle();

  if (claimError) {
    console.error("welcome-email: claim failed", claimError);
    return json({ ok: false, error: "db-error" }, 500);
  }
  if (!claimed) return json({ ok: true, sent: false }); // ya se habia enviado antes

  const toEmail = claimed.email as string | null;
  if (!toEmail) return json({ ok: true, sent: false });
  const firstName = (claimed.first_name as string | null)?.trim() || "";

  const { data: template } = await admin.from("email_templates").select("subject, body").eq("id", "welcome").maybeSingle();
  const subject = template?.subject || DEFAULT_SUBJECT;
  const bodyTemplate = template?.body || DEFAULT_BODY;

  const renderedBody = renderTemplate(bodyTemplate, { firstName });
  const paragraphs = renderedBody.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const [greeting, ...restParagraphs] = paragraphs.length ? paragraphs : ["Hola."];

  const textLines = [
    greeting,
    "",
    ...restParagraphs.flatMap((p) => [p, ""]),
    "Zuri",
    "Asistente de la plataforma InfiniHon",
  ];

  // Correo visual: logo + mascota de Zuri alojados en el propio sitio
  // (web/assets, ya publicos en infinihon.vercel.app). No se incrustan
  // como adjuntos: los clientes de correo cargan la imagen por URL.
  //
  // email-header-banner.png es el logo YA aplanado sobre su fondo oscuro
  // en un solo PNG (no texto blanco + background-color por CSS separados).
  // Varios clientes de correo (Gmail app movil en modo oscuro, Outlook,
  // etc.) ignoran o invierten los background-color puestos por CSS pero
  // nunca tocan los pixeles de una imagen — por eso antes el logo blanco
  // "desaparecia" cuando el cuadro de fondo se volvia blanco.
  const SITE_URL = "https://infinihon.vercel.app";
  const BG_URL = `${SITE_URL}/assets/email-bg.jpg`;
  const safeGreeting = escapeHtml(greeting);
  const htmlRestParagraphs = restParagraphs
    .map((p) => `<p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;color:#333C46;">${escapeHtml(p)}</p>`)
    .join("\n                ");
  const html = `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#0B1E3A;">
    <!--[if mso]>
    <v:background xmlns:v="urn:schemas-microsoft-com:vml" fill="t">
      <v:fill type="frame" src="${BG_URL}" color="#0B1E3A" />
    </v:background>
    <![endif]-->
    <!-- El atributo HTML "background" (ademas del background-image por CSS
         de abajo) es la tecnica clasica para maxima compatibilidad movil:
         varias apps de correo en Android/iOS (Samsung Email, cuentas no-
         Google dentro de la app de Gmail, Outlook.com en ciertas versiones)
         ignoran background-image en CSS pero si respetan este atributo
         heredado de HTML. Con los dos puestos, el fondo se ve en mas
         clientes; donde ninguno de los dos funcione, cae en bgcolor. -->
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" background="${BG_URL}" bgcolor="#0B1E3A" style="background-color:#0B1E3A;background-image:url('${BG_URL}');background-repeat:no-repeat;background-position:center top;background-size:cover;padding:40px 16px;">
      <tr>
        <td align="center" background="${BG_URL}" bgcolor="#0B1E3A" style="background-image:url('${BG_URL}');background-repeat:no-repeat;background-position:center top;background-size:cover;">
          <!--[if mso]>
          <table role="presentation" width="560" cellpadding="0" cellspacing="0"><tr><td>
          <![endif]-->
          <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background-color:#FFFFFF;background-color:rgba(255,255,255,0.95);border-radius:16px;overflow:hidden;box-shadow:0 20px 50px rgba(5,7,10,0.35);">
            <tr>
              <td align="center" style="background-color:#05070A;line-height:0;font-size:0;">
                <img src="${SITE_URL}/assets/email-header-banner.png" width="560" alt="InfiniHon" style="display:block;border:0;outline:none;width:100%;max-width:560px;height:auto;color:#ffffff;" />
              </td>
            </tr>
            <tr>
              <td align="center" style="padding:28px 24px 0 24px;">
                <img src="${SITE_URL}/assets/zuri-head.png" width="88" alt="Zuri" style="display:block;border:0;outline:none;width:88px;height:auto;" />
              </td>
            </tr>
            <tr>
              <td style="padding:16px 32px 8px 32px;font-family:Arial,Helvetica,sans-serif;">
                <p style="margin:0 0 16px 0;font-size:18px;font-weight:bold;text-align:center;color:#0A0F14;">${safeGreeting}</p>
                ${htmlRestParagraphs}
              </td>
            </tr>
            <tr>
              <td align="center" style="padding:8px 32px 32px 32px;">
                <a href="${SITE_URL}/portal-cliente" style="display:inline-block;background-color:#0066FF;color:#FFFFFF;text-decoration:none;font-size:15px;font-weight:bold;padding:14px 32px;border-radius:8px;font-family:Arial,Helvetica,sans-serif;">Ir a mi cuenta</a>
              </td>
            </tr>
            <tr>
              <td style="padding:0 32px 32px 32px;font-family:Arial,Helvetica,sans-serif;">
                <p style="margin:16px 0 0 0;font-size:15px;line-height:1.6;color:#0A0F14;font-weight:bold;">Zuri</p>
                <p style="margin:0;font-size:13px;line-height:1.5;color:#8B96A5;">Asistente de la plataforma InfiniHon</p>
              </td>
            </tr>
          </table>
          <!--[if mso]>
          </td></tr></table>
          <![endif]-->
          <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;">
            <tr>
              <td align="center" style="padding:20px 24px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;color:#F5F7FA;">
                InfiniHon Corp. · Tegucigalpa, Honduras<br />
                Recibiste este correo porque creaste una cuenta en infinihon.vercel.app
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const sent = await sendGmail(toEmail, subject, textLines.join("\n"), "InfiniHon", html);
  return json({ ok: true, sent });
});
