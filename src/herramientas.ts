// Registro único de herramientas: lo usan el servidor MCP y la CLI (`consultar`).
// TODAS son de solo lectura. No hay ninguna herramienta que emita, declare, pague ni elimine.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { abrirSesion, verificarSesion } from './auth/login.js';
import { abrirSesionWww2, estadoWww2, leerSesionWww2 } from './auth/www2.js';
import { DIRECTORIO_ESTADO } from './config.js';
import { CookieJar } from './http/cookie-jar.js';
import { SiiSession } from './http/session.js';
import { bheListarMes, bheResumenAnual } from './modulos/bhe.js';
import { parsearPeriodo } from './modulos/comun.js';
import { buscarDte, listarDte } from './modulos/dte.js';
import { f24Detalle, f24Historial, f24Pdf, f24PorFolio, f24PorPeriodo } from './modulos/f24.js';
import { f29Estado, f29Propuesta } from './modulos/f29.js';
import { rcvDetalle, rcvResumen } from './modulos/rcv.js';
import { certificadoCesion, listarCesiones, type RolCesion } from './modulos/rtc.js';

export interface Herramienta {
  nombre: string;
  descripcion: string;
  entrada: z.ZodRawShape;
  ejecutar: (args: Record<string, unknown>) => Promise<unknown>;
}

const periodo = z
  .string()
  .regex(/^\d{4}-?(0[1-9]|1[0-2])$/, 'Período inválido: usa AAAAMM o AAAA-MM (ej. 202610)')
  .describe('Período tributario AAAAMM o AAAA-MM, ej. 202610');
const tipoF24 = z.enum(['F24', 'F24.1']).default('F24').describe('F24 (general) o F24.1 (mutuos, notarios)');
const filtrosF24 = {
  estado: z
    .string()
    .optional()
    .describe('Estado exacto: Vigente, Por Pagar, Pago Rechazado, Rechazado por pago inconcluso, Rechazado pago inconcluso, etc.'),
  texto: z.string().optional().describe('Busca en la descripción: N° de pagaré (ej. CRE-000123-F), RUT o nombre del deudor'),
};
const fechaIsoArg = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida: usa AAAA-MM-DD');
const hoyIso = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });
const haceDias = (n: number) =>
  new Date(Date.now() - n * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });
const filtroCesiones = {
  rol: z
    .enum(['cesionario', 'cedente', 'deudor'])
    .default('cesionario')
    .describe('Rol de la empresa de la sesión: cesionario (adquirió la factura, caso factoring), cedente o deudor'),
  desde: fechaIsoArg.optional().describe('Fecha de cesión desde, AAAA-MM-DD. Por defecto, hace 90 días.'),
  hasta: fechaIsoArg.optional().describe('Fecha de cesión hasta, AAAA-MM-DD. Por defecto, hoy.'),
  rutCedente: z.string().optional().describe('Filtra por RUT del cedente (quien cedió la factura)'),
  rutCesionario: z.string().optional().describe('Filtra por RUT del cesionario'),
};
const filtroCesionesDe = (a: Record<string, unknown>) => ({
  rol: (a['rol'] as RolCesion | undefined) ?? 'cesionario',
  desde: (a['desde'] as string | undefined) ?? haceDias(90),
  hasta: (a['hasta'] as string | undefined) ?? hoyIso(),
  ...(a['rutCedente'] ? { rutCedente: String(a['rutCedente']) } : {}),
  ...(a['rutCesionario'] ? { rutCesionario: String(a['rutCesionario']) } : {}),
});
const filtroDe = (a: Record<string, unknown>) => ({
  ...(a['estado'] ? { estado: String(a['estado']) } : {}),
  ...(a['texto'] ? { texto: String(a['texto']) } : {}),
  ...(a['limite'] ? { limite: Number(a['limite']) } : {}),
});

export const HERRAMIENTAS: Herramienta[] = [
  // --- Sesión ----------------------------------------------------------------------------
  {
    nombre: 'sii_estado_sesion',
    descripcion:
      'Muestra si hay sesión activa en el SII (login clásico para RCV/DTE/BHE/F29 y sesión www2 para F24), con qué RUT y cuándo vence. No inicia sesión: el login se hace en una terminal con `npm run login` y `npm run login:www2`.',
    entrada: {},
    ejecutar: async () => {
      const clasica = await verificarSesion();
      const w = await leerSesionWww2();
      let www2Viva = false;
      if (w) www2Viva = (await estadoWww2(new SiiSession(CookieJar.fromStorageState(w.cookies)))) !== null;
      return {
        clasica,
        www2: w ? { viva: www2Viva, rut: w.userId, guardadaEn: w.guardadaEn, expira: w.expira } : { viva: false },
        directorioSesion: DIRECTORIO_ESTADO,
      };
    },
  },

  // --- F24 -------------------------------------------------------------------------------
  {
    nombre: 'sii_f24_historial',
    descripcion:
      'Lista TODAS las declaraciones de Impuesto de Timbres y Estampillas (F24 o F24.1) de la empresa: folio, descripción, monto total (código 91), estado (Vigente, Por Pagar, Pendiente de pago, etc.) y fecha. Incluye resumen por estado. Requiere sesión www2.',
    entrada: { tipo: tipoF24, ...filtrosF24, limite: z.number().int().positive().default(50).describe('Máximo de filas (más recientes primero). El resumen por estado siempre cubre todo.') },
    ejecutar: async (a) => {
      const { sesion, userId } = await abrirSesionWww2();
      return f24Historial(sesion, userId, a['tipo'] as 'F24' | 'F24.1', filtroDe(a));
    },
  },
  {
    nombre: 'sii_f24_periodo',
    descripcion:
      'Declaraciones F24/F24.1 de un mes específico, con resumen por estado y monto. Filtrable por estado o texto de la descripción. Requiere sesión www2.',
    entrada: { periodo, tipo: tipoF24, ...filtrosF24, limite: z.number().int().positive().optional() },
    ejecutar: async (a) => {
      const p = parsearPeriodo(String(a['periodo']));
      const { sesion, userId } = await abrirSesionWww2();
      return f24PorPeriodo(sesion, userId, a['tipo'] as 'F24' | 'F24.1', p.anio, p.mes, filtroDe(a));
    },
  },
  {
    nombre: 'sii_f24_folio',
    descripcion: 'Busca una declaración F24/F24.1 por su folio. Requiere sesión www2.',
    entrada: { folio: z.number().int().positive(), tipo: tipoF24 },
    ejecutar: async (a) => {
      const { sesion, userId } = await abrirSesionWww2();
      return f24PorFolio(sesion, userId, a['tipo'] as 'F24' | 'F24.1', Number(a['folio']));
    },
  },
  {
    nombre: 'sii_f24_detalle',
    descripcion:
      'Detalle de una declaración F24 (lo que muestra "Ver"): folio, total a pagar (cód. 91), fechas de presentación y vencimiento, descripción y todos los códigos. Usa el `id` que entregan sii_f24_historial / sii_f24_periodo.',
    entrada: {
      id: z.string().min(1).describe('El campo `id` de la declaración'),
      cid: z.string().default('0'),
      tipo: tipoF24,
    },
    ejecutar: async (a) => {
      const { sesion, userId } = await abrirSesionWww2();
      return f24Detalle(sesion, userId, a['tipo'] as 'F24' | 'F24.1', String(a['id']), String(a['cid']));
    },
  },
  {
    nombre: 'sii_f24_pdf',
    descripcion:
      'Descarga el PDF de una declaración F24 (compacto o solemne) a una carpeta local y devuelve la ruta. Solo existe si la declaración tiene "compacto"/"solemne" en accionesDisponibles (normalmente las Vigentes).',
    entrada: {
      id: z.string().min(1).describe('El campo `id` de la declaración'),
      formato: z.enum(['compacto', 'solemne']).default('compacto'),
      carpeta: z.string().optional().describe('Carpeta destino. Por defecto, una carpeta temporal.'),
    },
    ejecutar: async (a) => {
      const { sesion, userId } = await abrirSesionWww2();
      const carpeta = (a['carpeta'] as string | undefined) ?? join(tmpdir(), 'sii-f24');
      return f24Pdf(sesion, userId, String(a['id']), a['formato'] as 'compacto' | 'solemne', carpeta);
    },
  },

  // --- RCV -------------------------------------------------------------------------------
  {
    nombre: 'sii_rcv_resumen',
    descripcion: 'Resumen del Registro de Compras o Ventas de un período, por tipo de documento (cantidad, neto, IVA, total).',
    entrada: { periodo, lado: z.enum(['COMPRA', 'VENTA']) },
    ejecutar: async (a) => {
      const { sesion, rut } = await abrirSesion();
      return rcvResumen(sesion, rut, parsearPeriodo(String(a['periodo'])), a['lado'] as 'COMPRA' | 'VENTA');
    },
  },
  {
    nombre: 'sii_rcv_detalle',
    descripcion:
      'Documentos del RCV de un período y tipo de documento (folio, contraparte, fechas, montos). El tipoDoc sale de sii_rcv_resumen (ej. "33").',
    entrada: {
      periodo,
      lado: z.enum(['COMPRA', 'VENTA']),
      tipoDoc: z.string(),
      limite: z.number().int().positive().optional(),
    },
    ejecutar: async (a) => {
      const { sesion, rut } = await abrirSesion();
      return rcvDetalle(
        sesion,
        rut,
        parsearPeriodo(String(a['periodo'])),
        a['lado'] as 'COMPRA' | 'VENTA',
        String(a['tipoDoc']),
        a['limite'] as number | undefined,
      );
    },
  },

  // --- DTE -------------------------------------------------------------------------------
  {
    nombre: 'sii_dte_listar',
    descripcion:
      'DTE emitidos o recibidos de un período. Sin incluirDetalle trae solo el resumen por tipo (1 llamada). Con incluirDetalle trae documento por documento y totales auditables; se puede filtrar por tipoDoc y contraparteRut.',
    entrada: {
      periodo,
      operacion: z.enum(['EMITIDOS', 'RECIBIDOS']),
      tipoDoc: z.number().int().optional(),
      incluirDetalle: z.boolean().default(false),
      contraparteRut: z.string().optional(),
      limite: z.number().int().positive().optional(),
    },
    ejecutar: async (a) => {
      const { sesion, rut } = await abrirSesion();
      return listarDte(sesion, rut, parsearPeriodo(String(a['periodo'])), a['operacion'] as 'EMITIDOS' | 'RECIBIDOS', {
        ...(a['tipoDoc'] !== undefined ? { tipoDoc: Number(a['tipoDoc']) } : {}),
        incluirDetalle: Boolean(a['incluirDetalle']),
        ...(a['contraparteRut'] ? { contraparteRut: String(a['contraparteRut']) } : {}),
        ...(a['limite'] ? { limite: Number(a['limite']) } : {}),
      });
    },
  },
  {
    nombre: 'sii_dte_buscar',
    descripcion: 'Busca un DTE por tipo y folio dentro de un período.',
    entrada: {
      periodo,
      operacion: z.enum(['EMITIDOS', 'RECIBIDOS']),
      tipoDoc: z.number().int(),
      folio: z.number().int().positive(),
    },
    ejecutar: async (a) => {
      const { sesion, rut } = await abrirSesion();
      return buscarDte(
        sesion,
        rut,
        parsearPeriodo(String(a['periodo'])),
        a['operacion'] as 'EMITIDOS' | 'RECIBIDOS',
        Number(a['tipoDoc']),
        Number(a['folio']),
      );
    },
  },

  // --- Cesiones (RPETC) --------------------------------------------------------------------
  {
    nombre: 'sii_cesion_listar',
    descripcion:
      'Lista las cesiones de facturas anotadas en el Registro Público Electrónico de Transferencia de Créditos (RPETC) en un rango de fechas de cesión: cedente, cesionario, deudor, fecha y monto de cesión, emisor, tipo, folio, fecha y monto del documento. Por defecto rol cesionario y últimos 90 días. Sesión clásica.',
    entrada: { ...filtroCesiones },
    ejecutar: async (a) => {
      const { sesion, rut } = await abrirSesion();
      return listarCesiones(sesion, rut, filtroCesionesDe(a));
    },
  },
  {
    nombre: 'sii_cesion_certificado',
    descripcion:
      'Obtiene el "Certificado de Anotación en el Registro" individual (formulario RTCObtCertif del SII) de una factura por RUT emisor y folio. Ubica la fecha de cesión en el rango (por defecto últimos 90 días; como cesionario y cedente si no se indica rol) y guarda un certificado por cesión en HTML y PDF. Devuelve folio del certificado, sus datos y las rutas. Es una consulta: no anota ni modifica cesiones. Sesión clásica.',
    entrada: {
      rutEmisor: z.string().describe('RUT del emisor de la factura, ej. 78068783-5'),
      folio: z.number().int().positive().describe('Folio de la factura'),
      tipoDocumento: z.string().optional().describe('Texto del tipo, ej. "FACTURA ELECTRONICA", si hay folios repetidos entre tipos'),
      ...filtroCesiones,
      rol: z
        .enum(['cesionario', 'cedente', 'deudor'])
        .optional()
        .describe('Rol de la empresa de la sesión. Si se omite, busca como cesionario y como cedente.'),
      carpeta: z.string().optional().describe('Carpeta destino. Por defecto, una carpeta temporal.'),
      pdf: z.boolean().default(true).describe('Además del HTML, genera PDF con Edge headless'),
    },
    ejecutar: async (a) => {
      const { sesion, rut } = await abrirSesion();
      const { rol: _rol, ...filtro } = filtroCesionesDe(a);
      return certificadoCesion(sesion, rut, {
        ...filtro,
        ...(a['rol'] ? { rol: a['rol'] as RolCesion } : {}),
        rutEmisor: String(a['rutEmisor']),
        folio: Number(a['folio']),
        ...(a['tipoDocumento'] ? { tipoDocumento: String(a['tipoDocumento']) } : {}),
        carpeta: (a['carpeta'] as string | undefined) ?? join(tmpdir(), 'sii-cesiones'),
        pdf: a['pdf'] !== false,
      });
    },
  },

  // --- BHE -------------------------------------------------------------------------------
  {
    nombre: 'sii_bhe_mes',
    descripcion:
      'Boletas de honorarios de un mes: recibidas (las que le emitieron a la empresa, con retención) o emitidas. Incluye totales de bruto, retención y líquido.',
    entrada: {
      anio: z.number().int(),
      mes: z.number().int().min(1).max(12),
      tipo: z.enum(['recibidas', 'emitidas']).default('recibidas'),
    },
    ejecutar: async (a) => {
      const { sesion, rut } = await abrirSesion();
      return bheListarMes(sesion, rut, Number(a['anio']), Number(a['mes']), a['tipo'] === 'recibidas');
    },
  },
  {
    nombre: 'sii_bhe_anual',
    descripcion: 'Resumen anual de boletas de honorarios (recibidas o emitidas), mes a mes.',
    entrada: { anio: z.number().int(), tipo: z.enum(['recibidas', 'emitidas']).default('recibidas') },
    ejecutar: async (a) => {
      const { sesion, rut } = await abrirSesion();
      return bheResumenAnual(sesion, rut, Number(a['anio']), a['tipo'] === 'recibidas');
    },
  },

  // --- F29 -------------------------------------------------------------------------------
  {
    nombre: 'sii_f29_estado',
    descripcion: 'Declaraciones F29 (IVA mensual) presentadas o guardadas del período: estado, folio, fecha y total.',
    entrada: { periodo },
    ejecutar: async (a) => {
      const { sesion, rut } = await abrirSesion();
      return f29Estado(sesion, rut, parsearPeriodo(String(a['periodo'])));
    },
  },
  {
    nombre: 'sii_f29_propuesta',
    descripcion: 'Propuesta de F29 que pre-llena el SII para el período (códigos y valores). Solo lectura.',
    entrada: { periodo },
    ejecutar: async (a) => {
      const { sesion, rut } = await abrirSesion();
      return f29Propuesta(sesion, rut, parsearPeriodo(String(a['periodo'])));
    },
  },
];
