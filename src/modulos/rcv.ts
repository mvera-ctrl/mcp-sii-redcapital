// RCV — Registro de Compras y Ventas. Portado de albertomarturelo/sii (portal/rcv.ts, MIT).
// SPA: https://www4.sii.cl/consdcvinternetui/ — fachadas SDI JSON.
import { HOSTS } from '../config.js';
import { RespuestaSii } from '../errors.js';
import type { SiiSession } from '../http/session.js';
import { Rut } from '../rut.js';
import { alias, aNumero, aTexto, esObjeto, fechaIso, type Periodo } from './comun.js';

export type LadoRcv = 'COMPRA' | 'VENTA';

const BASE = `${HOSTS.portalApi}/consdcvinternetui/services/data/facadeService`;
const NS = 'cl.sii.sdi.lob.diii.consdcv.data.api.interfaces.FacadeService';
const REFERER = `${HOSTS.portalApi}/consdcvinternetui/`;
// El SPA usa este valor fijo como "token reCAPTCHA" (inspección del bundle, 2026-06-07).
const TOKEN_RECAPTCHA = 't-o-k-e-n-web';
const ACCION_RECAPTCHA: Record<LadoRcv, string> = { COMPRA: 'RCV_DETC', VENTA: 'RCV_DETV' };
// codRespuesta: 0 = OK; 3 = consulta válida SIN movimientos (no es error). Otro = rechazo.
const RESPUESTAS_OK = new Set(['0', '3']);

const ALIAS_RESUMEN = {
  tipoDoc: ['rsmnTipoDocInteger', 'codTipoDoc', 'tipoDoc'],
  descripcion: ['dcvNombreTipoDoc', 'descTipoDoc', 'descripcion'],
  documentos: ['rsmnTotDoc', 'totDoctos', 'totalDocumentos'],
  exento: ['rsmnMntExe', 'mntExento'],
  neto: ['rsmnMntNeto', 'mntNeto'],
  iva: ['rsmnMntIVA', 'mntIVA'],
  total: ['rsmnMntTotal', 'mntTotal'],
} as const;

const ALIAS_DETALLE = {
  folio: ['detNroDoc', 'nroDoc', 'folio'],
  rut: ['detRutDoc', 'rutDoc'],
  dv: ['detDvDoc', 'dvDoc'],
  razonSocial: ['detRznSoc', 'rznSoc'],
  fechaEmision: ['detFchDoc', 'fchDoc'],
  fechaRecepcion: ['detFecRecepcion', 'fecRecepcion'],
  exento: ['detMntExe', 'mntExe'],
  neto: ['detMntNeto', 'mntNeto'],
  iva: ['detMntIVA', 'mntIVA'],
  total: ['detMntTotal', 'mntTotal'],
  evento: ['detEventoReceptor'],
  eventoLeyenda: ['detEventoReceptorLeyenda'],
} as const;

function sobre(raw: unknown): Record<string, unknown>[] {
  if (!esObjeto(raw)) throw new RespuestaSii('Respuesta inesperada del RCV (no es un objeto JSON).');
  const est = raw['respEstado'];
  if (esObjeto(est)) {
    const cod = est['codRespuesta'];
    if (cod !== undefined && cod !== null && !RESPUESTAS_OK.has(String(cod))) {
      throw new RespuestaSii(
        `El SII rechazó la consulta del RCV: ${aTexto(est['msgeRespuesta'] ?? est['codError']) ?? `código ${String(cod)}`}`,
      );
    }
  }
  const filas = raw['data'] ?? raw['datos'];
  return Array.isArray(filas) ? filas.filter(esObjeto) : [];
}

export async function rcvResumen(s: SiiSession, rut: Rut, periodo: Periodo, lado: LadoRcv) {
  const raw = await s.sdi(
    `${BASE}/getResumen`,
    `${NS}/getResumen`,
    {
      rutEmisor: String(rut.cuerpo),
      dvEmisor: rut.dv,
      ptributario: periodo.compacto,
      estadoContab: 'REGISTRO',
      operacion: lado,
      busquedaInicial: true,
    },
    REFERER,
  );
  const filas = sobre(raw).map((f) => ({
    tipoDoc: aTexto(alias(f, ALIAS_RESUMEN.tipoDoc)),
    descripcion: aTexto(alias(f, ALIAS_RESUMEN.descripcion)),
    documentos: aNumero(alias(f, ALIAS_RESUMEN.documentos)),
    montoExento: aNumero(alias(f, ALIAS_RESUMEN.exento)),
    montoNeto: aNumero(alias(f, ALIAS_RESUMEN.neto)),
    montoIva: aNumero(alias(f, ALIAS_RESUMEN.iva)),
    montoTotal: aNumero(alias(f, ALIAS_RESUMEN.total)),
  }));
  return { rut: rut.canonico, periodo: periodo.conGuion, lado, filas };
}

export async function rcvDetalle(
  s: SiiSession,
  rut: Rut,
  periodo: Periodo,
  lado: LadoRcv,
  tipoDoc: string,
  limite?: number,
) {
  const metodo = lado === 'COMPRA' ? 'getDetalleCompra' : 'getDetalleVenta';
  const raw = await s.sdi(
    `${BASE}/${metodo}`,
    `${NS}/${metodo}`,
    {
      rutEmisor: String(rut.cuerpo),
      dvEmisor: rut.dv,
      ptributario: periodo.compacto,
      estadoContab: 'REGISTRO',
      operacion: lado,
      codTipoDoc: tipoDoc,
      accionRecaptcha: ACCION_RECAPTCHA[lado],
      tokenRecaptcha: TOKEN_RECAPTCHA,
    },
    REFERER,
  );
  const todos = sobre(raw).map((f) => {
    const r = alias(f, ALIAS_DETALLE.rut);
    const dv = alias(f, ALIAS_DETALLE.dv);
    return {
      folio: aNumero(alias(f, ALIAS_DETALLE.folio)),
      // En COMPRA es el proveedor; en VENTA es el cliente.
      contraparteRut:
        r !== undefined && dv !== undefined ? (Rut.tryParse(`${String(r)}-${String(dv)}`)?.canonico ?? null) : null,
      contraparteRol: lado === 'COMPRA' ? 'emisor' : 'receptor',
      razonSocial: aTexto(alias(f, ALIAS_DETALLE.razonSocial)),
      fechaEmision: fechaIso(alias(f, ALIAS_DETALLE.fechaEmision)),
      fechaRecepcion: fechaIso(alias(f, ALIAS_DETALLE.fechaRecepcion)),
      montoExento: aNumero(alias(f, ALIAS_DETALLE.exento)),
      montoNeto: aNumero(alias(f, ALIAS_DETALLE.neto)),
      montoIva: aNumero(alias(f, ALIAS_DETALLE.iva)),
      montoTotal: aNumero(alias(f, ALIAS_DETALLE.total)),
      eventoReceptor: aTexto(alias(f, ALIAS_DETALLE.evento)),
      eventoReceptorLeyenda: aTexto(alias(f, ALIAS_DETALLE.eventoLeyenda)),
    };
  });
  const documentos = limite ? todos.slice(0, limite) : todos;
  return {
    rut: rut.canonico,
    periodo: periodo.conGuion,
    lado,
    tipoDoc,
    totalDocumentos: todos.length,
    truncado: documentos.length < todos.length,
    documentos,
  };
}
