import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { executeVimiTool, VIMI_TOOL_DEFINITIONS } from './tool-registry.js';

export async function startMcpServer(): Promise<void> {
  // Protect MCP stdout JSON-RPC channel from any stray dependency console.log calls
  console.log = (...args: unknown[]) => {
    console.error(...args);
  };

  const server = new Server(
    {
      name: 'vimi-living',
      version: '1.0.0',
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: VIMI_TOOL_DEFINITIONS.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      })),
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: rawArgs } = request.params;
    const args =
      rawArgs && typeof rawArgs === 'object' ? (rawArgs as Record<string, unknown>) : {};
    const result = await executeVimiTool(name, args);

    return {
      content: [
        {
          type: 'text',
          text: result.summaryMarkdown,
        },
      ],
      isError: !result.ok,
    };
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
