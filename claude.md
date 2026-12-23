# claude.md — memoria operativa de mcp-sii-redcapital

## 1. Contexto general
- **Qué es:** servidor MCP **de solo consulta** contra el SII para Tesorería de RedCapital (RUT 76400275-K).
- **Tecnologías:** Node ≥ 20, TypeScript 5.9, `@modelcontextprotocol/sdk`, `zod`, `playwright-core` (Edge, solo para el login www2 y para imprimir PDF).
- **Objetivo:** que Claude consulte F24, RCV, DTE, BHE, F29 y cesiones (RPETC) sin que nadie entre al portal, y sin poder emitir, declarar, pagar, ceder ni eliminar nada.

## 2. Decisiones técnicas
- **Solo lectura:** ninguna herramienta llama rutas de escritura del SII. En el RPETC solo se usan `RTCCertMas.cgi` (listar) y `RTCObtCertif.cgi` (certificado). Quedan fuera envío AEC, anotación de cobranza y revocación.
- **Certificado siempre por el formulario individual (`RTCObtCertif.html`):** es el modelo que usa Tesorería (deudor, vigencia y dos tablas etiqueta/valor). Reemplaza al certificado de "Consulta masiva", que tiene otro formato. Como el formulario exige la fecha de cesión, `RTCCertMas.cgi` se usa solo para ubicarla; sigue bastando con RUT emisor + folio.
- **Sin `rol`, el certificado busca como cesionario y como cedente:** RedCapital recibe la cesión del cliente y después cede a la Bolsa de Productos. Se genera un certificado por cada día de cesión encontrado.
- **PDF con Edge headless (playwright-core):** la dependencia ya existía para el login www2, así que no se agregó ninguna nueva. Se guarda también el HTML con `<base href>` para que carguen el logo y el timbre.
- **Rango por defecto 90 días;** `sii_cesion_listar` usa rol cesionario por defecto.
- Descartado: scrapear con el navegador (frágil y lento). El CGI es HTML clásico y acepta la sesión HTTP clásica.

## 3. Flujos y arquitectura
- `src/herramientas.ts`: registro único de herramientas (MCP + CLI `consultar`).
- `src/auth/login.ts`: sesión clásica por HTTP (cookies en `%USERPROFILE%\.sii-redcapital`). Sirve para www4, loa y palena.
- `src/auth/www2.ts`: sesión www2 (F24), login interactivo con reCAPTCHA.
- `src/modulos/*.ts`: un módulo por servicio. `rtc.ts` = cesiones/RPETC.
- **Contrato RPETC (`https://palena.sii.cl/cgi_rtc/RTC/RTCCertMas.cgi`, POST form):**
  - Paso 1: `STEP=1`, `RUTQ=<rut sesión con guion>`, `TIPOCONSULTA` 0 deudor / 1 cedente / 2 cesionario, `DESDE`/`HASTA` `DDMMAAAA`, `RUT1` cedente, `RUT2` cesionario.
  - Respuesta: tabla "Consulta Masiva de Cesiones"; fila = `chk(idCesion)`, cedente, cesionario, deudor, fecha cesión, monto cesión, emisor, tipo doc, folio, fecha emisión, monto documento.
  - **Certificado:** `GET /cgi_rtc/RTC/RTCObtCertif.cgi` con `R1=1`, `rut_emisor`, `dv_emisor`, `tipo_docto` (33 factura, 34 exenta, 46 compra, 43 liquidación), `folio`, `fecha1=<fecha cesión AAAA-MM-DD>`, `clave` y `fecha2` vacíos.
  - Los montos vienen como `FormateDinero('N')` en un script. Los errores llegan como HTTP 200 con un `alert(...)`.
  - El SII solo certifica la cesión **vigente**: si la factura se volvió a ceder, responde "La cesion no se encuentra vigente" para la anterior, y esa tampoco sale en la lista.
  - Validado en vivo el 2026-12-23: folio 124 de 77779696-8 (cedente RedCapital, cesionario Bolsa) → certificado N° 24776320, el mismo número que entregó el portal; folio 185 de 78068783-5 → N° 24779920; y un caso con RedCapital como cesionario.
  - El "N�" del domicilio del cesionario viene así desde el SII (también se ve en el portal); no es un error de decodificación nuestro.

## 4. Errores y soluciones
- **Git no instalado en el equipo:** se instaló con `winget install Git.Git`.
- **Clonar el repo privado desde Claude Code falla ("terminal prompts disabled"):** se arregló con `GIT_TERMINAL_PROMPT=1`, `GCM_INTERACTIVE=always` y `GCM_GITHUB_AUTHMODES=browser`, que fuerzan el login por navegador de Git Credential Manager.
- **La extensión Claude in Chrome bloquea los resultados de JS en palena ("Cookie/query string data"):** el contrato se leyó con `read_page`, con capturas y bajando el JS estático `rtc/RTC/js/cesiones_validaciones.js`.
- **`npm run login` falla en PowerShell ("la ejecución de scripts está deshabilitada"):** la política de ejecución bloquea `npm.ps1`. No se cambió la política: se usa `node dist/cli.js login` o `npm.cmd ...`.
- **JSON con rutas con espacios en `consultar` desde PowerShell 5.1:** las comillas se rompen al pasar el argumento a node. Se resuelve con `--%` (stop-parsing) y `/` en la ruta.
- **Vulnerabilidad crítica en `cross-spawn` 7.0.x** (inyección de comandos en Windows; dependencia indirecta de `@modelcontextprotocol/sdk`): se corrigió con `npm audit fix`, que la subió a 7.1.2 en `package-lock.json`. `npm audit` queda en 0.

- **PDF con la primera página en blanco:** el certificado es una sola tabla que no se corta y no cabía en la hoja carta. Se ajusta la escala según el alto del contenido, y se ocultan los enlaces Imprimir/Cerrar.

## 5. Convenciones y reglas
- Código, nombres y mensajes en español. Funciones en camelCase y archivos por servicio en `src/modulos/`.
- Hosts solo en `src/config.ts` (`HOSTS`).
- Comentarios de 1-2 líneas con el por qué; las fechas, el contrato y la bitácora van en este archivo o en el README.
- Ramas `feature/…`, `fix/…`; PR hacia `main`. El merge lo hace la dueña del repo.

## 6. Pendientes
- Probar `rol: deudor` y los tipos 34, 43 y 46 (solo se validó factura electrónica).
- Riesgo: el SII identifica la cesión por documento + día. Si hay dos el mismo día entrega un solo certificado; la herramienta lo advierte.
- Mejora: el README usa la ruta `C:\Users\Meme\...`; parametrizarla.
- Mejora: `sii_cesion_aec` (descargar el AEC XML).
