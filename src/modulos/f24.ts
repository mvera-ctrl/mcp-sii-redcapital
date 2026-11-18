// F24 / F24.1 — Impuesto de Timbres y Estampillas: "Mis declaraciones" (solo lectura).
//
// App: https://www2.sii.cl/formulario-24/declaraciones (Vue). Contrato leído del bundle público
// `/formulario-24/js/app.125c7745.js` + `about.14e576ea.js` (2026-11-18):
//   POST /app/formulario-24/{userId}/getHistorialFormularios/{version}
//   POST /app/formulario-24/{userId}/getHistorialPeriodo/{mm}/{aaaa}/{version}
//   POST /app/formulario-24/{userId}/getHistorialFolio/{folio}/{version}
//   POST /app/formulario-24/{userId}/getDatosFormulario/{efrmCodigo}/{cid}   → resultado.f24 | .f241
//   POST /app/formulario-24/{userId}/getFormularioEnviado/{efrmCodigo}/{compacto|solemne} → PDF base64
// Todas sin cuerpo; HTTP 204 = sin datos; los datos vienen en `resultado`; un error trae
// `descripcionError`. version: 0 = F24, 1 = F24.1. userId = RUT de la sesión www2 (`<cuerpo>-<dv>`).
// Columnas del historial en la SPA: folio, rut, descripcion, monto91, estado, fechaEmision(Orden).
//
// Las rutas de ESCRITURA de la misma API (formularioEnviar, eliminarFormulario, generaTokenPago,
// retomarPago, enviarRectificatoria, ...) NO se implementan: este módulo es de consulta.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ErrorValidacion, RespuestaSii, SesionExpirada } from '../errors.js';
import type { SiiSession } from '../http/session.js';
import { exigirSinCorte } from '../http/session.js';
import { APP_F24, WWW2 } from '../auth/www2.js';
import { aNumero, aTexto, esObjeto, fechaIso, montoChileno } from './comun.js';

export type TipoF24 = 'F24' | 'F24.1';
const VERSION: Record<TipoF24, number> = { F24: 0, 'F24.1': 1 };

/** Estados documentados por el SII (instructivo de llenado F24, 2024). */
export const ESTADOS_F24: Record<string, string> = {
  Vigente: 'Declaración con pago aceptado',
  'Por Pagar': 'Declaración guardada (no pagada)',
  'Pendiente de pago': 'Llegó a la elección del banco',
  'En proceso pago PEL': 'Llegó a la página privada del banco',
  'Rechazada por pago inconcluso': 'Pendiente/en proceso que no recibió respuesta del banco en 48 h',
  // Variantes observadas en vivo (2026-11-18), además del texto del instructivo:
  'Rechazado por pago inconcluso': 'Pendiente/en proceso que no recibió respuesta del banco en 48 h',
  'Rechazado pago inconcluso': 'Pendiente/en proceso que no recibió respuesta del banco en 48 h',
  'Pago Rechazado': 'El banco rechazó el pago',
  'Cupón de Pago': 'Se pidió pagar con cupón',
};

async function postF24(s: SiiSession, userId: string, ruta: string): Promise<unknown | null> {
  const r = await s.request(`${WWW2}/app/formulario-24/${userId}/${ruta}`, {
    method: 'POST',
    headers: {
      accept: 'application/json, text/plain, */*',
      origin: WWW2,
      referer: APP_F24,
    },
  });
  if (r.status === 204) return null;
  if (r.status === 401 || r.status === 403) {
    throw new SesionExpirada(
      'La sesión de www2 expiró o no es válida (dura ~100 minutos). Corre `npm run login:www2` de nuevo.',
    );
  }
  const texto = r.texto();
  exigirSinCorte(texto);
  let json: unknown;
  try {
    json = JSON.parse(texto);
  } catch {
    if ((r.contentType ?? '').includes('html')) throw new SesionExpirada('www2 devolvió HTML: la sesión de www2 expiró. Corre `npm run login:www2`.');
    throw new RespuestaSii(`F24: respuesta no JSON (HTTP ${r.status}).`);
  }
  if (r.status >= 400) {
    const desc = esObjeto(json) ? aTexto(json['descripcionError']) : null;
    throw new RespuestaSii(`El SII rechazó la consulta F24 (HTTP ${r.status})${desc ? `: ${desc}` : ''}.`);
  }
  return esObjeto(json) ? (json['resultado'] ?? null) : null;
}

function monto(v: unknown): number | null {
  if (typeof v === 'number') return v;
  return typeof v === 'string' ? montoChileno(v) : null;
}

// Fila observada en vivo (2026-11-18): {id, correlativo, folio, fechaEmision "DD-MM-AAAA HH:MM",
// fechaEmisionOrden, codEstado, estado, tipoFormulario, codFormulario, acciones{ver,compacto,
// solemne,pagar,eliminar,rectificatoria,solicitudDev,imprimir:{accion}}, descripcion, monto91,
// cid, estadoTgr, fechaVencimientoCupon, rectificadas[], claseForm, codRectif, foliosolicitud}.
// El identificador que piden "Ver" y los PDF es `id` (no hay `efrmCodigo` en la fila).
function fila(r: Record<string, unknown>) {
  const estado = aTexto(r['estado']);
  const acciones = esObjeto(r['acciones']) ? r['acciones'] : {};
  const { acciones: _omitidas, ...resto } = r;
  return {
    folio: aNumero(r['folio']),
    /** Identificador interno: úsalo en sii_f24_detalle y sii_f24_pdf. */
    id: aTexto(r['id'] ?? r['efrmCodigo']),
    cid: aTexto(r['cid']),
    descripcion: aTexto(r['descripcion']),
    /** Código 91 del formulario: total a pagar. */
    montoTotal: monto(r['monto91']),
    estado,
    codEstado: aNumero(r['codEstado']),
    estadoSignificado: estado ? (ESTADOS_F24[estado] ?? null) : null,
    fechaEmision: fechaIso(r['fechaEmision']),
    fechaVencimientoCupon: fechaIso(r['fechaVencimientoCupon']),
    rectificaciones: Array.isArray(r['rectificadas']) ? r['rectificadas'].length : 0,
    /** Acciones que el portal habilita para esta declaración (p.ej. compacto/solemne = hay PDF). */
    accionesDisponibles: Object.entries(acciones)
      .filter(([, v]) => esObjeto(v) && v['accion'] === true)
      .map(([k]) => k),
    /** Resto de campos del SII, para lo que no está curado arriba. */
    datosSii: resto,
  };
}

const filas = (res: unknown) => (Array.isArray(res) ? res.filter(esObjeto).map(fila) : []);

export interface FiltroF24 {
  /** Filtra por estado exacto (ej. "Vigente", "Por Pagar"). */
  estado?: string;
  /** Texto a buscar en la descripción (ej. N° de pagaré, RUT o nombre del deudor). */
  texto?: string;
  /** Máximo de filas a devolver (las más recientes primero). */
  limite?: number;
}

function filtrar(lista: ReturnType<typeof fila>[], f: FiltroF24 = {}) {
  let out = [...lista].sort(
    (a, b) => Number(b.datosSii['fechaEmisionOrden'] ?? 0) - Number(a.datosSii['fechaEmisionOrden'] ?? 0),
  );
  if (f.estado) out = out.filter((d) => d.estado?.toLowerCase() === f.estado!.toLowerCase());
  if (f.texto) {
    const t = f.texto.toLowerCase();
    out = out.filter((d) => (d.descripcion ?? '').toLowerCase().includes(t) || String(d.folio) === f.texto);
  }
  const coincidencias = out.length;
  if (f.limite) out = out.slice(0, f.limite);
  return { coincidencias, devueltas: out.length, truncado: out.length < coincidencias, declaraciones: out };
}

function resumen(lista: ReturnType<typeof fila>[]) {
  const porEstado: Record<string, { cantidad: number; monto: number }> = {};
  for (const d of lista) {
    const k = d.estado ?? '(sin estado)';
    const acc = (porEstado[k] ??= { cantidad: 0, monto: 0 });
    acc.cantidad++;
    acc.monto += d.montoTotal ?? 0;
  }
  return porEstado;
}

/** Historial completo de declaraciones del tipo (F24 o F24.1). El resumen cubre TODO el historial. */
export async function f24Historial(s: SiiSession, userId: string, tipo: TipoF24, filtro: FiltroF24 = {}) {
  const lista = filas(await postF24(s, userId, `getHistorialFormularios/${VERSION[tipo]}`));
  return { rut: userId, tipo, total: lista.length, resumenPorEstado: resumen(lista), ...filtrar(lista, filtro) };
}

/** Declaraciones de un período (mes/año). El resumen cubre todo el período. */
export async function f24PorPeriodo(
  s: SiiSession,
  userId: string,
  tipo: TipoF24,
  anio: number,
  mes: number,
  filtro: FiltroF24 = {},
) {
  const mm = String(mes).padStart(2, '0');
  const lista = filas(await postF24(s, userId, `getHistorialPeriodo/${mm}/${anio}/${VERSION[tipo]}`));
  return {
    rut: userId,
    tipo,
    periodo: `${anio}-${mm}`,
    total: lista.length,
    resumenPorEstado: resumen(lista),
    ...filtrar(lista, filtro),
  };
}

/** Busca por folio. */
export async function f24PorFolio(s: SiiSession, userId: string, tipo: TipoF24, folio: number) {
  if (!Number.isInteger(folio) || folio <= 0) throw new ErrorValidacion(`Folio inválido: ${folio}`);
  const lista = filas(await postF24(s, userId, `getHistorialFolio/${folio}/${VERSION[tipo]}`));
  return { rut: userId, tipo, folio, encontrado: lista.length > 0, declaraciones: lista };
}

/** Detalle ("Ver") de una declaración: códigos y valores del formulario. */
export async function f24Detalle(s: SiiSession, userId: string, tipo: TipoF24, efrmCodigo: string, cid = '0') {
  const res = await postF24(s, userId, `getDatosFormulario/${encodeURIComponent(efrmCodigo)}/${encodeURIComponent(cid)}`);
  if (!esObjeto(res)) return { encontrado: false, id: efrmCodigo, detalle: null };
  const det = tipo === 'F24' ? (res['f24'] ?? res) : (res['f241'] ?? res);
  const d = esObjeto(det) ? det : {};
  // Observado en vivo: montos como texto con punto de miles ("20.625"); cod91 = total a pagar.
  return {
    encontrado: true,
    id: efrmCodigo,
    tipo,
    folio: aNumero(d['folio']),
    totalAPagar: monto(d['cod91']),
    fechaPresentacion: fechaIso(d['fechaPresentacion']),
    fechaVencimiento: fechaIso(d['fechaVencimiento']),
    descripcion: aTexto(d['descripcion']),
    detalle: det,
  };
}

/** Descarga el PDF (compacto o solemne) y lo guarda en `carpeta`. Devuelve la ruta. */
export async function f24Pdf(
  s: SiiSession,
  userId: string,
  efrmCodigo: string,
  formato: 'compacto' | 'solemne',
  carpeta: string,
) {
  const res = await postF24(s, userId, `getFormularioEnviado/${encodeURIComponent(efrmCodigo)}/${formato}`);
  if (typeof res !== 'string' || res.length === 0) {
    throw new RespuestaSii('El SII no devolvió el PDF de esa declaración.');
  }
  const bytes = Buffer.from(res, 'base64');
  if (bytes.subarray(0, 4).toString('latin1') !== '%PDF') {
    throw new RespuestaSii('Lo que devolvió el SII no es un PDF.');
  }
  await mkdir(carpeta, { recursive: true });
  const ruta = join(carpeta, `F24_${efrmCodigo}_${formato}.pdf`);
  await writeFile(ruta, bytes);
  return { ruta, bytes: bytes.length };
}
