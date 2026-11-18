// Persistencia local: SOLO cookies de sesión y metadatos. La clave nunca se escribe a disco.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DIRECTORIO_ESTADO } from '../config.js';
import type { SerializedCookie } from '../http/cookie-jar.js';

export interface SesionGuardada {
  /** RUT con el que se inició sesión (canónico). */
  rut: string;
  razonSocial: string | null;
  cookies: { cookies: SerializedCookie[] };
  guardadaEn: string;
}

export interface BloqueoLogin {
  rut: string;
  en: string;
  codigoSii: string | null;
  mensaje: string;
}

const ARCHIVO_SESION = 'sesion.json';
const ARCHIVO_BLOQUEOS = 'bloqueos-login.json';

async function leer<T>(nombre: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(join(DIRECTORIO_ESTADO, nombre), 'utf8')) as T;
  } catch {
    return null;
  }
}

async function escribir(nombre: string, valor: unknown): Promise<void> {
  await mkdir(DIRECTORIO_ESTADO, { recursive: true, mode: 0o700 });
  await writeFile(join(DIRECTORIO_ESTADO, nombre), JSON.stringify(valor, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
}

export const leerSesion = (): Promise<SesionGuardada | null> => leer<SesionGuardada>(ARCHIVO_SESION);
export const guardarSesion = (s: SesionGuardada): Promise<void> => escribir(ARCHIVO_SESION, s);
export async function borrarSesion(): Promise<void> {
  await rm(join(DIRECTORIO_ESTADO, ARCHIVO_SESION), { force: true });
}

// --- Seguro anti-bloqueo (idea de albertomarturelo/sii, ADR-028) ----------------------------
// Si el SII rechaza una clave, se anota el RUT. Mientras esté anotado, no se intenta otro login
// automático con ese RUT: varios intentos fallidos bloquean la cuenta en el SII.

export async function listarBloqueos(): Promise<BloqueoLogin[]> {
  return (await leer<BloqueoLogin[]>(ARCHIVO_BLOQUEOS)) ?? [];
}

export async function bloqueoDe(rut: string): Promise<BloqueoLogin | null> {
  return (await listarBloqueos()).find((b) => b.rut === rut) ?? null;
}

export async function anotarBloqueo(b: BloqueoLogin): Promise<void> {
  const resto = (await listarBloqueos()).filter((x) => x.rut !== b.rut);
  await escribir(ARCHIVO_BLOQUEOS, [...resto, b]);
}

export async function liberarBloqueo(rut: string): Promise<boolean> {
  const todos = await listarBloqueos();
  const resto = todos.filter((x) => x.rut !== rut);
  if (resto.length === todos.length) return false;
  await escribir(ARCHIVO_BLOQUEOS, resto);
  return true;
}
