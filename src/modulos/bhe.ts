// Boletas de honorarios electrónicas (BHE). Portado de crilam/mcp-sii (scrapers/bhe.ts, MIT).
// Los CGIs de loa.sii.cl devuelven la tabla vacía y los datos en variables JS
// (`xml_values[...]`, `arr_informe_mensual[...]`); se parsea el fuente. Session-keyed:
// `rut_arrastre` es el RUT con que se inició sesión.
import { HOSTS } from '../config.js';
import { RespuestaSii } from '../errors.js';
import type { SiiSession } from '../http/session.js';
import type { Rut } from '../rut.js';
import { decodificarEntidades, montoChileno } from './comun.js';

const CGI_ANUAL = `${HOSTS.bheCgi}/TMBCOC_InformeAnualBhe.cgi`;
const CGI_ANUAL_REC = `${HOSTS.bheCgi}/TMBCOC_InformeAnualBheRec.cgi`;
const CGI_MENSUAL = `${HOSTS.bheCgi}/TMBCOC_InformeMensualBhe.cgi`;
const CGI_MENSUAL_REC = `${HOSTS.bheCgi}/TMBCOC_InformeMensualBheRec.cgi`;
const FILAS_POR_PAGINA = 100;
const SIN_PAGINA_SIGUIENTE = '00000000000000';
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

function xmlValues(html: string): Record<string, string> {
  const v: Record<string, string> = {};
  for (const m of html.matchAll(/xml_values\['(\w+)'\]\s*=\s*"([^"]*)"/g)) v[m[1]!] = m[2]!;
  return v;
}

function arrInforme(html: string): Record<string, string> {
  const v: Record<string, string> = {};
  for (const m of html.matchAll(/arr_informe_mensual\['([^']+)'\]\s*=\s*([^\n\r]*)/g)) {
    const expr = m[2]!;
    const conFormato = /formatMiles\(\s*"([^"]*)"/.exec(expr);
    const literal = /"([^"]*)"/.exec(expr);
    v[m[1]!] = conFormato ? conFormato[1]! : literal ? decodificarEntidades(literal[1]!) : '';
  }
  return v;
}

function exigirInforme(v: Record<string, string>): void {
  if (!v['anio_consulta']) {
    throw new RespuestaSii('El SII no devolvió un informe de boletas de honorarios (la sesión pudo expirar).');
  }
}

export async function bheResumenAnual(s: SiiSession, rut: Rut, anio: number, recibidas: boolean) {
  const q = new URLSearchParams({
    rut_arrastre: String(rut.cuerpo),
    dv_arrastre: rut.dv,
    cbanoinformeanual: String(anio),
  });
  const html = await s.texto(`${recibidas ? CGI_ANUAL_REC : CGI_ANUAL}?${q}`);
  const v = xmlValues(html);
  exigirInforme(v);
  const meses = MESES.map((p, i) => {
    const bruto = montoChileno(v[`${p}1`]) ?? 0;
    const retTerceros = montoChileno(v[`${p}2`]) ?? 0;
    const retContrib = montoChileno(v[`${p}3`]) ?? 0;
    return {
      mes: i + 1,
      honorarioBruto: bruto,
      retencionTerceros: retTerceros,
      retencionContribuyente: retContrib,
      totalLiquido: bruto - retTerceros - retContrib,
      boletasVigentes: montoChileno(v[`${p}6`]) ?? 0,
      boletasAnuladas: montoChileno(v[`${p}7`]) ?? 0,
    };
  });
  return { anio, tipo: recibidas ? 'recibidas' : 'emitidas', rut: rut.canonico, meses };
}

export async function bheListarMes(s: SiiSession, rut: Rut, anio: number, mes: number, recibidas: boolean) {
  const pedir = async (pagina: number, extra: Record<string, string> = {}) => {
    const html = await s.postForm(recibidas ? CGI_MENSUAL_REC : CGI_MENSUAL, {
      rut_arrastre: String(rut.cuerpo),
      dv_arrastre: rut.dv,
      pagina_solicitada: String(pagina),
      cbmesinformemensual: String(mes).padStart(2, '0'),
      cbanoinformemensual: String(anio),
      ...extra,
    });
    const v = xmlValues(html);
    exigirInforme(v);
    return { html, v };
  };

  const primera = await pedir(0);
  const total = montoChileno(primera.v['total_boletas']) ?? 0;
  const paginas = Math.ceil(total / FILAS_POR_PAGINA);
  const boletas = parsearBoletas(primera.html, recibidas);
  let sig = primera.v['pagina_sig_codigo'] ?? '';
  for (let p = 1; p < paginas; p++) {
    let html: string;
    if (recibidas) {
      // Recibidas pagina 1-based con código de continuación (protocolo verificado por crilam).
      if (!sig || sig === SIN_PAGINA_SIGUIENTE) {
        throw new RespuestaSii(`El SII informó ${total} boletas pero no entregó la página ${p + 1}.`);
      }
      const r = await pedir(p + 1, { pagina_sig_codigo: sig });
      html = r.html;
      sig = r.v['pagina_sig_codigo'] ?? '';
    } else {
      html = (await pedir(p)).html;
    }
    boletas.push(...parsearBoletas(html, recibidas));
  }
  if (boletas.length !== total) {
    throw new RespuestaSii(
      `El SII informó ${total} boletas para ${String(mes).padStart(2, '0')}/${anio} y se leyeron ${boletas.length}. No se devuelve un listado incompleto.`,
    );
  }
  const totales = boletas.reduce(
    (a, b) => ({ bruto: a.bruto + b.honorarioBruto, retencion: a.retencion + b.retencionReceptor, liquido: a.liquido + b.totalLiquido }),
    { bruto: 0, retencion: 0, liquido: 0 },
  );
  return { anio, mes, tipo: recibidas ? 'recibidas' : 'emitidas', total, totales, boletas };
}

function parsearBoletas(html: string, recibidas: boolean) {
  const a = arrInforme(html);
  const filas = Number(/^[ \t]*(?:var[ \t]+)?CantidadFilas\s*=\s*(\d+)/m.exec(html)?.[1] ?? NaN);
  if (!Number.isFinite(filas)) {
    throw new RespuestaSii('El informe de BHE no declara CantidadFilas: el formato del CGI pudo cambiar.');
  }
  const k = recibidas
    ? { rut: 'rutemisor', dv: 'dvemisor', nombre: 'nombre_emisor' }
    : { rut: 'rutreceptor', dv: 'dvreceptor', nombre: 'nombrereceptor' };
  const out = [];
  for (let i = 1; i <= filas; i++) {
    const folio = montoChileno(a[`nroboleta_${i}`]);
    if (folio === null) continue;
    const estado = (a[`estado_${i}`] ?? '').trim();
    const fechaAnulacion = (a[`fechaanulacion_${i}`] ?? '').trim();
    out.push({
      folio,
      codigoBarras: (a[`codigobarras_${i}`] ?? '').trim(),
      fecha: (a[`fecha_boleta_${i}`] ?? '').trim(),
      contraparteRol: recibidas ? 'emisor' : 'receptor',
      contraparteRut: `${a[`${k.rut}_${i}`] ?? ''}-${a[`${k.dv}_${i}`] ?? ''}`,
      contraparteNombre: (a[`${k.nombre}_${i}`] ?? '').trim(),
      sociedadProfesional: (a[`es_soc_profesional_${i}`] ?? '').trim().toUpperCase() === 'SI',
      honorarioBruto: montoChileno(a[`totalhonorarios_${i}`]) ?? 0,
      retencionReceptor: montoChileno(a[`retencion_receptor_${i}`]) ?? 0,
      totalLiquido: montoChileno(a[`honorariosliquidos_${i}`]) ?? 0,
      anulada: (estado !== '' && estado !== 'N') || fechaAnulacion !== '',
    });
  }
  return out;
}
