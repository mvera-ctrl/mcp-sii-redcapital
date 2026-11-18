// Errores tipados. Cada uno lleva un `codigo` estable para que el MCP lo reporte sin ambigüedad.

export class ErrorSii extends Error {
  constructor(
    message: string,
    readonly codigo: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ErrorValidacion extends ErrorSii {
  constructor(message: string) {
    super(message, 'VALIDACION');
  }
}

/** No hay sesión guardada: hay que correr `npm run login` en una terminal. */
export class SinSesion extends ErrorSii {
  constructor(
    message = 'No hay sesión del SII. Corre `npm run login` en una terminal (la clave se escribe ahí, nunca en el chat).',
  ) {
    super(message, 'SIN_SESION');
  }
}

/** La sesión guardada ya no sirve (el SII rebotó al login). */
export class SesionExpirada extends ErrorSii {
  constructor(
    message = 'La sesión del SII expiró. Corre `npm run login` de nuevo en una terminal.',
  ) {
    super(message, 'SESION_EXPIRADA');
  }
}

/** El SII rechazó el login. NUNCA se reintenta: varios intentos fallidos bloquean la clave. */
export class LoginRechazado extends ErrorSii {
  constructor(
    message: string,
    readonly codigoSii: string | null,
  ) {
    super(message, 'LOGIN_RECHAZADO');
  }
}

/** Login bloqueado localmente tras un rechazo, hasta que una persona lo libere. */
export class LoginBloqueado extends ErrorSii {
  constructor(message: string) {
    super(message, 'LOGIN_BLOQUEADO');
  }
}

/** El SII mandó a la sala de espera (alta carga). */
export class SalaDeEspera extends ErrorSii {
  constructor() {
    super(
      'El SII está mandando el ingreso a su sala de espera (alta carga). Intenta más tarde; no se reintenta automáticamente.',
      'SALA_DE_ESPERA',
    );
  }
}

/** El SII cortó por volumen de consultas. Hay que esperar, no reintentar. */
export class LimiteSii extends ErrorSii {
  constructor() {
    super(
      'El SII cortó las consultas por volumen (su error 429). Hay que ESPERAR unos minutos; reintentar de inmediato mantiene el corte.',
      'LIMITE_SII',
    );
  }
}

/** El SII respondió con un error de negocio o con un formato inesperado. */
export class RespuestaSii extends ErrorSii {
  constructor(message: string) {
    super(message, 'RESPUESTA_SII');
  }
}

export class ErrorRed extends ErrorSii {
  constructor(message: string) {
    super(message, 'ERROR_RED');
  }
}
