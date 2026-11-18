// Login con RUT + Clave Tributaria por HTTP directo (sin navegador).
// Contrato observado por albertomarturelo/sii (ADR-027, re-confirmado 2026-10-17): GET de la
// página de login (cookies del WAF), luego POST de 6 campos a CAutInicio.cgi. El SII responde 200
// en zeusr tanto si acepta como si rechaza: se decide por el cuerpo (código de error) y luego se
// confirma entrando a Mi SII.
import { HOSTS, LOGIN_HOST, LOGIN_POST_URL, LOGOUT_URL, QUEUE_IT_HOST, loginUrl } from '../config.js';
import { LoginBloqueado, LoginRechazado, SalaDeEspera, SesionExpirada, SinSesion } from '../errors.js';
import { CookieJar } from '../http/cookie-jar.js';
import { SiiSession } from '../http/session.js';
import { Rut } from '../rut.js';
import {
  anotarBloqueo,
  bloqueoDe,
  borrarSesion,
  guardarSesion,
  leerSesion,
  type SesionGuardada,
} from './store.js';

/** Código del SII para "Clave Tributaria incorrecta" (observado 2026-06-28). */
const CODIGO_CLAVE_INCORRECTA = '01.01.203.500.720.20';

export interface ResultadoLogin {
  rut: string;
  razonSocial: string | null;
}

/** Hace login UNA vez (nunca reintenta) y guarda solo las cookies. */
export async function iniciarSesion(rutEntrada: string, clave: string): Promise<ResultadoLogin> {
  const rut = Rut.parse(rutEntrada);
  const bloqueo = await bloqueoDe(rut.canonico);
  if (bloqueo) {
    throw new LoginBloqueado(
      `El login de ${rut.formateado} está bloqueado localmente desde ${bloqueo.en} porque el SII ` +
        `rechazó la clave ("${bloqueo.mensaje}"). Verifica la clave y libera el bloqueo con ` +
        '`node dist/cli.js desbloquear <rut>` antes de reintentar.',
    );
  }

  const s = new SiiSession(new CookieJar());
  const destino = HOSTS.miSii;
  await s.request(loginUrl(destino)); // calentamiento: cookies TS* del WAF

  const form = new URLSearchParams({
    rut: String(rut.cuerpo),
    dv: rut.dv,
    referencia: destino,
    '411': '',
    rutcntr: rut.formateado,
    clave,
  });
  const r = await s.request(LOGIN_POST_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: `https://${LOGIN_HOST}`,
      referer: loginUrl(destino),
    },
    body: form.toString(),
  });

  if (new URL(r.urlFinal).hostname === QUEUE_IT_HOST) throw new SalaDeEspera();

  const error = parsearErrorLogin(htmlATexto(r.texto()));
  if (error) {
    // Solo se anota el bloqueo cuando el SII efectivamente juzgó la clave (trae código).
    if (error.codigo) {
      await anotarBloqueo({
        rut: rut.canonico,
        en: new Date().toISOString(),
        codigoSii: error.codigo,
        mensaje: error.mensaje,
      });
    }
    const pista =
      error.codigo === CODIGO_CLAVE_INCORRECTA
        ? ' Clave incorrecta: NO reintentes a ciegas, varios intentos bloquean la cuenta.'
        : '';
    throw new LoginRechazado(`${error.mensaje}${pista}`, error.codigo);
  }

  // Confirmación: Mi SII con las cookies nuevas. Si rebota al login, no hubo sesión.
  const mi = await s.request(HOSTS.miSii);
  if (new URL(mi.urlFinal).hostname === LOGIN_HOST) {
    throw new LoginRechazado(
      'El SII no abrió sesión (Mi SII volvió al login) y no informó un motivo. No se reintenta.',
      null,
    );
  }
  const datos = parsearDatosContribuyente(mi.texto());

  const sesion: SesionGuardada = {
    rut: rut.canonico,
    razonSocial: datos?.razonSocial ?? null,
    cookies: s.jar.toStorageState(),
    guardadaEn: new Date().toISOString(),
  };
  await guardarSesion(sesion);
  return { rut: sesion.rut, razonSocial: sesion.razonSocial };
}

/** Cierra la sesión en el SII (mejor esfuerzo) y borra las cookies locales. */
export async function cerrarSesion(): Promise<boolean> {
  const guardada = await leerSesion();
  if (!guardada) return false;
  try {
    const s = new SiiSession(CookieJar.fromStorageState(guardada.cookies));
    await s.request(LOGOUT_URL);
  } catch {
    /* mejor esfuerzo: igual se borran las cookies locales */
  }
  await borrarSesion();
  return true;
}

/** Sesión lista para consultar. No hace login: si no hay cookies, pide correr `npm run login`. */
export async function abrirSesion(): Promise<{ sesion: SiiSession; rut: Rut; razonSocial: string | null }> {
  const guardada = await leerSesion();
  if (!guardada) throw new SinSesion();
  return {
    sesion: new SiiSession(CookieJar.fromStorageState(guardada.cookies)),
    rut: Rut.parse(guardada.rut),
    razonSocial: guardada.razonSocial,
  };
}

/** Verifica si las cookies guardadas siguen vivas (una visita a Mi SII). */
export async function verificarSesion(): Promise<{
  viva: boolean;
  rut: string | null;
  razonSocial: string | null;
  guardadaEn: string | null;
}> {
  const guardada = await leerSesion();
  if (!guardada) return { viva: false, rut: null, razonSocial: null, guardadaEn: null };
  const s = new SiiSession(CookieJar.fromStorageState(guardada.cookies));
  let viva = false;
  try {
    const r = await s.request(HOSTS.miSii);
    viva = new URL(r.urlFinal).hostname !== LOGIN_HOST;
  } catch (e) {
    if (!(e instanceof SesionExpirada)) throw e;
  }
  return { viva, rut: guardada.rut, razonSocial: guardada.razonSocial, guardadaEn: guardada.guardadaEn };
}

// --- Parsers puros -------------------------------------------------------------------------

function htmlATexto(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d|td)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ');
}

/** La página de error del SII muestra la causa y luego "El código de este mensaje es <código>". */
export function parsearErrorLogin(texto: string): { mensaje: string; codigo: string | null } | null {
  const lineas = texto
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const i = lineas.findIndex((l) => /El c[oó]digo de este mensaje/i.test(l));
  if (i <= 0) return null;
  const lineaCodigo = lineas[i] ?? '';
  const codigo = /El c[oó]digo de este mensaje es\s+([0-9][0-9.]*)/i.exec(lineaCodigo)?.[1] ?? null;
  return { mensaje: `${lineas[i - 1]} (${lineaCodigo})`, codigo };
}

/** Lee `DatosCntrNow` (objeto JS inline de Mi SII) para obtener la razón social. */
export function parsearDatosContribuyente(html: string): { razonSocial: string | null } | null {
  const ini = html.indexOf('DatosCntrNow');
  if (ini < 0) return null;
  const abre = html.indexOf('{', html.indexOf('=', ini));
  if (abre < 0) return null;
  let prof = 0;
  let enString = false;
  for (let i = abre; i < html.length; i++) {
    const c = html[i];
    if (enString) {
      if (c === '\\') i++;
      else if (c === '"') enString = false;
      continue;
    }
    if (c === '"') enString = true;
    else if (c === '{') prof++;
    else if (c === '}' && --prof === 0) {
      try {
        const obj = JSON.parse(html.slice(abre, i + 1)) as {
          contribuyente?: { razonSocial?: string | null; nombres?: string | null };
        };
        const c2 = obj.contribuyente;
        return { razonSocial: c2?.razonSocial?.trim() || c2?.nombres?.trim() || null };
      } catch {
        return null;
      }
    }
  }
  return null;
}
