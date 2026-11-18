// Sesión HTTP contra el SII: fetch + cookie jar propio + redirecciones manuales.
// Basado en el driver HTTP de albertomarturelo/sii (adapters/node/http.ts, MIT): mismo manejo de
// cookies por salto, mismo User-Agent de navegador (el WAF de www4 rebota clientes sin UA) y la
// misma detección de "muro de login" por URL de llegada.
import { HOSTS, LOGIN_HOST, PAUSA_ENTRE_REQUESTS_MS, TIMEOUT_REQUEST_MS } from '../config.js';
import { ErrorRed, LimiteSii, RespuestaSii, SesionExpirada } from '../errors.js';
import { CookieJar } from './cookie-jar.js';

const MAX_REDIRECCIONES = 10;
const HEADERS_NAVEGADOR: Record<string, string> = {
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  'accept-language': 'es-CL,es;q=0.9',
};

export interface Respuesta {
  urlFinal: string;
  status: number;
  contentType: string | null;
  bytes: Uint8Array;
  /** Cuerpo decodificado con el charset correcto (el SII mezcla UTF-8 e ISO-8859-1). */
  texto(): string;
}

export interface OpcionesRequest {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

let ultimoRequest = 0;
async function respetarRitmo(): Promise<void> {
  const espera = ultimoRequest + PAUSA_ENTRE_REQUESTS_MS - Date.now();
  if (espera > 0) await new Promise((r) => setTimeout(r, espera));
  ultimoRequest = Date.now();
}

export class SiiSession {
  constructor(readonly jar: CookieJar = new CookieJar()) {}

  /** Request con el jar, siguiendo redirecciones a mano para aplicar Set-Cookie en cada salto. */
  async request(urlInicial: string, opciones: OpcionesRequest = {}): Promise<Respuesta> {
    await respetarRitmo();
    let url = urlInicial;
    let method = opciones.method ?? 'GET';
    let body = opciones.body;
    let headers = { ...opciones.headers };
    for (let salto = 0; salto <= MAX_REDIRECCIONES; salto++) {
      const enviados = new Headers();
      for (const [k, v] of Object.entries({ ...HEADERS_NAVEGADOR, ...headers })) enviados.set(k, v);
      const cookie = this.jar.header(url);
      if (cookie) enviados.set('cookie', cookie);

      let res: Response;
      try {
        res = await fetch(url, {
          method,
          headers: enviados,
          redirect: 'manual',
          signal: AbortSignal.timeout(TIMEOUT_REQUEST_MS),
          ...(body !== undefined ? { body } : {}),
        });
      } catch (e) {
        throw errorDeRed(e, url);
      }
      this.jar.applySetCookies(url, res.headers.getSetCookie?.() ?? []);
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        url = new URL(location, url).href;
        if (res.status !== 307 && res.status !== 308) {
          method = 'GET';
          body = undefined;
          headers = sinContentType(headers);
        }
        continue;
      }
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await res.arrayBuffer());
      } catch (e) {
        throw errorDeRed(e, url);
      }
      const contentType = res.headers.get('content-type');
      const urlFinal = muroDeLoginPorJs(res.status, contentType, bytes) ?? url;
      return {
        urlFinal,
        status: res.status,
        contentType,
        bytes,
        texto: () => new TextDecoder(charsetDe(contentType, bytes)).decode(bytes),
      };
    }
    throw new RespuestaSii(`Demasiadas redirecciones desde ${urlInicial}`);
  }

  /** GET/POST que espera HTML o texto. Lanza SesionExpirada si el SII rebotó al login. */
  async texto(url: string, opciones: OpcionesRequest = {}): Promise<string> {
    const r = await this.request(url, opciones);
    exigirSesionViva(r);
    const t = r.texto();
    exigirSinCorte(t);
    return t;
  }

  /** POST application/x-www-form-urlencoded. */
  async postForm(url: string, form: Record<string, string>, headers: Record<string, string> = {}): Promise<string> {
    return this.texto(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
      body: new URLSearchParams(form).toString(),
    });
  }

  /** POST JSON que espera JSON. */
  async postJson(url: string, cuerpo: unknown, headers: Record<string, string> = {}): Promise<unknown> {
    const r = await this.request(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/plain, */*',
        ...headers,
      },
      body: JSON.stringify(cuerpo),
    });
    exigirSesionViva(r);
    const t = r.texto();
    try {
      return JSON.parse(t) as unknown;
    } catch {
      exigirSinCorte(t);
      const ct = (r.contentType ?? '').toLowerCase();
      if (ct.includes('text/html') && r.status < 500) throw new SesionExpirada();
      const recorte = t.replace(/\s+/g, ' ').trim().slice(0, 120);
      const u = new URL(r.urlFinal);
      throw new RespuestaSii(
        `El SII no devolvió JSON (HTTP ${r.status} en ${u.host}${u.pathname})${recorte ? `: "${recorte}"` : ''}`,
      );
    }
  }

  /**
   * Llamada a una fachada SDI de www4 (`.../services/data/<facade>/<metodo>`). El sobre lleva
   * `metaData.conversationId` = cookie TOKEN de www4 (valor vacío también es aceptado).
   */
  async sdi(
    url: string,
    namespace: string,
    data: Record<string, unknown>,
    referer: string,
  ): Promise<unknown> {
    const conversationId = this.jar.value(`${HOSTS.portalApi}/`, 'TOKEN') ?? '';
    return this.postJson(
      url,
      {
        metaData: {
          namespace,
          conversationId,
          transactionId: globalThis.crypto.randomUUID(),
          page: null,
        },
        data,
      },
      { origin: HOSTS.portalApi, referer },
    );
  }
}

// --- Helpers puros -------------------------------------------------------------------------

function sinContentType(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) if (k.toLowerCase() !== 'content-type') out[k] = v;
  return out;
}

export function exigirSesionViva(r: Respuesta): void {
  if (new URL(r.urlFinal).hostname === LOGIN_HOST) throw new SesionExpirada();
}

/** La página de corte por volumen del SII ("Error 429" / "superado el límite"), sin datos. */
export function exigirSinCorte(texto: string): void {
  if (texto.length > 20_000) return; // una página con datos reales es mucho más larga
  if (/Error\s*429|superado el l[ií]mite/i.test(texto) && !/<table[\s>]/i.test(texto)) {
    throw new LimiteSii();
  }
}

/**
 * Mi SII responde a un jar muerto con HTTP 200 y una página cuyo único contenido es
 * `location.replace('https://zeusr.sii.cl/...')`. Se reporta esa URL como destino final, igual
 * que lo haría un navegador. (Observado por albertomarturelo/sii, GH-139.)
 */
function muroDeLoginPorJs(status: number, contentType: string | null, bytes: Uint8Array): string | null {
  if (status < 200 || status >= 300) return null;
  if (!(contentType ?? '').toLowerCase().includes('text/html')) return null;
  if (bytes.length > 2048) return null;
  const html = new TextDecoder(charsetDe(contentType, bytes)).decode(bytes);
  const script = html
    .replace(/<!DOCTYPE[^>]*>/gi, '')
    .replace(/<\/?(?:html|head|body)\b[^>]*>/gi, '')
    .replace(/<script\b[^>]*>|<\/script>/gi, '')
    .trim();
  const m =
    /^(?:window\.)?location(?:\.replace\(|\.assign\(|\.href\s*=\s*|\s*=\s*)\s*(['"])([^'"]+)\1\s*\)?\s*;?$/.exec(
      script,
    );
  if (!m?.[2]) return null;
  try {
    const destino = new URL(m[2]);
    return destino.hostname === LOGIN_HOST ? destino.href : null;
  } catch {
    return null;
  }
}

/** Charset del cuerpo: el header manda; si no, se busca un <meta charset> como hace el navegador. */
export function charsetDe(contentType: string | null, bytes: Uint8Array): string {
  const delHeader = /charset=([^;]+)/i.exec(contentType ?? '')?.[1]?.trim().replace(/^["']|["']$/g, '');
  if (delHeader && etiquetaValida(delHeader)) return delHeader;
  const tipo = (contentType ?? '').toLowerCase();
  if (tipo !== '' && !tipo.includes('html')) return 'utf-8';
  const cabeza = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  for (const tag of cabeza.match(/<meta\b[^>]*>/gi) ?? []) {
    const label = /\bcharset\s*=\s*["']?\s*([\w.:-]+)/i.exec(tag)?.[1];
    if (label && etiquetaValida(label)) return label;
  }
  return 'utf-8';
}

function etiquetaValida(label: string): boolean {
  try {
    new TextDecoder(label);
    return true;
  } catch {
    return false;
  }
}

function errorDeRed(e: unknown, url: string): ErrorRed {
  let host = 'host desconocido';
  try {
    host = new URL(url).host;
  } catch {
    /* sin host */
  }
  if (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
    return new ErrorRed(`Sin respuesta de ${host}: tiempo agotado. No se reintenta.`);
  }
  const causa = e instanceof Error && e.cause instanceof Error ? e.cause.message : String(e);
  // Nunca se incluye el cuerpo del request: el POST de login lleva la clave.
  return new ErrorRed(`Sin respuesta de ${host}: ${causa.slice(0, 200)}. Es un error de red, no del SII.`);
}
