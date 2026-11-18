// RUT chileno con validación módulo 11. Portado de albertomarturelo/sii (MIT).
import { ErrorValidacion } from './errors.js';

function calcularDv(cuerpo: number): string {
  let suma = 0;
  let multiplicador = 2;
  let n = cuerpo;
  while (n > 0) {
    suma += (n % 10) * multiplicador;
    n = Math.floor(n / 10);
    multiplicador = multiplicador === 7 ? 2 : multiplicador + 1;
  }
  const r = 11 - (suma % 11);
  if (r === 11) return '0';
  if (r === 10) return 'K';
  return String(r);
}

export class Rut {
  private constructor(
    readonly cuerpo: number,
    readonly dv: string,
  ) {}

  /** Acepta "76.123.456-7", "76123456-7" o "761234567". Lanza si el DV no cuadra. */
  static parse(entrada: string): Rut {
    const limpio = entrada.replace(/[.\s-]/g, '').toUpperCase();
    if (limpio.length < 2) throw new ErrorValidacion(`RUT inválido: "${entrada}"`);
    const dv = limpio.slice(-1);
    const cuerpoStr = limpio.slice(0, -1);
    if (!/^\d+$/.test(cuerpoStr) || !/^[0-9K]$/.test(dv)) {
      throw new ErrorValidacion(`RUT inválido: "${entrada}"`);
    }
    const cuerpo = Number(cuerpoStr);
    const esperado = calcularDv(cuerpo);
    if (esperado !== dv) {
      throw new ErrorValidacion(`RUT con DV inválido: "${entrada}" (debería ser -${esperado})`);
    }
    return new Rut(cuerpo, dv);
  }

  static tryParse(entrada: string): Rut | null {
    try {
      return Rut.parse(entrada);
    } catch {
      return null;
    }
  }

  /** `76123456-7` */
  get canonico(): string {
    return `${this.cuerpo}-${this.dv}`;
  }

  /** `76.123.456-7` */
  get formateado(): string {
    return `${String(this.cuerpo).replace(/\B(?=(\d{3})+(?!\d))/g, '.')}-${this.dv}`;
  }

  toString(): string {
    return this.canonico;
  }
}
