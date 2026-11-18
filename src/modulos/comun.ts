import { ErrorValidacion } from '../errors.js';

export interface Periodo {
  anio: number;
  mes: number;
  /** `AAAAMM` */
  compacto: string;
  /** `AAAA-MM` */
  conGuion: string;
}

/** Acepta `202610`, `2026-10` o `10/2026`. */
export function parsearPeriodo(entrada: string): Periodo {
  const t = entrada.trim();
  let anio: number;
  let mes: number;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})-?(\d{2})$/.exec(t))) {
    anio = Number(m[1]);
    mes = Number(m[2]);
  } else if ((m = /^(\d{1,2})\/(\d{4})$/.exec(t))) {
    mes = Number(m[1]);
    anio = Number(m[2]);
  } else {
    throw new ErrorValidacion(`Período inválido: "${entrada}". Usa AAAAMM o AAAA-MM (ej. 202610).`);
  }
  if (mes < 1 || mes > 12 || anio < 2000 || anio > 2100) {
    throw new ErrorValidacion(`Período fuera de rango: "${entrada}".`);
  }
  const mm = String(mes).padStart(2, '0');
  return { anio, mes, compacto: `${anio}${mm}`, conGuion: `${anio}-${mm}` };
}

export const esObjeto = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const aTexto = (v: unknown): string | null =>
  v === null || v === undefined || v === '' ? null : String(v).trim();

export const aNumero = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
};

/** Primer campo presente entre varios alias (el SII cambia nombres entre versiones). */
export function alias(fila: Record<string, unknown>, claves: readonly string[]): unknown {
  for (const k of claves) {
    const v = fila[k];
    if (v !== undefined && v !== null) return v;
  }
  return undefined;
}

/** Montos chilenos en HTML: "1.234.567" o "-1.234". Conserva el signo. */
export function montoChileno(texto: string | undefined | null): number | null {
  if (!texto) return null;
  const negativo = texto.trim().startsWith('-');
  const digitos = texto.replace(/[^\d]/g, '');
  if (!digitos) return null;
  const n = parseInt(digitos, 10);
  return negativo ? -n : n;
}

/** `DD/MM/AAAA[ HH:MM:SS]` o `DD-MM-AAAA[ HH:MM]` → `AAAA-MM-DD[ HH:MM...]`. Si no calza, devuelve el texto tal cual. */
export function fechaIso(v: unknown): string | null {
  const s = aTexto(v);
  if (!s) return null;
  const [fecha, hora] = s.split(' ', 2);
  const p = (fecha ?? '').split(/[/-]/);
  if (p[0]?.length === 4) return s; // ya viene AAAA-MM-DD
  if (p.length !== 3 || !p.every((x) => /^\d+$/.test(x))) return s;
  const iso = `${p[2]!.padStart(4, '0')}-${p[1]!.padStart(2, '0')}-${p[0]!.padStart(2, '0')}`;
  return hora ? `${iso} ${hora.trim()}` : iso;
}

const ENTIDADES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú',
  ntilde: 'ñ', Ntilde: 'Ñ', uuml: 'ü', Uuml: 'Ü', ordm: 'º', ordf: 'ª', deg: '°',
};

export function decodificarEntidades(t: string): string {
  if (!t.includes('&')) return t;
  return t.replace(/&(#\d+|#[xX][0-9a-fA-F]+|\w+);/g, (ent, cuerpo: string) => {
    if (cuerpo.startsWith('#')) {
      const n = /^#[xX]/.test(cuerpo) ? parseInt(cuerpo.slice(2), 16) : parseInt(cuerpo.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : ent;
    }
    return ENTIDADES[cuerpo] ?? ent;
  });
}
