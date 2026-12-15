import os from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';

interface VercelResponse extends ServerResponse {
  status(code: number): VercelResponse;
  json(body: unknown): void;
}

export default function handler(_req: IncomingMessage, res: VercelResponse): void {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    status: 'healthy',
    gateway: 'OmniLoop-MCP',
    version: '2.0.0',
    protocolVersion: '2024-11-05',
    runtime: {
      node: process.version,
      platform: os.platform(),
      arch: os.arch(),
      uptimeSeconds: Math.round(process.uptime())
    },
    capabilities: {
      tools: true,
      resources: true,
      prompts: true,
      circuitBreakers: true,
      tamperEvidentAudit: true
    },
    timestamp: new Date().toISOString()
  });
}
