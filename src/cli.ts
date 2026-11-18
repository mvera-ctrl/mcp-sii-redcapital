#!/usr/bin/env node
// CLI para lo que NO debe pasar por el chat (login) y para probar las herramientas sin Claude.
//   node dist/cli.js login [rut]          login clásico (pide la clave oculta en la terminal)
//   node dist/cli.js login-www2           abre la ventana del SII para la sesión www2 (F24)
//   node dist/cli.js estado               estado de ambas sesiones
//   node dist/cli.js logout               cierra sesión y borra cookies locales
//   node dist/cli.js desbloquear <rut>    libera el seguro anti-bloqueo tras un rechazo de clave
//   node dist/cli.js consultar <herramienta> ['{"json":"args"}']
//   node dist/cli.js herramientas         lista las herramientas
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { cerrarSesion, iniciarSesion } from './auth/login.js';
import { liberarBloqueo } from './auth/store.js';
import { borrarSesionWww2, loginWww2Interactivo } from './auth/www2.js';
import { ErrorSii } from './errors.js';
import { HERRAMIENTAS } from './herramientas.js';
import { Rut } from './rut.js';

function preguntar(texto: string, oculto = false): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (oculto) {
      // Silencia el eco de lo que se escribe (la clave no aparece en pantalla).
      (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
        if (s.includes(texto)) process.stdout.write(texto);
      };
    }
    rl.question(texto, (r) => {
      rl.close();
      if (oculto) process.stdout.write('\n');
      resolve(r.trim());
    });
  });
}

async function main(): Promise<void> {
  const [cmd, ...resto] = process.argv.slice(2);
  switch (cmd) {
    case 'login': {
      const rut = resto[0] ?? process.env['SII_RUT'] ?? (await preguntar('RUT de la empresa (ej. 76.123.456-7): '));
      Rut.parse(rut);
      const clave = await preguntar('Clave tributaria (no se muestra): ', true);
      if (!clave) throw new Error('Clave vacía.');
      const r = await iniciarSesion(rut, clave);
      console.log(`Sesión iniciada: ${r.rut}${r.razonSocial ? ` (${r.razonSocial})` : ''}. Solo se guardaron cookies.`);
      break;
    }
    case 'login-www2': {
      const s = await loginWww2Interactivo((m) => console.log(m));
      console.log(`Sesión www2 lista para ${s.userId}.${s.expira ? ` Vence: ${new Date(s.expira).toLocaleString('es-CL')}.` : ''}`);
      break;
    }
    case 'logout': {
      const habia = await cerrarSesion();
      await borrarSesionWww2();
      console.log(habia ? 'Sesión cerrada y cookies borradas.' : 'No había sesión clásica; cookies www2 borradas.');
      break;
    }
    case 'desbloquear': {
      const rut = Rut.parse(resto[0] ?? '').canonico;
      console.log((await liberarBloqueo(rut)) ? `Bloqueo liberado para ${rut}.` : `No había bloqueo para ${rut}.`);
      break;
    }
    case 'estado':
      await correr('sii_estado_sesion', '{}');
      break;
    case 'consultar':
      await correr(resto[0] ?? '', resto[1] ?? '{}');
      break;
    case 'herramientas':
      for (const h of HERRAMIENTAS) console.log(`${h.nombre}\n  ${h.descripcion}\n`);
      break;
    default:
      console.log('Comandos: login [rut] | login-www2 | estado | logout | desbloquear <rut> | consultar <herramienta> [json] | herramientas');
      process.exitCode = 1;
  }
}

async function correr(nombre: string, json: string): Promise<void> {
  const h = HERRAMIENTAS.find((x) => x.nombre === nombre);
  if (!h) throw new Error(`Herramienta desconocida: "${nombre}". Usa \`herramientas\` para ver la lista.`);
  const args = z.object(h.entrada).parse(JSON.parse(json));
  console.log(JSON.stringify(await h.ejecutar(args), null, 2));
}

main().catch((e: unknown) => {
  const codigo = e instanceof ErrorSii ? `[${e.codigo}] ` : '';
  console.error(`${codigo}${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
