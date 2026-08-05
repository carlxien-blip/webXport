#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { TOOLS, handleTool } from './tools.js';
import { bridge } from './ws-bridge.js';
import { maybeBuildNotice } from './version-notice.js';

await bridge.init();

const server = new Server(
  { name: 'webxport', version: '0.1.0' },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS,
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const content: { type: 'text'; text: string }[] = [];
  let failed = false;
  try {
    const result = await handleTool(name, (args ?? {}) as Record<string, unknown>);
    content.push({ type: 'text', text: JSON.stringify(result, null, 2) });
  } catch (e) {
    content.push({ type: 'text', text: `Error: ${(e as Error).message}` });
    failed = true;
  }

  // 旧扩展版本提醒。附成独立的 text block，不掺进上面的 JSON——工具返回结构
  // 五花八门（数组/对象），塞进去会污染 agent 解析。提醒本身对 agent 可见，
  // 它会转达给用户，而且正好在用户干活的时刻。拿不到版本/网络失败 → 静默跳过。
  const notice = await maybeBuildNotice({
    versions: bridge.listConnections().map((c) => c.version),
    failed,
  });
  if (notice) content.push({ type: 'text', text: notice });

  return failed ? { content, isError: true } : { content };
});

const transport = new StdioServerTransport();
await server.connect(transport);
process.stderr.write(`[webxport-mcp] MCP server ready on stdio (port ${bridge.getPort()})\n`);

const exitOnStdinClose = () => {
  process.stderr.write('[webxport-mcp] stdin closed, exiting\n');
  process.exit(0);
};
process.stdin.on('end', exitOnStdinClose);
process.stdin.on('close', exitOnStdinClose);
