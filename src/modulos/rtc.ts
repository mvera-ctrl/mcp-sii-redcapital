// Registro Público Electrónico de Transferencia de Créditos (RPETC): cesiones de facturas y su
// "Certificado de Anotación en el Registro". Usa la sesión CLÁSICA (palena.sii.cl acepta las
// cookies del login HTTP). Contrato observado en vivo y detalle en claude.md (sección RPETC).
//
//   POST /cgi_rtc/RTC/RTCCertMas.cgi  STEP=1 RUTQ TIPOCONSULTA DESDE HASTA RUT1 RUT2
//        → tabla de cesiones (solo para ubicar la fecha de cesión)
//   GET  /cgi_rtc/RTC/RTCObtCertif.cgi  R1=1 rut_emisor dv_emisor tipo_docto folio fecha1
//        → certificado individual en HTML ("Folio N° : ...")
//
// Generar el certificado es una consulta: no anota, cede ni revoca nada en el registro.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HOSTS } from '../config.js';
import { ErrorValidacion, RespuestaSii, SesionExpirada } from '../errors.js';
import type { SiiSession } from '../http/session.js';
import { Rut } from '../rut.js';
import { decodificarEntidades, fechaIso, montoChileno } from './comun.js';

const CGI_LISTA = `${HOSTS.rtc}/cgi_rtc/RTC/RTCCertMas.cgi`;
const CGI_CERT = `${HOSTS.rtc}/cgi_rtc/RTC/RTCObtCertif.cgi`;
const FORM_CERT = `${HOSTS.rtc}/rtc/RTC/RTCObtCertif.html`;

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
  /** Identificador interno del SII. */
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

const sinTildes = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();

/** Código SII del tipo de documento: el formulario individual solo acepta estos cuatro. */
export function codigoTipoDocumento(texto: string): string {
  const t = sinTildes(texto);
  if (/LIQUIDACION/.test(t)) return '43';
  if (/COMPRA/.test(t)) return '46';
  if (/EXENTA|NO AFECTA/.test(t)) return '34';
  if (/FACTURA/.test(t)) return '33';
  throw new RespuestaSii(`Tipo de documento sin certificado individual en el SII: "${texto}".`);
}

/** Datos del certificado individual (dos tablas etiqueta/valor). */
export function parsearCertificado(html: string) {
  // Los montos vienen como FormateDinero('N') dentro de un script: se rescatan antes de quitar los scripts.
  const conMontos = html.replace(/<script\b[^>]*>\s*FormateDinero\('([^']*)'\);?\s*<\/script>/gi, '$1');
  const texto = sinTags(conMontos.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ''));
  const uno = (re: RegExp) => re.exec(texto)?.[1]?.trim() ?? null;
  const FECHA = '(\\d{2}-\\d{2}-\\d{4}(?:\\s+\\d{2}:\\d{2}(?::\\d{2})?)?)';
  const fecha = (etiqueta: string) => fechaIso(uno(new RegExp(`${etiqueta}\\s*:?\\s*${FECHA}`, 'i')));
  const vigencia = new RegExp(`Fecha Inicio\\s*:?\\s*(.*?)\\s*${FECHA}`, 'i').exec(texto);
  return {
    folioCertificado: uno(/Folio\s*N\S?\s*:\s*(\d+)/i),
    fechaCertificado: fecha('Fecha del certificado'),
    declaracion: uno(/(Con fecha [\s\S]*?siguiente informaci[oó]n)/i),
    rutCedente: uno(/cedente[\s\S]*?RUT\s*N\S?\s*(\d{1,8}-[\dkK])/i),
    rutCesionario: uno(/cesionario[\s\S]*?RUT\s*N\S?\s*(\d{1,8}-[\dkK])/i),
    deudor: uno(/Social del Deudor\s*:?\s*(.*?)\s*Vigencia de la/i),
    vigencia: vigencia?.[1] || null,
    fechaInicioCesion: fechaIso(vigencia?.[2]),
    fechaUltimoVencimiento: fecha('ltimo vencimiento'),
    montoCedido: montoChileno(uno(/Monto cedido\s*:?\s*\$?\s*([\d.]+)/i)),
    rutEmisor: uno(/RUT Emisor del Documento\s*:?\s*(\d{1,8}-[\dkK])/i),
    tipoDocumento: uno(/RUT Emisor del Documento\s*:?\s*\S+\s+Documento\s*:?\s*(.*?)\s*N\S? de Folio/i),
    folio: Number(uno(/N\S? de Folio\s*:?\s*(\d+)/i)),
    fechaDocumento: fecha('Fecha del Documento'),
    montoDocumento: montoChileno(uno(/Monto del Documento\s*:?\s*\$?\s*([\d.]+)/i)),
  };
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
    CGI_LISTA,
    {
      STEP: '1',
      RUTQ: rutSesion.canonico,
      TIPOCONSULTA: TIPO_CONSULTA[f.rol],
      DESDE: desde,
      HASTA: hasta,
      RUT1: f.rutCedente ? Rut.parse(f.rutCedente).canonico : '',
      RUT2: f.rutCesionario ? Rut.parse(f.rutCesionario).canonico : '',
    },
    { origin: HOSTS.rtc, referer: CGI_LISTA },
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

export interface PedidoCertificado extends Omit<FiltroCesiones, 'rol'> {
  /** Sin rol se busca como cesionario y como cedente. */
  rol?: RolCesion;
  rutEmisor: string;
  folio: number;
  tipoDocumento?: string;
  carpeta: string;
  /** Además del HTML, imprime un PDF con Edge headless. */
  pdf: boolean;
}

/** Ubica la(s) cesión(es) de un folio y obtiene el certificado individual de cada una. */
export async function certificadoCesion(s: SiiSession, rutSesion: Rut, p: PedidoCertificado) {
  const emisor = Rut.parse(p.rutEmisor);
  const roles: RolCesion[] = p.rol ? [p.rol] : ['cesionario', 'cedente'];
  const elegidas = new Map<string, Cesion>();
  let enRango = 0;
  for (const rol of roles) {
    const todas = parsearCesiones(await consultar(s, rutSesion, { ...p, rol }));
    enRango += todas.length;
    for (const c of todas) {
      if (c.folio !== p.folio || c.rutEmisor.toUpperCase() !== emisor.canonico) continue;
      if (p.tipoDocumento && codigoTipoDocumento(c.tipoDocumento) !== codigoTipoDocumento(p.tipoDocumento)) continue;
      elegidas.set(c.idCesion, c);
    }
  }
  if (elegidas.size === 0) {
    return {
      encontrado: false,
      nota: `No hay cesiones del folio ${p.folio} de ${emisor.canonico} entre ${p.desde} y ${p.hasta} con rol ${roles.join(' o ')}. Amplía el rango de fechas de cesión.`,
      cesionesEnRango: enRango,
    };
  }

  // El SII identifica la cesión solo por documento + día: dos cesiones del mismo día comparten consulta.
  const grupos = new Map<string, Cesion[]>();
  for (const c of elegidas.values()) {
    const clave = `${codigoTipoDocumento(c.tipoDocumento)}|${(c.fechaCesion ?? '').slice(0, 10)}`;
    grupos.set(clave, [...(grupos.get(clave) ?? []), c]);
  }
  await mkdir(p.carpeta, { recursive: true });
  const certificados = [];
  for (const [clave, cesiones] of grupos) {
    const [tipo, dia] = clave.split('|') as [string, string];
    certificados.push({ cesiones, ...(await certificadoIndividual(s, emisor, tipo, dia, cesiones, p)) });
  }
  return { encontrado: true, certificados };
}

async function certificadoIndividual(
  s: SiiSession,
  emisor: Rut,
  tipo: string,
  dia: string,
  cesiones: Cesion[],
  p: PedidoCertificado,
) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) throw new RespuestaSii(`Fecha de cesión inesperada en el RPETC: "${dia}".`);
  const query = new URLSearchParams({
    R1: '1',
    rut_emisor: String(emisor.cuerpo),
    dv_emisor: emisor.dv,
    tipo_docto: tipo,
    folio: String(p.folio),
    fecha1: dia,
    clave: '',
    fecha2: '',
  });
  const html = await s.texto(`${CGI_CERT}?${query}`, { headers: { referer: FORM_CERT } });
  if (/validaba la Autenticaci/i.test(html)) throw new SesionExpirada();
  const cert = parsearCertificado(html);
  if (!cert.folioCertificado) {
    const detalle = /alert\(\s*(['"])([\s\S]*?)\1\s*\)/.exec(html)?.[2] ?? sinTags(html);
    throw new RespuestaSii(`El SII no devolvió el certificado individual: "${detalle.slice(0, 200)}".`);
  }
  if (cert.folio !== p.folio || cert.rutEmisor?.toUpperCase() !== emisor.canonico) {
    throw new RespuestaSii('El certificado del SII no corresponde a la factura pedida (o cambió su formato).');
  }

  const base = `Certificado_Cesion_${emisor.canonico}_F${p.folio}_${cert.folioCertificado}`;
  const rutaHtml = join(p.carpeta, `${base}.html`);
  const documento = paraArchivo(html);
  await writeFile(rutaHtml, documento, 'utf8');
  const rutaPdf = p.pdf ? await imprimirPdf(documento, join(p.carpeta, `${base}.pdf`)) : null;
  return {
    certificado: cert,
    ...(cesiones.length > 1
      ? { advertencia: 'Hay más de una cesión de esta factura ese día; el SII entrega un solo certificado. Revisa cedente y cesionario.' }
      : {}),
    archivos: { html: rutaHtml, pdf: rutaPdf },
  };
}

/** HTML autónomo: <base> para que carguen logo y timbre; oculta los enlaces Imprimir/Cerrar. */
function paraArchivo(html: string): string {
  const extra =
    `<base href="${HOSTS.rtc}/cgi_rtc/RTC/">` +
    '<meta charset="utf-8"><style>p:has(>a[onclick]){display:none!important}</style>';
  const limpio = html.replace(/<meta[^>]*charset[^>]*>/gi, '');
  return /<head[^>]*>/i.test(limpio) ? limpio.replace(/<head[^>]*>/i, (h) => h + extra) : extra + limpio;
}

/** Alto imprimible de una hoja carta con márgenes de 1 cm (96 ppp), con holgura. */
const ALTO_UTIL_PX = 960;

/** Mismo navegador que el login www2 (playwright-core + Edge), sin ventana. */
async function imprimirPdf(html: string, ruta: string): Promise<string> {
  const pw = await import('playwright-core');
  const browser = await pw.chromium.launch({ headless: true, channel: process.env['SII_NAVEGADOR'] ?? 'msedge' });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'networkidle', timeout: 30_000 });
    // El certificado es una sola tabla que no se corta: si no cabe en la hoja, Edge deja la primera en blanco.
    const alto = Number(await page.evaluate('document.documentElement.scrollHeight'));
    const scale = Math.max(0.5, Math.min(1, ALTO_UTIL_PX / alto));
    await page.pdf({ path: ruta, format: 'Letter', printBackground: true, scale, margin: { top: '1cm', bottom: '1cm' } });
    return ruta;
  } finally {
    await browser.close().catch(() => undefined);
  }
}
