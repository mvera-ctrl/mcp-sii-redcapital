// Registro Público Electrónico de Transferencia de Créditos (RPETC): cesiones de facturas y su
// "Certificado de Anotación en el Registro". Usa la sesión CLÁSICA (palena.sii.cl acepta las
// cookies del login HTTP). Contrato observado en vivo y detalle en claude.md (sección RPETC).
//
//   POST /cgi_rtc/RTC/RTCCertMas.cgi  STEP=1 RUTQ TIPOCONSULTA DESDE HASTA RUT1 RUT2
//        → tabla de cesiones; cada fila trae <input name="chk" value="<idCesion>">
//   POST /cgi_rtc/RTC/RTCCertMas.cgi  <ocultos del paso 1> + chk=<idCesion>...
//        → certificado en HTML ("Folio N° : ...")
//
// Generar el certificado es una consulta: no anota, cede ni revoca nada en el registro.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HOSTS } from '../config.js';
import { ErrorValidacion, RespuestaSii } from '../errors.js';
import type { SiiSession } from '../http/session.js';
import { Rut } from '../rut.js';
import { decodificarEntidades, fechaIso, montoChileno } from './comun.js';

const CGI_CERT = `${HOSTS.rtc}/cgi_rtc/RTC/RTCCertMas.cgi`;

export type RolCesion = 'deudor' | 'cedente' | 'cesionario';
const TIPO_CONSULTA: Record<RolCesion, string> = { deudor: '0', cedente: '1', cesionario: '2' };

export interface FiltroCesiones {
  /** Rol de la empresa de la sesión en la cesión. RedCapital como factoring = cesionario. */
  rol: RolCesion;
  /** AAAA-MM-DD (fecha de cesión). */
  desde: string;
  hasta: string;
  rutCedente?: string;
  rutCesionario?: string;
}

export interface Cesion {
  /** Identificador interno del SII: se usa para generar el certificado. */
  idCesion: string;
  rutCedente: string;
  rutCesionario: string;
  rutDeudor: string;
  fechaCesion: string | null;
  montoCesion: number | null;
  rutEmisor: string;
  tipoDocumento: string;
  folio: number;
  fechaEmision: string | null;
  montoDocumento: number | null;
}

// --- Parsers puros -------------------------------------------------------------------------

const sinTags = (h: string) => decodificarEntidades(h.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

function atributo(tag: string, nombre: string): string | null {
  const m = new RegExp(`\\b${nombre}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null;
}

/** Inputs hidden de la página (el CGI arrastra el estado del paso en ellos). */
export function camposOcultos(html: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of html.matchAll(/<input\b[^>]*>/gi)) {
    const tag = m[0];
    if ((atributo(tag, 'type') ?? '').toLowerCase() !== 'hidden') continue;
    const nombre = atributo(tag, 'name');
    if (nombre) out[nombre] = decodificarEntidades(atributo(tag, 'value') ?? '');
  }
  return out;
}

const celdas = (tr: string) => [...tr.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => sinTags(c[1]!));

/** Filas de la tabla del paso 2. Columnas: chk, cedente, cesionario, deudor, fecha cesión,
 * monto cesión, emisor, tipo doc, folio, fecha emisión, monto documento. */
export function parsearCesiones(html: string): Cesion[] {
  const out: Cesion[] = [];
  for (const m of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const tr = m[1]!;
    const chk = [...tr.matchAll(/<input\b[^>]*>/gi)].map((x) => x[0]).find((t) => atributo(t, 'name') === 'chk');
    if (!chk) continue;
    const c = celdas(tr);
    if (c.length < 11) continue;
    out.push({
      idCesion: atributo(chk, 'value') ?? '',
      rutCedente: c[1]!,
      rutCesionario: c[2]!,
      rutDeudor: c[3]!,
      fechaCesion: fechaIso(c[4]),
      montoCesion: montoChileno(c[5]),
      rutEmisor: c[6]!,
      tipoDocumento: c[7]!,
      folio: Number(c[8]!.replace(/\D/g, '')),
      fechaEmision: fechaIso(c[9]),
      montoDocumento: montoChileno(c[10]),
    });
  }
  return out;
}

/** Datos del certificado: folio(s) del certificado, partes y filas de documentos. */
export function parsearCertificado(html: string) {
  const texto = sinTags(html.replace(/<script[\s\S]*?<\/script>/gi, ''));
  const folios = [...texto.matchAll(/Folio\s*N\S?\s*:\s*(\d+)/gi)].map((m) => m[1]!);
  const fechaCert = /Fecha del Certificado\s*:\s*(\d{2}-\d{2}-\d{4}(?:\s+\d{2}:\d{2}(?::\d{2})?)?)/i.exec(texto)?.[1];
  const documentos = [];
  for (const m of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const c = celdas(m[1]!);
    if (c.length !== 8 || !/^\d{1,8}-[\dkK]$/.test(c[0]!)) continue;
    documentos.push({
      rutEmisor: c[0]!,
      tipoDocumento: c[1]!,
      folio: Number(c[2]!.replace(/\D/g, '')),
      fechaDocumento: fechaIso(c[3]),
      montoDocumento: montoChileno(c[4]),
      fechaInicioCesion: fechaIso(c[5]),
      fechaUltimoVencimiento: fechaIso(c[6]),
      montoCedido: montoChileno(c[7]),
    });
  }
  const parrafo = /certifica que[\s\S]*?continuaci[oó]n:?/i.exec(texto)?.[0] ?? null;
  return { foliosCertificado: folios, fechaCertificado: fechaIso(fechaCert), declaracion: parrafo, documentos };
}

// --- Consultas -----------------------------------------------------------------------------

function ddmmaaaa(iso: string, campo: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) throw new ErrorValidacion(`${campo} inválida: "${iso}". Usa AAAA-MM-DD.`);
  return `${m[3]}${m[2]}${m[1]}`;
}

/** Paso 1: lista las cesiones del período en que la empresa participa con el rol dado. */
async function consultar(s: SiiSession, rutSesion: Rut, f: FiltroCesiones): Promise<string> {
  const desde = ddmmaaaa(f.desde, 'Fecha desde');
  const hasta = ddmmaaaa(f.hasta, 'Fecha hasta');
  if (`${f.desde}` > `${f.hasta}`) throw new ErrorValidacion('La fecha desde debe ser menor o igual a la fecha hasta.');
  const html = await s.postForm(
    CGI_CERT,
    {
      STEP: '1',
      RUTQ: rutSesion.canonico,
      TIPOCONSULTA: TIPO_CONSULTA[f.rol],
      DESDE: desde,
      HASTA: hasta,
      RUT1: f.rutCedente ? Rut.parse(f.rutCedente).canonico : '',
      RUT2: f.rutCesionario ? Rut.parse(f.rutCesionario).canonico : '',
    },
    { origin: HOSTS.rtc, referer: CGI_CERT },
  );
  if (!/Consulta Masiva de Cesiones|name\s*=\s*["']?chk|Cesiones/i.test(html)) {
    throw new RespuestaSii('El RPETC no devolvió la tabla de cesiones (el formato del CGI pudo cambiar).');
  }
  return html;
}

export async function listarCesiones(s: SiiSession, rutSesion: Rut, f: FiltroCesiones) {
  const cesiones = parsearCesiones(await consultar(s, rutSesion, f));
  return { rut: rutSesion.canonico, ...f, total: cesiones.length, cesiones };
}

export interface PedidoCertificado extends FiltroCesiones {
  rutEmisor: string;
  folio: number;
  tipoDocumento?: string;
  carpeta: string;
  /** Además del HTML, imprime un PDF con Edge headless. */
  pdf: boolean;
}

/** Busca la(s) cesión(es) de un folio y genera el Certificado de Anotación en el Registro. */
export async function certificadoCesion(s: SiiSession, rutSesion: Rut, p: PedidoCertificado) {
  const emisor = Rut.parse(p.rutEmisor).canonico;
  const htmlLista = await consultar(s, rutSesion, p);
  const todas = parsearCesiones(htmlLista);
  const elegidas = todas.filter(
    (c) =>
      c.folio === p.folio &&
      c.rutEmisor.toUpperCase() === emisor &&
      (!p.tipoDocumento || c.tipoDocumento.toUpperCase().includes(p.tipoDocumento.toUpperCase())),
  );
  if (elegidas.length === 0) {
    return {
      encontrado: false,
      nota: `No hay cesiones del folio ${p.folio} de ${emisor} entre ${p.desde} y ${p.hasta} con rol ${p.rol}. Amplía el rango de fechas de cesión.`,
      cesionesEnRango: todas.length,
    };
  }

  // Paso 2: mismos ocultos que devolvió el SII + los chk elegidos (repetidos, como el navegador).
  const form = new URLSearchParams(camposOcultos(htmlLista));
  for (const c of elegidas) form.append('chk', c.idCesion);
  const html = await s.texto(CGI_CERT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: HOSTS.rtc, referer: CGI_CERT },
    body: form.toString(),
  });
  const cert = parsearCertificado(html);
  if (cert.foliosCertificado.length === 0) {
    throw new RespuestaSii('El SII no devolvió un certificado (no aparece "Folio N°"). Revisa la cesión en el portal.');
  }

  await mkdir(p.carpeta, { recursive: true });
  const base = `Certificado_Cesion_${emisor}_F${p.folio}_${cert.foliosCertificado[0]}`;
  const rutaHtml = join(p.carpeta, `${base}.html`);
  const documento = paraArchivo(html);
  await writeFile(rutaHtml, documento, 'utf8');
  const rutaPdf = p.pdf ? await imprimirPdf(documento, join(p.carpeta, `${base}.pdf`)) : null;

  return { encontrado: true, cesiones: elegidas, certificado: cert, archivos: { html: rutaHtml, pdf: rutaPdf } };
}

/** HTML autónomo: <base> para que carguen logo y timbre; oculta "Paso 3 de 3" (#pasos) e Imprimir/Volver/Cerrar (#noprint). */
function paraArchivo(html: string): string {
  const extra =
    `<base href="${HOSTS.rtc}/cgi_rtc/RTC/">` +
    '<meta charset="utf-8"><style>input[type=button],button,#pasos,#noprint,.noprint{display:none!important}</style>';
  const limpio = html.replace(/<meta[^>]*charset[^>]*>/gi, '');
  return /<head[^>]*>/i.test(limpio) ? limpio.replace(/<head[^>]*>/i, (h) => h + extra) : extra + limpio;
}

/** Mismo navegador que el login www2 (playwright-core + Edge), sin ventana. */
async function imprimirPdf(html: string, ruta: string): Promise<string> {
  const pw = await import('playwright-core');
  const browser = await pw.chromium.launch({ headless: true, channel: process.env['SII_NAVEGADOR'] ?? 'msedge' });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'networkidle', timeout: 30_000 });
    await page.pdf({ path: ruta, format: 'Letter', printBackground: true, margin: { top: '1cm', bottom: '1cm' } });
    return ruta;
  } finally {
    await browser.close().catch(() => undefined);
  }
}
