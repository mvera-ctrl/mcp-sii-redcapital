// Consulta de DTE emitidos/recibidos (`consemitidosinternetui`). Portado de crilam/mcp-sii
// (scrapers/dte.ts, MIT), conservando las trampas del contrato que ese proyecto verificó:
//  - la clave del resumen es (tipoDoc, sección): el 61 aparece en S1 y en S2;
//  - getResumen usa rutContribuyente/dvContribuyente, getDetalle usa rut/dv;
//  - el detalle viene en dataResp.detalles (data llega null);
//  - en recibidos la contraparte viene en los campos *Receptor aunque sea el EMISOR;
//  - el IVA del detalle es `mntIva` y el del resumen `mntIVA`;
//  - código 99 = usuario no autorizado (NO es "sin datos").
import { HOSTS } from '../config.js';
import { RespuestaSii } from '../errors.js';
import type { SiiSession } from '../http/session.js';
import { Rut } from '../rut.js';
import { aTexto, esObjeto, type Periodo } from './comun.js';

export type OperacionDte = 'EMITIDOS' | 'RECIBIDOS';

const BASE = `${HOSTS.portalApi}/consemitidosinternetui/services/data/facadeService`;
const NS = 'cl.sii.sdi.lob.diii.consemitidos.data.api.interfaces.FacadeService';
const REFERER = `${HOSTS.portalApi}/consemitidosinternetui/`;
const SECCIONES: Record<string, string> = {
  S1: 'Documentos afectos y exentos',
  S2: 'Facturas de compra y sus notas de crédito',
  S4: 'Exportación',
  S5: 'Guías de despacho',
};

interface FilaResumen {
  tipoDoc: number;
  tipoDocNombre: string;
  seccion: string;
  seccionDescripcion: string | null;
  documentos: number;
  montoNetoDeclarado: number;
  montoExentoDeclarado: number;
  montoIvaDeclarado: number;
  montoTotalDeclarado: number;
  refNCD: number;
}

const codOperacion = (op: OperacionDte) => (op === 'EMITIDOS' ? 1 : 2);

function hayDatos(resp: unknown): boolean {
  if (!esObjeto(resp)) throw new RespuestaSii('Respuesta inesperada de Consultas DTE.');
  if (resp['errorMsg']) {
    throw new RespuestaSii(
      `El SII rechazó la consulta de DTE: ${String(resp['errorMsg'])} (suele ser el sobre mal formado, no permisos).`,
    );
  }
  const est = esObjeto(resp['respEstado']) ? resp['respEstado'] : {};
  const cod = est['codRespuesta'];
  const msg = aTexto(est['msgeRespuesta']);
  if (cod === 0 || cod === '0') {
    const data = esObjeto(resp['data']) ? resp['data'] : {};
    const dataResp = esObjeto(resp['dataResp']) ? resp['dataResp'] : {};
    const r = data['resumenDte'];
    const d = dataResp['detalles'];
    return (Array.isArray(r) && r.length > 0) || (Array.isArray(d) && d.length > 0);
  }
  if (cod === 99 || cod === '99') {
    throw new RespuestaSii(
      `El SII respondió "usuario no autorizado" (código 99)${msg ? `: ${msg}` : ''}. La sesión no tiene permisos sobre ese RUT.`,
    );
  }
  throw new RespuestaSii(
    `Código de respuesta desconocido del SII en Consultas DTE (${String(cod)})${msg ? `: ${msg}` : ''}. No se reporta como período vacío.`,
  );
}

async function resumenCrudo(s: SiiSession, rut: Rut, periodo: Periodo, op: OperacionDte): Promise<FilaResumen[]> {
  const resp = await s.sdi(
    `${BASE}/getResumen`,
    `${NS}/getResumen`,
    {
      periodo: periodo.conGuion,
      rutContribuyente: String(rut.cuerpo),
      dvContribuyente: rut.dv,
      operacion: codOperacion(op),
    },
    REFERER,
  );
  if (!hayDatos(resp)) return [];
  const data = (resp as Record<string, Record<string, unknown>>)['data'] ?? {};
  const crudas = Array.isArray(data['resumenDte']) ? (data['resumenDte'] as unknown[]) : [];
  return crudas.filter(esObjeto).map((f) => {
    const seccion = String(f['seccion'] ?? '').trim();
    return {
      tipoDoc: Number(f['tipoDoc']),
      tipoDocNombre: String(f['tipoDocDesc'] ?? '').trim(),
      seccion,
      seccionDescripcion: SECCIONES[seccion] ?? null,
      documentos: Number(f['totalDoc'] ?? 0),
      montoNetoDeclarado: Number(f['mntNeto'] ?? 0),
      montoExentoDeclarado: Number(f['mntExento'] ?? 0),
      montoIvaDeclarado: Number(f['mntIVA'] ?? 0),
      montoTotalDeclarado: Number(f['mntTotal'] ?? 0),
      refNCD: Number(f['refNCD'] ?? 0),
    };
  });
}

async function detalleDeFila(s: SiiSession, rut: Rut, periodo: Periodo, op: OperacionDte, fila: FilaResumen) {
  const metodo = op === 'EMITIDOS' ? 'getDetalle' : 'getDetalleRecibidos';
  const resp = await s.sdi(
    `${BASE}/${metodo}`,
    `${NS}/${metodo}`,
    {
      tipoDoc: fila.tipoDoc,
      rut: String(rut.cuerpo),
      dv: rut.dv,
      periodo: periodo.conGuion,
      operacion: codOperacion(op),
      derrCodigo: fila.tipoDoc,
      refNCD: fila.refNCD,
    },
    REFERER,
  );
  if (!hayDatos(resp)) return [];
  const dataResp = (resp as Record<string, Record<string, unknown>>)['dataResp'] ?? {};
  const crudos = Array.isArray(dataResp['detalles']) ? (dataResp['detalles'] as unknown[]) : [];
  return crudos.filter(esObjeto).map((d) => {
    const evento = String(d['dehOrdenEvento'] ?? '').trim();
    const desc = String(d['dehDescripcion'] ?? '').trim();
    return {
      tipoDoc: fila.tipoDoc,
      seccion: fila.seccion,
      folio: Number(d['folio'] ?? 0),
      contraparteRol: op === 'EMITIDOS' ? 'receptor' : 'emisor',
      contraparteRut: `${String(d['rutReceptor'] ?? '')}-${String(d['dvReceptor'] ?? '')}`,
      contraparteNombre: String(d['rznSocRecep'] ?? '').trim(),
      fechaEmision: aTexto(d['fechaEmision']),
      fechaRecepcion: aTexto(d['fechaRecepcion']),
      montoNeto: Number(d['mntNeto'] ?? 0),
      montoExento: Number(d['mntExento'] ?? 0),
      montoIva: Number(d['mntIva'] ?? 0),
      montoTotal: Number(d['mntTotal'] ?? 0),
      eventoCodigo: evento || null,
      eventoDescripcion: desc || null,
    };
  });
}

export interface OpcionesListadoDte {
  tipoDoc?: number;
  incluirDetalle?: boolean;
  contraparteRut?: string;
  limite?: number;
}

export async function listarDte(
  s: SiiSession,
  rut: Rut,
  periodo: Periodo,
  op: OperacionDte,
  opc: OpcionesListadoDte = {},
) {
  const filas = (await resumenCrudo(s, rut, periodo, op)).filter(
    (f) => opc.tipoDoc === undefined || f.tipoDoc === opc.tipoDoc,
  );
  const base = { rut: rut.canonico, periodo: periodo.conGuion, operacion: op, filas };
  if (!opc.incluirDetalle) {
    return {
      ...base,
      nota: 'Montos de "filas" son los DECLARADOS por el SII y pueden no cuadrar con la suma de documentos. Pide incluirDetalle=true para montos auditables.',
    };
  }
  const contraparte = opc.contraparteRut ? Rut.parse(opc.contraparteRut).canonico : null;
  const todos = [];
  for (const f of filas) todos.push(...(await detalleDeFila(s, rut, periodo, op, f)));
  const coinciden = contraparte ? todos.filter((d) => d.contraparteRut.toUpperCase() === contraparte) : todos;
  const totales = coinciden.reduce(
    (a, d) => ({
      neto: a.neto + d.montoNeto,
      exento: a.exento + d.montoExento,
      iva: a.iva + d.montoIva,
      total: a.total + d.montoTotal,
    }),
    { neto: 0, exento: 0, iva: 0, total: 0 },
  );
  const documentos = opc.limite ? coinciden.slice(0, opc.limite) : coinciden;
  return {
    ...base,
    totalDocumentos: coinciden.length,
    truncado: documentos.length < coinciden.length,
    totalesSumaDocumentos: totales,
    documentos,
  };
}

export async function buscarDte(
  s: SiiSession,
  rut: Rut,
  periodo: Periodo,
  op: OperacionDte,
  tipoDoc: number,
  folio: number,
) {
  const filas = (await resumenCrudo(s, rut, periodo, op)).filter((f) => f.tipoDoc === tipoDoc);
  for (const f of filas) {
    const doc = (await detalleDeFila(s, rut, periodo, op, f)).find((d) => d.folio === folio);
    if (doc) return { encontrado: true, documento: doc };
  }
  return {
    encontrado: false,
    documento: null,
    nota: 'No está en ese período. El SII entrega el detalle por período: prueba con el mes de emisión.',
  };
}
