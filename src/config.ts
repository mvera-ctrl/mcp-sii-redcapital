// Hosts y rutas del SII. Única fuente de verdad: ningún otro archivo debe escribir un host a mano.
// Contratos observados por los proyectos de origen (albertomarturelo/sii y crilam/mcp-sii, MIT).
import { homedir } from 'node:os';
import { join } from 'node:path';

export const HOSTS = {
  /** Host del login con Clave Tributaria. Caer aquí = sesión no válida. */
  login: 'https://zeusr.sii.cl',
  /** Mi SII (datos del contribuyente). */
  miSii: 'https://misiir.sii.cl/cgi_misii/siihome.cgi',
  /** Portal público. */
  portal: 'https://www.sii.cl',
  /** SPA con fachadas JSON (RCV, DTE, F29, F22...). */
  portalApi: 'https://www4.sii.cl',
  /** CGIs antiguos de boletas de honorarios. */
  bheCgi: 'https://loa.sii.cl/cgi_IMT',
  /** Registro de cesiones (RPETC) y CGIs de DTE antiguos. */
  rtc: 'https://palena.sii.cl',
} as const;

export const LOGIN_HOST = 'zeusr.sii.cl';
export const LOGIN_PAGE = `${HOSTS.login}/AUT2000/InicioAutenticacion/IngresoRutClave.html`;
export const LOGIN_POST_URL = `${HOSTS.login}/cgi_AUT2000/CAutInicio.cgi`;
export const LOGOUT_URL = `${HOSTS.login}/cgi_AUT2000/autTermino.cgi`;
/** Sala de espera (Queue-it) del SII en días de alta carga: un cliente HTTP no la puede pasar. */
export const QUEUE_IT_HOST = 'salaespera.sii.cl';

/** Destino post-login por defecto: Mi SII. */
export const DESTINO_LOGIN = HOSTS.miSii;

export function loginUrl(destino: string = DESTINO_LOGIN): string {
  // El SII usa la query SIN clave: `IngresoRutClave.html?<destino>` (observado).
  return `${LOGIN_PAGE}?${destino}`;
}

/** Carpeta local donde se guardan las cookies de sesión (nunca la clave). */
export const DIRECTORIO_ESTADO =
  process.env['SII_REDCAPITAL_HOME'] ?? join(homedir(), '.sii-redcapital');

/** Pausa mínima entre requests al SII (ms). El SII corta por volumen (su "error 429"). */
export const PAUSA_ENTRE_REQUESTS_MS = 1_000;
export const TIMEOUT_REQUEST_MS = 30_000;
