// Sesión de la plataforma www2 del SII (www2.sii.cl/app/*), donde vive el F24.
//
// Por qué existe aparte: las apps de www2 NO aceptan las cookies del login clásico. Exigen su
// propia sesión, creada por un login OAuth (`/bifurcacion` → `/oauthsii-v1/` → `/app/session/create`)
// que pide reCAPTCHA Enterprise. Eso no se puede (ni se debe) automatizar: una persona escribe la
// clave en la página real del SII. Contrato observado por albertomarturelo/sii (ADR-026,
// 2026-09-11/12): la sesión queda en cookies httpOnly `X-SII-STATE-*` de `.sii.cl` (~100 min) y
// `GET /app/session/status` devuelve `{userId, userAuthType, ...}`.
//
// Este archivo SOLO abre la ventana para el login. Todas las consultas del F24 son HTTP puro
// (src/modulos/f24.ts) con las cookies que se guardan acá.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DIRECTORIO_ESTADO } from '../config.js';
import { SinSesion } from '../errors.js';
import { CookieJar, type SerializedCookie } from '../http/cookie-jar.js';
import { SiiSession } from '../http/session.js';

export const WWW2 = 'https://www2.sii.cl';
export const URL_STATUS = `${WWW2}/app/session/status`;
export const APP_F24 = `${WWW2}/formulario-24/declaraciones`;
const ARCHIVO = 'sesion-www2.json';
const ESPERA_MAX_MS = 5 * 60_000;
const SONDEO_MS = 2_000;

export interface SesionWww2 {
  /** RUT de la sesión tal como lo entrega el SII (`<cuerpo>-<dv>`); es la clave de las rutas /app. */
  userId: string;
  cookies: { cookies: SerializedCookie[] };
  guardadaEn: string;
  /** Vencimiento de las cookies X-SII-STATE-* (ISO) o null si no traen. */
  expira: string | null;
}

export async function leerSesionWww2(): Promise<SesionWww2 | null> {
  try {
    return JSON.parse(await readFile(join(DIRECTORIO_ESTADO, ARCHIVO), 'utf8')) as SesionWww2;
  } catch {
    return null;
  }
}

async function guardarSesionWww2(s: SesionWww2): Promise<void> {
  await mkdir(DIRECTORIO_ESTADO, { recursive: true, mode: 0o700 });
  await writeFile(join(DIRECTORIO_ESTADO, ARCHIVO), JSON.stringify(s, null, 2), { encoding: 'utf8', mode: 0o600 });
}

export async function borrarSesionWww2(): Promise<void> {
  await rm(join(DIRECTORIO_ESTADO, ARCHIVO), { force: true });
}

/** Sesión www2 lista para consultar, o error accionable. */
export async function abrirSesionWww2(): Promise<{ sesion: SiiSession; userId: string }> {
  const g = await leerSesionWww2();
  if (!g) {
    throw new SinSesion(
      'No hay sesión de www2 (necesaria para el F24). Corre `npm run login:www2` en una terminal: se abre una ventana del SII donde escribes la clave.',
    );
  }
  return { sesion: new SiiSession(CookieJar.fromStorageState(g.cookies)), userId: g.userId };
}

/** Lee /app/session/status con las cookies dadas. Devuelve userId o null si no hay sesión. */
export async function estadoWww2(s: SiiSession): Promise<string | null> {
  const r = await s.request(`${URL_STATUS}?originalUrl=${encodeURIComponent(APP_F24)}`, {
    headers: { accept: 'application/json, text/plain, */*', referer: APP_F24 },
  });
  if (r.status !== 200) return null;
  try {
    const j = JSON.parse(r.texto()) as { userId?: unknown };
    return j.userId !== undefined && j.userId !== null ? String(j.userId) : null;
  } catch {
    return null;
  }
}

/**
 * Abre Microsoft Edge (o Chrome) con un perfil temporal y limpio en la página del F24. La persona
 * inicia sesión ahí; cuando /app/session/status responde, se guardan SOLO las cookies y se cierra.
 */
export async function loginWww2Interactivo(log: (m: string) => void): Promise<SesionWww2> {
  let pw: typeof import('playwright-core');
  try {
    pw = await import('playwright-core');
  } catch {
    throw new Error('Falta la dependencia playwright-core. Corre `npm install` en la carpeta del proyecto.');
  }
  const canal = process.env['SII_NAVEGADOR'] ?? 'msedge';
  const browser = await pw.chromium.launch({ headless: false, channel: canal });
  try {
    const context = await browser.newContext({ locale: 'es-CL' });
    const page = await context.newPage();
    await page.goto(APP_F24, { waitUntil: 'domcontentloaded' });
    log('Se abrió una ventana del SII. Inicia sesión ahí con el RUT y la clave de la empresa.');
    log('Esperando a que termine el login (máximo 5 minutos)...');

    const limite = Date.now() + ESPERA_MAX_MS;
    let userId: string | null = null;
    while (Date.now() < limite) {
      try {
        const r = await context.request.get(URL_STATUS, { headers: { accept: 'application/json' } });
        if (r.status() === 200) {
          const j = (await r.json().catch(() => null)) as { userId?: unknown } | null;
          if (j?.userId !== undefined && j.userId !== null) {
            userId = String(j.userId);
            break;
          }
        }
      } catch {
        /* la ventana pudo estar navegando; se reintenta el sondeo */
      }
      if (browser.isConnected() === false) break;
      await new Promise((r) => setTimeout(r, SONDEO_MS));
    }
    if (!userId) throw new Error('No se completó el login de www2 (ventana cerrada o tiempo agotado).');

    const cookies = (await context.cookies()).filter((c) => c.domain.endsWith('sii.cl')) as SerializedCookie[];
    const estado = cookies.find((c) => c.name.startsWith('X-SII-STATE-') && c.expires > 0);
    const sesion: SesionWww2 = {
      userId,
      cookies: { cookies },
      guardadaEn: new Date().toISOString(),
      expira: estado ? new Date(estado.expires * 1000).toISOString() : null,
    };
    await guardarSesionWww2(sesion);
    return sesion;
  } finally {
    await browser.close().catch(() => undefined);
  }
}
