// F29 — Declaración mensual de IVA (solo lectura). Portado de albertomarturelo/sii (portal/f29.ts,
// MIT). SPA: https://www4.sii.cl/propuestaf29ui/. Session-keyed: consulta el RUT de la sesión.
// Error de negocio en `metaData.errors` (no en respEstado).
import { HOSTS } from '../config.js';
import { RespuestaSii } from '../errors.js';
import type { SiiSession } from '../http/session.js';
import type { Rut } from '../rut.js';
import { alias, aNumero, aTexto, esObjeto, type Periodo } from './comun.js';

const BASE = `${HOSTS.portalApi}/propuestaf29ui/services/data/facadeAdapterService`;
const NS = 'cl.sii.sdi.lob.iva.propuestaf29.data.api.interfaces.FacadeAdapterService';
const REFERER = `${HOSTS.portalApi}/propuestaf29ui/`;
const FORM_F29 = '2'; // id interno del F29 en el SII

function data(raw: unknown): unknown {
  if (!esObjeto(raw)) throw new RespuestaSii('Respuesta inesperada del F29 (no es objeto JSON).');
  const meta = raw['metaData'];
  const errores = esObjeto(meta) ? meta['errors'] : null;
  if (Array.isArray(errores) && errores.length > 0) {
    const desc = errores.map((e) => (esObjeto(e) ? aTexto(e['descripcion']) : null)).filter(Boolean);
    throw new RespuestaSii(`El SII rechazó la consulta del F29: ${desc.join('; ') || 'error sin descripción'}`);
  }
  return raw['data'];
}

const codigos = (arr: unknown) =>
  Array.isArray(arr)
    ? arr.filter(esObjeto).flatMap((r) => {
        const codigo = aTexto(alias(r, ['codigo', 'cod']));
        return codigo ? [{ codigo, valor: aNumero(alias(r, ['valor', 'monto'])) }] : [];
      })
    : [];

/** Declaraciones F29 presentadas/guardadas del período, con folio, fecha y total. */
export async function f29Estado(s: SiiSession, rut: Rut, periodo: Periodo) {
  const d = data(
    await s.sdi(
      `${BASE}/getDeclaracionConEstados`,
      `${NS}/getDeclaracionConEstados`,
      { rut: String(rut.cuerpo), dv: rut.dv, formId: FORM_F29, mes: String(periodo.mes).padStart(2, '0'), anno: String(periodo.anio) },
      REFERER,
    ),
  );
  const filas = Array.isArray(d) ? d.filter(esObjeto) : [];
  const declaraciones = filas.map((r) => ({
    estado: aTexto(alias(r, ['estado', 'glosaEstado', 'descripcionEstado'])),
    folio: aNumero(alias(r, ['folio', 'folioDeclaracion'])),
    fecha: aTexto(alias(r, ['declFechaCreacion', 'fechaCreacion', 'fecha'])),
    total: aNumero(alias(r, ['monto', 'total', 'montoTotal'])),
  }));
  return { rut: rut.canonico, periodo: periodo.conGuion, tieneDeclaracion: declaraciones.length > 0, declaraciones };
}

/** Propuesta (borrador pre-llenado por el SII) del F29 del período: códigos y valores. */
export async function f29Propuesta(s: SiiSession, rut: Rut, periodo: Periodo) {
  const d = data(
    await s.sdi(
      `${BASE}/getDeclaracionConCondicionesYTipoPropuesta`,
      `${NS}/getDeclaracionConCondicionesYTipoPropuesta`,
      {
        rutContribuyente: String(rut.cuerpo),
        dv: rut.dv,
        formCodigo: FORM_F29,
        mes: String(periodo.mes).padStart(2, '0'),
        anno: String(periodo.anio),
      },
      REFERER,
    ),
  );
  if (!esObjeto(d)) return { rut: rut.canonico, periodo: periodo.conGuion, tienePropuesta: false, codigos: [] };
  const cods = codigos(d['listCodPropuestos']);
  return {
    rut: rut.canonico,
    periodo: periodo.conGuion,
    tienePropuesta: cods.some((c) => c.valor !== null && c.valor !== 0),
    descripcionEstado: aTexto(d['descripcionEstado']),
    codigos: cods,
  };
}
