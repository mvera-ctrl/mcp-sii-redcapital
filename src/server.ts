#!/usr/bin/env node
// Servidor MCP (stdio). Solo consultas. El login NUNCA pasa por aquí: la clave se escribe en una
// terminal (`npm run login`) o en la ventana del SII (`npm run login:www2`), jamás en el chat.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ErrorSii } from './errors.js';
import { HERRAMIENTAS } from './herramientas.js';

const server = new McpServer({ name: 'sii-redcapital', version: '0.1.0' });

for (const h of HERRAMIENTAS) {
  server.registerTool(
    h.nombre,
    { description: h.descripcion, inputSchema: h.entrada, annotations: { readOnlyHint: true, openWorldHint: true } },
    async (args: Record<string, unknown>) => {
      try {
        const res = await h.ejecutar(args ?? {});
        return { content: [{ type: 'text' as const, text: JSON.stringify(res, null, 2) }] };
      } catch (e) {
        const codigo = e instanceof ErrorSii ? e.codigo : 'ERROR';
        const mensaje = e instanceof Error ? e.message : String(e);
        return { isError: true, content: [{ type: 'text' as const, text: `[${codigo}] ${mensaje}` }] };
      }
    },
  );
}

await server.connect(new StdioServerTransport());
