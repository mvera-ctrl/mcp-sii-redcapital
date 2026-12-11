# claude.md — memoria operativa de mcp-sii-redcapital

## 1. Contexto general
- **Qué es:** servidor MCP **de solo consulta** contra el SII para Tesorería de RedCapital (RUT 76400275-K).
- **Tecnologías:** Node ≥ 20, TypeScript 5.9, `@modelcontextprotocol/sdk`, `zod`, `playwright-core` (Edge, solo para el login www2 y para imprimir PDF).
- **Objetivo:** que Claude consulte F24, RCV, DTE, BHE, F29 y cesiones (RPETC) sin que nadie entre al portal, y sin poder emitir, declarar, pagar, ceder ni eliminar nada.

## 2. Decisiones técnicas
- **Solo lectura:** ninguna herramienta llama rutas de escritura del SII. En el RPETC solo se usa `RTCCertMas.cgi` (consulta + certificado). Quedan fuera envío AEC, anotación de cobranza y revocación.
- **Certificado de cesión vía "Consulta masiva" (`RTCCertMas.cgi`) y no vía `RTCObtCertif.html`:** el formulario individual exige conocer la fecha de cesión exacta. El flujo masivo busca por rango de fechas y entrega el `idCesion` (`chk`), así que basta con RUT emisor + folio.
- **Paso 2 reenvía los `hidden` que devuelve el SII** en vez de hardcodearlos (`STEP=2`, `TIPOCERT=2`, `TIPOCONSULTA`, `DESDE`, `HASTA`, `RUT1`, `RUT2`), para que siga funcionando si el CGI agrega campos.
- **PDF con Edge headless (playwright-core):** la dependencia ya existía para el login www2, así que no se agregó ninguna nueva. Se guarda también el HTML con `<base href>` para que carguen el logo y el timbre.
- **Rango por defecto 90 días y rol cesionario:** es el caso típico de RedCapital como factoring.
- Descartado: scrapear con el navegador (frágil y lento). El CGI es HTML clásico y acepta la sesión HTTP clásica.

## 3. Flujos y arquitectura
- `src/herramientas.ts`: registro único de herramientas (MCP + CLI `consultar`).
- `src/auth/login.ts`: sesión clásica por HTTP (cookies en `%USERPROFILE%\.sii-redcapital`). Sirve para www4, loa y palena.
- `src/auth/www2.ts`: sesión www2 (F24), login interactivo con reCAPTCHA.
- `src/modulos/*.ts`: un módulo por servicio. `rtc.ts` = cesiones/RPETC.
- **Contrato RPETC (`https://palena.sii.cl/cgi_rtc/RTC/RTCCertMas.cgi`, POST form):**
  - Paso 1: `STEP=1`, `RUTQ=<rut sesión con guion>`, `TIPOCONSULTA` 0 deudor / 1 cedente / 2 cesionario, `DESDE`/`HASTA` `DDMMAAAA`, `RUT1` cedente, `RUT2` cesionario.
  - Respuesta: tabla "Consulta Masiva de Cesiones"; fila = `chk(idCesion)`, cedente, cesionario, deudor, fecha cesión, monto cesión, emisor, tipo doc, folio, fecha emisión, monto documento.
  - Paso 2: hidden del paso 1 + `chk=<idCesion>` (repetible) → "CERTIFICADO DE ANOTACIÓN EN EL REGISTRO", con `Folio N° : <n>` y una tabla de 8 columnas (emisor, tipo, folio, fecha doc, monto doc, fecha inicio, fecha últ. vencim., monto cedido).
  - Observado en vivo el 2026-12-11 con folio 185 de 78068783-5 (cesión del 10-12-2026, $1.428.000) → certificado N° 223810946 (portal).
  - **Validado con el MCP el 2026-12-11:** `sii_cesion_listar` devolvió los folios 183, 184 y 185 del cedente 78068783-5; `sii_cesion_certificado` del folio 185 generó el certificado N° 223811124 (HTML + PDF con logo y timbre). La sesión clásica sirve para palena sin pasos extra.
  - En el certificado, `#pasos` ("Paso 3 de 3") y `#noprint` (Imprimir/Volver/Cerrar) se ocultan en el archivo.
  - El "N�" del domicilio del cesionario viene así desde el SII (también se ve en el portal); no es un error de decodificación nuestro.

## 4. Errores y soluciones
- **Git no instalado en el equipo:** se instaló con `winget install Git.Git`.
- **Clonar el repo privado desde Claude Code falla ("terminal prompts disabled"):** se arregló con `GIT_TERMINAL_PROMPT=1`, `GCM_INTERACTIVE=always` y `GCM_GITHUB_AUTHMODES=browser`, que fuerzan el login por navegador de Git Credential Manager.
- **La extensión Claude in Chrome bloquea los resultados de JS en palena ("Cookie/query string data"):** el contrato se leyó con `read_page`, con capturas y bajando el JS estático `rtc/RTC/js/cesiones_validaciones.js`.
- **`npm run login` falla en PowerShell ("la ejecución de scripts está deshabilitada"):** la política de ejecución bloquea `npm.ps1`. No se cambió la política: se usa `node dist/cli.js login` o `npm.cmd ...`.
- **JSON con rutas con espacios en `consultar` desde PowerShell 5.1:** las comillas se rompen al pasar el argumento a node. Se resuelve con `--%` (stop-parsing) y `/` en la ruta.
- **Vulnerabilidad crítica en `cross-spawn` 7.0.x** (inyección de comandos en Windows; dependencia indirecta de `@modelcontextprotocol/sdk`): se corrigió con `npm audit fix`, que la subió a 7.1.2 en `package-lock.json`. `npm audit` queda en 0.

## 5. Convenciones y reglas
- Código, nombres y mensajes en español. Funciones en camelCase y archivos por servicio en `src/modulos/`.
- Hosts solo en `src/config.ts` (`HOSTS`).
- Comentarios de 1-2 líneas con el por qué; las fechas, el contrato y la bitácora van en este archivo o en el README.
- Ramas `feature/…`, `fix/…`; PR hacia `main`. El merge lo hace la dueña del repo.

## 6. Pendientes
- Probar `rol: cedente` y `rol: deudor` (solo se validó cesionario).
- Riesgo: el certificado lleva folio propio, así que cada llamada genera un certificado nuevo en el SII. Esto no afecta la cesión.
- Mejora: el README usa la ruta `C:\Users\Meme\...`; parametrizarla.
- Mejora: certificado masivo (varios folios en un solo certificado) y `sii_cesion_aec` (descargar el AEC XML).
