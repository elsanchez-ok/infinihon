import { useEffect, useState, type FormEvent } from "react";
import { authService, type AuthFailureReason, type PendingTokens } from "./authService";
import { changeRecoveryPassword, getSafeRedirect, getAccessToken, triggerWelcomeEmail, type ChangePasswordOutcome } from "../lib/supabase";
import { startInfiniHonLogin } from "./infinihon";
import { AuthFeedback, AuthLink, FormField, PasswordField, PasswordStrength, ServiceNotice, SocialAuth, SubmitButton } from "./AuthFields";
import {
  emailError,
  hasErrors,
  validateLogin,
  validateNewPassword,
  validateRegister,
  type FieldErrors,
  type LoginValues,
  type NewPasswordValues,
  type RecoveryValues,
  type RegisterValues,
} from "./validation";

/**
 * Dispara el correo de bienvenida de Zuri tras un login exitoso (correo o
 * Google). No se espera su resultado: no debe retrasar ni poder romper la
 * redirección al portal si la función de servidor tarda o falla.
 */
function fireWelcomeEmail() {
  void getAccessToken().then((token) => { if (token) triggerWelcomeEmail(token); });
}

type Navigate = (to: string) => void;
type SubmitState = "idle" | "loading" | "success" | "error" | "verify" | "verified";

function verifyFailureText(reason: "invalid-code" | "expired" | "too-many-attempts" | "rate-limited" | "network"): string {
  if (reason === "expired") return 'El código venció. Pulsa "Reenviar código" para recibir uno nuevo.';
  if (reason === "too-many-attempts") return 'Demasiados intentos con este código. Pulsa "Reenviar código" para recibir uno nuevo.';
  if (reason === "rate-limited") return "Espera un poco antes de pedir otro código.";
  if (reason === "network") return "No pudimos conectar con el servicio. Comprueba tu conexión e inténtalo de nuevo.";
  return "Código incorrecto. Revísalo e inténtalo de nuevo.";
}

/** Paso intermedio obligatorio tras login/registro por correo y contraseña:
 * confirma el código de 6 dígitos enviado al correo antes de dar acceso. */
function VerifyCodeStep({ email, pendingTokens, remember, onVerified }: {
  email: string;
  pendingTokens: PendingTokens;
  remember: boolean;
  onVerified: (redirect: string) => void;
}) {
  const [code, setCode] = useState("");
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const [message, setMessage] = useState("");
  const [resendState, setResendState] = useState<"idle" | "sending" | "sent">("idle");
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    if (!/^\d{6}$/.test(code)) { setState("error"); setMessage("Ingresa los 6 dígitos del código."); return; }
    setState("loading");
    try {
      const result = await authService.confirmVerification(pendingTokens, code, remember);
      if (result.ok) { onVerified(result.redirect); return; }
      setState("error");
      setMessage(verifyFailureText(result.reason));
    } catch {
      setState("error");
      setMessage(verifyFailureText("network"));
    }
  }

  async function resend() {
    setResendState("sending");
    const ok = await authService.resendVerification(pendingTokens);
    setResendState(ok ? "sent" : "idle");
    setCooldown(30);
    window.setTimeout(() => setResendState("idle"), 4000);
  }

  return (
    <div className="auth-view">
      <FormHeading step="02" title="Verifica tu cuenta." description={`Enviamos un código de 6 dígitos a ${email}. Ingrésalo para activar tu cuenta.`} />
      <form className="auth-form" onSubmit={submit} noValidate>
        <FormField
          id="verify-code" label="Código de verificación" type="text" inputMode="numeric" autoComplete="one-time-code"
          placeholder="123456" maxLength={6} value={code} required disabled={state === "loading"}
          onChange={(event) => { setMessage(""); setCode(event.target.value.replace(/\D/g, "").slice(0, 6)); }}
        />
        {message && <AuthFeedback type="error">{message}</AuthFeedback>}
        <SubmitButton pending={state === "loading"} pendingText="Verificando...">Verificar código</SubmitButton>
      </form>
      <div className="auth-form-switch">
        ¿No te llegó?{" "}
        <button
          type="button"
          className="auth-inline-link"
          disabled={resendState === "sending" || cooldown > 0}
          onClick={resend}
          style={{ background: "none", border: "none", padding: 0, font: "inherit", cursor: cooldown > 0 || resendState === "sending" ? "default" : "pointer" }}
        >
          {resendState === "sending" ? "Enviando..." : resendState === "sent" ? "Código reenviado." : cooldown > 0 ? `Reenviar código (${cooldown}s)` : "Reenviar código"}
        </button>
      </div>
    </div>
  );
}

function useValidatedForm<T extends object>(initial: T, validator: (values: T) => FieldErrors<T>, prefix: string) {
  const [values, setValues] = useState<T>(initial);
  const [errors, setErrors] = useState<FieldErrors<T>>({});
  const [touched, setTouched] = useState<Partial<Record<keyof T, boolean>>>({});

  function change<K extends keyof T>(key: K, value: T[K]) {
    const next = { ...values, [key]: value };
    setValues(next);
    if (touched[key] || errors[key] || (key === "password" && touched["confirmPassword" as keyof T])) {
      const nextErrors = validator(next);
      setErrors((current) => ({
        ...current,
        [key]: nextErrors[key],
        ...(key === "password" && "confirmPassword" in next
          ? { confirmPassword: nextErrors["confirmPassword" as keyof T] }
          : {}),
      }));
    }
  }

  function blur<K extends keyof T>(key: K) {
    setTouched((current) => ({ ...current, [key]: true }));
    setErrors((current) => ({ ...current, [key]: validator(values)[key] }));
  }

  function validateAll() {
    const nextErrors = validator(values);
    setErrors(nextErrors);
    if (hasErrors(nextErrors)) {
      const firstInvalid = Object.keys(nextErrors).find((key) => nextErrors[key as keyof T]);
      if (firstInvalid) requestAnimationFrame(() => document.getElementById(`${prefix}-${firstInvalid}`)?.focus());
      return false;
    }
    return true;
  }

  return { values, errors, change, blur, validateAll };
}

/** Conserva `?redirect=` al cambiar entre login / registro / recuperar acceso. */
function withRedirect(path: string): string {
  const r = getSafeRedirect();
  return r ? `${path}?redirect=${encodeURIComponent(r)}` : path;
}

function failureText(reason: AuthFailureReason, action: "login" | "register" | "reset") {
  if (reason === "unavailable") {
    return "Este método de acceso aún no está disponible. Usa tu correo y contraseña.";
  }
  if (reason === "rate-limited") return "Hay demasiados intentos. Espera unos minutos antes de volver a probar.";
  if (reason === "network") return "No pudimos conectar con el servicio. Comprueba tu conexión e inténtalo de nuevo.";
  if (reason === "email-unconfirmed") return "Tu correo aún no está confirmado. Revisa tu bandeja de entrada (y spam) para activar la cuenta.";
  return action === "login"
    ? "Correo o contraseña incorrectos. Revisa tus datos e inténtalo de nuevo."
    : action === "register"
      ? "No pudimos crear la cuenta. Quizá ese correo ya esté registrado — inicia sesión o prueba otro."
      : "No pudimos completar la solicitud en este momento. Inténtalo más tarde.";
}

function FormHeading({ step, title, description }: { step: string; title: string; description: string }) {
  return (
    <div className="auth-form-heading">
      <div className="auth-form-eyebrow"><span className="auth-form-eyebrow-line" /> {step} <span className="auth-form-eyebrow-separator">/</span> PORTAL DE ACCESO</div>
      <h1 tabIndex={-1}>{title}</h1>
      <p>{description}</p>
    </div>
  );
}

function Completion({ title, description, navigate, destination = "/auth", action = "Volver a iniciar sesión" }: {
  title: string;
  description: string;
  navigate: Navigate;
  destination?: string;
  action?: string;
}) {
  return (
    <div className="auth-completion" role="status">
      <span className="auth-completion-mark" aria-hidden="true">✓</span>
      <h1 tabIndex={-1}>{title}</h1>
      <p>{description}</p>
      {destination === "/" || destination.includes("?")
        ? <a href={destination} className="auth-completion-action">{action} <span aria-hidden="true">↗</span></a>
        : <AuthLink href={destination} navigate={navigate} className="auth-completion-action">{action} <span aria-hidden="true">↗</span></AuthLink>}
    </div>
  );
}

export function LoginForm({ navigate, onSocialAuthError }: { navigate: Navigate; onSocialAuthError: () => void }) {
  const form = useValidatedForm<LoginValues>({ email: "", password: "", remember: false }, validateLogin, "login");
  const [state, setState] = useState<SubmitState>("idle");
  const [message, setMessage] = useState("");
  const [providerLoading, setProviderLoading] = useState<"google" | "infinihon" | null>(null);
  const [verifyInfo, setVerifyInfo] = useState<{ tokens: PendingTokens; remember: boolean; email: string } | null>(null);

  // Los fallos de login social se avisan con el aviso flotante fuera de la
  // tarjeta (ver AuthApp), no con el mensaje inline del formulario.
  /**
   * Acceso con la cuenta de InfiniHon (OAuth 2.1 + PKCE, ver auth/infinihon.ts).
   * El navegador sale hacia la pantalla de consentimiento; al volver,
   * /oauth/callback canjea el código y guarda la sesión. No pasa por
   * authService porque no es un proveedor de Supabase Auth, sino InfiniHon
   * actuando como proveedor de identidad de sí mismo.
   */
  async function signInWithInfiniHon() {
    setProviderLoading("infinihon");
    const result = await startInfiniHonLogin({ returnTo: getSafeRedirect() ?? "/portal-cliente" });
    if (!result.ok) {
      setProviderLoading(null);
      onSocialAuthError();
    }
    // Si salió bien, el navegador ya está saliendo hacia InfiniHon.
  }

  async function signInWithGoogleCredential(idToken: string, nonce: string) {
    setProviderLoading("google");
    try {
      const result = await authService.oauthIdToken("google", idToken, nonce);
      if (result.ok && !("needsVerification" in result)) {
        setState("success");
        if (result.redirect) { fireWelcomeEmail(); window.setTimeout(() => window.location.assign(result.redirect!), 500); }
      } else { onSocialAuthError(); }
    } catch {
      onSocialAuthError();
    } finally {
      setProviderLoading(null);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    if (!form.validateAll()) return;
    setState("loading");
    try {
      const result = await authService.login({
        email: form.values.email.trim(),
        password: form.values.password,
        remember: form.values.remember,
      });
      if (result.ok && "needsVerification" in result) {
        setVerifyInfo({ tokens: result.pendingTokens, remember: result.remember, email: form.values.email.trim() });
        setState("verify");
        return;
      }
      if (result.ok) {
        setState("success");
        // sesión real: ve al portal correspondiente (cuenta o admin)
        if (result.redirect) { fireWelcomeEmail(); window.setTimeout(() => window.location.assign(result.redirect!), 500); }
      }
      else { setState("error"); setMessage(failureText(result.reason, "login")); }
    } catch {
      setState("error");
      setMessage(failureText("network", "login"));
    }
  }

  if (state === "verify" && verifyInfo) {
    return (
      <VerifyCodeStep
        email={verifyInfo.email} pendingTokens={verifyInfo.tokens} remember={verifyInfo.remember}
        onVerified={(redirect) => { setState("success"); fireWelcomeEmail(); window.setTimeout(() => window.location.assign(redirect), 500); }}
      />
    );
  }

  if (state === "success") return <Completion title="Sesión iniciada." description="Tu acceso se verificó correctamente." navigate={navigate} destination="/" action="Continuar al sitio" />;

  return (
    <div className="auth-view">
      <FormHeading step="01" title="Bienvenido de nuevo." description="Accede a tu cuenta de InfiniHon Corp." />
      <SocialAuth onInfiniHon={signInWithInfiniHon} onGoogleCredential={signInWithGoogleCredential} pendingProvider={providerLoading} />
      <ServiceNotice />
      <form className="auth-form" onSubmit={submit} noValidate>
        <FormField
          id="login-email" label="Correo electrónico" type="email" inputMode="email" autoComplete="username"
          placeholder="tu@empresa.com" value={form.values.email} required disabled={state === "loading"}
          onChange={(event) => form.change("email", event.target.value)} onBlur={() => form.blur("email")}
          error={form.errors.email}
        />
        <PasswordField
          id="login-password" label="Contraseña" autoComplete="current-password"
          placeholder="Introduce tu contraseña" value={form.values.password} required disabled={state === "loading"}
          onChange={(event) => form.change("password", event.target.value)} onBlur={() => form.blur("password")}
          error={form.errors.password}
        />
        <div className="auth-form-options">
          <label className="auth-checkbox-label" htmlFor="login-remember">
            <input id="login-remember" type="checkbox" checked={form.values.remember} disabled={state === "loading"} onChange={(event) => form.change("remember", event.target.checked)} />
            <span>Recordarme</span>
          </label>
          <AuthLink href={withRedirect("/auth/forgot-password")} navigate={navigate} className="auth-inline-link">¿Olvidaste tu contraseña?</AuthLink>
        </div>
        {message && <AuthFeedback type="error">{message}</AuthFeedback>}
        <SubmitButton pending={state === "loading"} pendingText="Iniciando sesión...">Iniciar sesión</SubmitButton>
      </form>
      <div className="auth-form-switch">¿No tienes una cuenta? <AuthLink href={withRedirect("/auth/register")} navigate={navigate}>Crear cuenta <span aria-hidden="true">↗</span></AuthLink></div>
    </div>
  );
}

export function RegisterForm({ navigate }: { navigate: Navigate }) {
  const form = useValidatedForm<RegisterValues>({
    firstName: "", lastName: "", email: "", password: "", confirmPassword: "", termsAccepted: false,
  }, validateRegister, "register");
  const [state, setState] = useState<SubmitState>("idle");
  const [message, setMessage] = useState("");
  const [passwordFocused, setPasswordFocused] = useState(false);
  const [showTermsInfo, setShowTermsInfo] = useState(false);
  const [verifyInfo, setVerifyInfo] = useState<{ tokens: PendingTokens; remember: boolean; email: string } | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    if (!form.validateAll()) return;
    setState("loading");
    try {
      const result = await authService.register({
        firstName: form.values.firstName.trim(),
        lastName: form.values.lastName.trim(),
        email: form.values.email.trim(),
        password: form.values.password,
      });
      if (result.ok && "needsVerification" in result) {
        setVerifyInfo({ tokens: result.pendingTokens, remember: result.remember, email: form.values.email.trim() });
        setState("verify");
        return;
      }
      if (result.ok && "session" in result && result.session) {
        setState("success");
        fireWelcomeEmail();
        window.setTimeout(() => window.location.assign(getSafeRedirect() ?? "/portal-cliente"), 500);
      }
      else if (result.ok) setState("success");
      else { setState("error"); setMessage(failureText(result.reason, "register")); }
    } catch {
      setState("error");
      setMessage(failureText("network", "register"));
    }
  }

  if (state === "verify" && verifyInfo) {
    return (
      <VerifyCodeStep
        email={verifyInfo.email} pendingTokens={verifyInfo.tokens} remember={verifyInfo.remember}
        onVerified={(redirect) => { fireWelcomeEmail(); window.setTimeout(() => window.location.assign(redirect), 500); setState("verified"); }}
      />
    );
  }

  if (state === "verified") {
    // destination="/" fuerza un <a href> normal (en vez de la navegación
    // interna del SPA vía `navigate`): el redirect real ya está en curso con
    // window.location.assign de arriba, y puede cruzar a otra app (account,
    // admin), no solo a rutas dentro de /auth.
    return (
      <Completion
        title="Cuenta verificada." description="Tu cuenta quedó activa. Te llevamos a tu portal."
        navigate={navigate} destination="/" action="Continuar"
      />
    );
  }

  if (state === "success") {
    const redirect = getSafeRedirect();
    return (
      <Completion
        title="Cuenta creada correctamente."
        description="Tu cuenta ya está lista. Puedes iniciar sesión para continuar."
        navigate={navigate}
        destination={redirect ? `/auth?redirect=${encodeURIComponent(redirect)}` : "/auth"}
      />
    );
  }

  return (
    <div className="auth-view">
      <FormHeading step="02" title="Crea tu cuenta." description="Empieza a formar parte del ecosistema InfiniHon Corp." />
      <ServiceNotice />
      <form className="auth-form auth-form-register" onSubmit={submit} noValidate>
        <div className="auth-name-row">
          <FormField
            id="register-firstName" label="Nombre" type="text" autoComplete="given-name" placeholder="Tu nombre"
            value={form.values.firstName} required disabled={state === "loading"}
            onChange={(event) => form.change("firstName", event.target.value)} onBlur={() => form.blur("firstName")}
            error={form.errors.firstName}
          />
          <FormField
            id="register-lastName" label="Apellido" type="text" autoComplete="family-name" placeholder="Tu apellido"
            value={form.values.lastName} required disabled={state === "loading"}
            onChange={(event) => form.change("lastName", event.target.value)} onBlur={() => form.blur("lastName")}
            error={form.errors.lastName}
          />
        </div>
        <FormField
          id="register-email" label="Correo electrónico" type="email" inputMode="email" autoComplete="username" placeholder="tu@empresa.com"
          value={form.values.email} required disabled={state === "loading"}
          onChange={(event) => form.change("email", event.target.value)} onBlur={() => form.blur("email")}
          error={form.errors.email}
        />
        <div>
          <PasswordField
            id="register-password" label="Contraseña" autoComplete="new-password" placeholder="Crea una contraseña segura"
            value={form.values.password} required disabled={state === "loading"} describedBy="register-password-strength"
            onChange={(event) => form.change("password", event.target.value)}
            onFocus={() => setPasswordFocused(true)} onBlur={() => { form.blur("password"); setPasswordFocused(false); }}
            error={form.errors.password}
          />
          <PasswordStrength value={form.values.password} expanded={passwordFocused || Boolean(form.values.password)} />
        </div>
        <PasswordField
          id="register-confirmPassword" label="Confirmar contraseña" autoComplete="new-password" placeholder="Repite tu contraseña"
          value={form.values.confirmPassword} required disabled={state === "loading"}
          onChange={(event) => form.change("confirmPassword", event.target.value)} onBlur={() => form.blur("confirmPassword")}
          error={form.errors.confirmPassword}
        />
        <div className="auth-terms-block">
          <div className="auth-checkbox-row">
            <input
              id="register-termsAccepted" type="checkbox" checked={form.values.termsAccepted} disabled={state === "loading"}
              aria-invalid={Boolean(form.errors.termsAccepted)} aria-describedby={form.errors.termsAccepted ? "register-termsAccepted-error" : undefined}
              onChange={(event) => form.change("termsAccepted", event.target.checked)}
            />
            <label htmlFor="register-termsAccepted">Acepto los términos y condiciones.</label>
          </div>
          <p className="auth-terms-hint">Los términos se publicarán antes de activar el registro.</p>
          <button type="button" className="auth-terms-link" onClick={() => setShowTermsInfo((current) => !current)} aria-expanded={showTermsInfo}>Consultar estado de los términos ↗</button>
          {showTermsInfo && <p className="auth-terms-info" role="status">Al crear tu cuenta aceptas los términos publicados en infinihon.vercel.app/tienda/terminos y la política de privacidad.</p>}
          {form.errors.termsAccepted && <p className="auth-field-error" id="register-termsAccepted-error" role="alert"><span aria-hidden="true">!</span>{form.errors.termsAccepted}</p>}
        </div>
        {message && <AuthFeedback type="error">{message}</AuthFeedback>}
        <SubmitButton pending={state === "loading"} pendingText="Creando cuenta...">Crear cuenta</SubmitButton>
      </form>
      <div className="auth-form-switch">¿Ya tienes una cuenta? <AuthLink href={withRedirect("/auth")} navigate={navigate}>Iniciar sesión <span aria-hidden="true">↗</span></AuthLink></div>
    </div>
  );
}

export function ForgotPasswordForm({ navigate }: { navigate: Navigate }) {
  const form = useValidatedForm<RecoveryValues>({ email: "" }, (values) => ({ email: emailError(values.email) }), "recovery");
  const [state, setState] = useState<SubmitState>("idle");
  const [message, setMessage] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    if (!form.validateAll()) return;
    setState("loading");
    try {
      const result = await authService.resetPassword({ email: form.values.email.trim() });
      // A configured provider must never disclose account existence on this screen.
      if (result.ok || result.reason === "invalid-credentials") setState("success");
      else { setState("error"); setMessage(failureText(result.reason, "reset")); }
    } catch {
      setState("error");
      setMessage(failureText("network", "reset"));
    }
  }

  if (state === "success") {
    // El texto cubre a propósito los tres casos sin revelar cuál aplica (no se
    // debe filtrar si un correo existe): cuenta con contraseña (llega el
    // enlace), cuenta creada con Google (no hay contraseña que recuperar) y
    // correo sin cuenta. Para las cuentas de Google se ofrece la salida real.
    return (
      <div className="auth-view auth-view-recovery">
        <Completion
          title="Revisa tu correo."
          description="Si hay una cuenta asociada a ese correo, recibirás instrucciones para restablecer el acceso en unos minutos."
          navigate={navigate}
        />
        <div className="auth-service-notice" style={{ marginTop: 24 }}>
          <span className="auth-service-notice-icon" aria-hidden="true">i</span>
          <p>
            <strong>¿Entras con Google?</strong> Las cuentas creadas con Google no tienen
            contraseña que restablecer: usa el botón <strong>«Continuar con Google»</strong> en el
            acceso. Revisa también la carpeta de spam.
          </p>
        </div>
        <div className="auth-form-switch auth-form-switch-recovery">
          <AuthLink href={withRedirect("/auth")} navigate={navigate}>← Volver a iniciar sesión</AuthLink>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-view auth-view-recovery">
      <FormHeading step="03" title="Recupera tu acceso." description="Introduce el correo asociado a tu cuenta y te enviaremos instrucciones para restablecer tu contraseña." />
      <ServiceNotice />
      <form className="auth-form" onSubmit={submit} noValidate>
        <FormField
          id="recovery-email" label="Correo electrónico" type="email" inputMode="email" autoComplete="username" placeholder="tu@empresa.com"
          value={form.values.email} required disabled={state === "loading"}
          onChange={(event) => form.change("email", event.target.value)} onBlur={() => form.blur("email")}
          error={form.errors.email}
        />
        {message && <AuthFeedback type="error">{message}</AuthFeedback>}
        <SubmitButton pending={state === "loading"} pendingText="Enviando instrucciones...">Enviar instrucciones</SubmitButton>
      </form>
      <div className="auth-form-switch auth-form-switch-recovery">
        <AuthLink href={withRedirect("/auth")} navigate={navigate}>← Volver a iniciar sesión</AuthLink>
      </div>
    </div>
  );
}
/**
 * Pantalla final de la recuperación: llegó desde el enlace del correo, ya hay
 * una sesión de recuperación guardada y aquí se escribe la contraseña nueva.
 *
 * Sin esta pantalla el flujo quedaba a medias: el correo llegaba, pero no
 * había dónde escribir la contraseña, así que la cuenta nunca se recuperaba.
 */
export function ResetPasswordForm({ navigate }: { navigate: Navigate }) {
  const form = useValidatedForm<NewPasswordValues>({ password: "", confirmPassword: "" }, validateNewPassword, "reset");
  const [state, setState] = useState<SubmitState>("idle");
  const [message, setMessage] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    if (!form.validateAll()) return;
    setState("loading");
    try {
      const result = await changeRecoveryPassword(form.values.password);
      if (result.ok) {
        setState("success");
        window.setTimeout(() => window.location.assign(result.redirect), 900);
        return;
      }
      setState("error");
      setMessage(resetFailureText(result.reason));
    } catch {
      setState("error");
      setMessage(resetFailureText("network"));
    }
  }

  if (state === "success") {
    return <Completion title="Contraseña actualizada." description="Ya puedes entrar con tu contraseña nueva. Te llevamos a tu cuenta." navigate={navigate} destination="/portal-cliente" action="Ir a mi cuenta" />;
  }

  return (
    <div className="auth-view auth-view-reset">
      <FormHeading
        step="04"
        title="Nueva contraseña."
        description="Elige una contraseña que no uses en otro sitio. Al guardarla, tu sesión quedará iniciada."
      />
      <form className="auth-form" onSubmit={submit} noValidate>
        <PasswordField
          id="reset-password" label="Contraseña nueva" autoComplete="new-password" placeholder="Crea una contraseña segura"
          value={form.values.password} required maxLength={72} disabled={state === "loading"}
          onChange={(event) => form.change("password", event.target.value)} onBlur={() => form.blur("password")}
          error={form.errors.password} describedBy="reset-password-strength"
        />
        <PasswordStrength value={form.values.password} expanded />
        <PasswordField
          id="reset-confirmPassword" label="Confirmar contraseña nueva" autoComplete="new-password" placeholder="Repite tu contraseña"
          value={form.values.confirmPassword} required maxLength={72} disabled={state === "loading"}
          onChange={(event) => form.change("confirmPassword", event.target.value)} onBlur={() => form.blur("confirmPassword")}
          error={form.errors.confirmPassword}
        />
        {message && <AuthFeedback type="error">{message}</AuthFeedback>}
        <SubmitButton pending={state === "loading"} pendingText="Guardando contraseña...">Guardar contraseña</SubmitButton>
      </form>
      <div className="auth-form-switch">
        <AuthLink href="/auth" navigate={navigate}>← Volver a iniciar sesión</AuthLink>
      </div>
    </div>
  );
}

type ChangePasswordFailure = Extract<ChangePasswordOutcome, { ok: false }>["reason"];

/** Texto de error de la pantalla de nueva contraseña. */
function resetFailureText(reason: ChangePasswordFailure): string {
  switch (reason) {
    case "expired":
      return "El enlace de recuperación venció o ya se usó. Pide uno nuevo desde «¿Olvidaste tu contraseña?».";
    case "missing-session":
      return "No encontramos una recuperación activa. Abre el enlace del correo otra vez o pide uno nuevo.";
    case "same-password":
      return "Esa es tu contraseña actual. Elige una distinta.";
    case "weak":
      return "La contraseña no cumple los requisitos de seguridad del servicio.";
    case "rate-limited":
      return "Demasiados intentos seguidos. Espera unos minutos e inténtalo de nuevo.";
    default:
      return "No pudimos guardar la contraseña. Comprueba tu conexión e inténtalo de nuevo.";
  }
}
