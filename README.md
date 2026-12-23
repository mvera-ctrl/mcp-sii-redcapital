# mcp-sii-redcapital

Servidor MCP **de solo consulta** para el SII, pensado para Tesorería. Combina partes de
[albertomarturelo/sii](https://github.com/albertomarturelo/sii) y [crilam/mcp-sii](https://github.com/crilam/mcp-sii)
y agrega la consulta del **F24 (Impuesto de Timbres y Estampillas)**, que ninguno de los dos traía.

No emite, no declara, no paga y no elimina nada. Ninguna herramienta llama a rutas de escritura del SII.

## Herramientas

| Herramienta | Qué hace | Sesión |
|---|---|---|
| `sii_estado_sesion` | Estado de las sesiones y vencimiento | — |
| `sii_f24_historial` | Todas las declaraciones F24 / F24.1: folio, monto (cód. 91), estado, fecha, resumen por estado | www2 |
| `sii_f24_periodo` | Declaraciones F24 de un mes | www2 |
| `sii_f24_folio` | Busca una declaración F24 por folio | www2 |
| `sii_f24_detalle` | Códigos y montos de una declaración ("Ver") | www2 |
| `sii_f24_pdf` | Descarga el PDF compacto o solemne | www2 |
| `sii_rcv_resumen` / `sii_rcv_detalle` | Registro de Compras y Ventas | clásica |
| `sii_dte_listar` / `sii_dte_buscar` | DTE emitidos y recibidos | clásica |
| `sii_bhe_mes` / `sii_bhe_anual` | Boletas de honorarios recibidas o emitidas | clásica |
| `sii_f29_estado` / `sii_f29_propuesta` | F29: declaraciones presentadas y propuesta del SII | clásica |
| `sii_cesion_listar` | Cesiones anotadas en el RPETC en un rango de fechas (rol cesionario, cedente o deudor) | clásica |
| `sii_cesion_certificado` | Certificado de Anotación en el Registro individual (formulario `RTCObtCertif`) de una factura por RUT emisor + folio; guarda HTML y PDF | clásica |

## Las dos sesiones (y por qué el F24 necesita una ventana)

El SII tiene dos plataformas con sesiones distintas:

1. **Clásica** (www4, loa, Mi SII): RCV, DTE, BHE, F29. El login es un POST HTTP; la clave se
   escribe en la terminal y **nunca** se guarda (solo cookies).
2. **www2** (`www2.sii.cl/app/*`): ahí vive el F24. Su login es OAuth con **reCAPTCHA**, que por diseño
   no se puede automatizar. `npm run login:www2` abre una ventana de Edge con un perfil temporal limpio
   en la página real del SII; escribes la clave ahí, el programa guarda las cookies y cierra la ventana.
   **Todas las consultas del F24 son después HTTP directo desde este código** (`src/modulos/f24.ts`);
   el navegador solo se usa para ese login. La sesión www2 dura unos 100 minutos.

Las cookies quedan en `%USERPROFILE%\.sii-redcapital\` (cambiable con `SII_REDCAPITAL_HOME`).
Son credenciales vivas: no compartir esa carpeta.

**Seguro anti-bloqueo:** si el SII rechaza la clave, el RUT queda bloqueado localmente y no se vuelve a
intentar hasta que una persona corre `node dist/cli.js desbloquear <rut>`. Varios intentos fallidos
bloquean la clave en el SII.

## Uso

```powershell
cd C:\Users\Meme\mcp-sii-redcapital
npm install
npm run build

npm run login          # pide RUT de la empresa y clave (oculta)
npm run login:www2     # abre la ventana del SII para el F24
npm run estado

# probar sin Claude:
node dist/cli.js consultar sii_f24_historial '{\"tipo\":\"F24\"}'
node dist/cli.js consultar sii_f24_periodo '{\"periodo\":\"202610\"}'
node dist/cli.js consultar sii_rcv_resumen '{\"periodo\":\"202610\",\"lado\":\"COMPRA\"}'
```

### Conectarlo a Claude Code

```powershell
claude mcp add sii-redcapital -- node C:\Users\Meme\mcp-sii-redcapital\dist\server.js
```

## Contrato del F24 (leído del bundle público de la app, 2026-11-18)

Base: `POST https://www2.sii.cl/app/formulario-24/{rut-dv}/...` sin cuerpo; `204` = sin datos; los datos
vienen en `resultado`; `version` 0 = F24, 1 = F24.1.

- `getHistorialFormularios/{version}`
- `getHistorialPeriodo/{mm}/{aaaa}/{version}`
- `getHistorialFolio/{folio}/{version}`
- `getDatosFormulario/{id}/{cid}` → `resultado.f24` o `resultado.f241` (montos como texto "20.625")
- `getFormularioEnviado/{id}/{compacto|solemne}` → PDF en base64

Fila del historial (observada en vivo 2026-11-18): `id` (identificador para detalle y PDF), `folio`,
`descripcion` (pagaré, deudor, capital, vencimiento), `monto91` (total), `estado`, `codEstado`,
`fechaEmision` ("DD-MM-AAAA HH:MM"), `acciones` (qué habilita el portal), `fechaVencimientoCupon`,
`rectificadas`.

## Contrato de cesiones / RPETC (observado en vivo, 2026-12-23)

Con la sesión clásica:

- `POST https://palena.sii.cl/cgi_rtc/RTC/RTCCertMas.cgi` con `STEP=1`, `RUTQ=<rut sesión>`,
  `TIPOCONSULTA` (0 deudor, 1 cedente, 2 cesionario), `DESDE`/`HASTA` (`DDMMAAAA`), `RUT1` (cedente), `RUT2` (cesionario)
  → tabla de cesiones; cada fila trae `<input name="chk" value="<idCesion>">`.
- `GET https://palena.sii.cl/cgi_rtc/RTC/RTCObtCertif.cgi` con `R1=1`, `rut_emisor`, `dv_emisor`, `tipo_docto`, `folio`
  y `fecha1` (fecha de cesión `AAAA-MM-DD`, sacada de la tabla anterior) → certificado individual con "Folio N°".

Generar el certificado es una consulta: no anota, cede ni revoca cesiones. El PDF se imprime con Edge headless
(`playwright-core`, igual que el login www2).

```powershell
node dist/cli.js consultar sii_cesion_certificado '{\"rutEmisor\":\"78068783-5\",\"folio\":185,\"desde\":\"2026-12-01\"}'
```

## Validado en vivo (2026-11-18, RUT de RedCapital)

Login clásico, login www2, historial F24 (450 declaraciones), período, búsqueda por texto, detalle,
PDF compacto, resumen RCV compras/ventas, DTE recibidos, BHE recibidas y estado F29.

## Créditos y licencia

MIT. Partes portadas de:
- **albertomarturelo/sii**: © 2026 Alberto Marturelo Lorenzo, MIT. Cookie jar, login HTTP, RCV, F29 y el seguro anti-bloqueo.
- **crilam/mcp-sii**: © 2026 Cristóbal Lama, MIT. DTE emitidos y recibidos, y BHE.
