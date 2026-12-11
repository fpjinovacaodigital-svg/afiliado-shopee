import type { IncomingMessage, ServerResponse } from 'http';
import { getCaktoServerConfig } from '../_lib/cakto.js';

export default function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }

  const cfg = getCaktoServerConfig();
  const ready = cfg.transparentEnabled && cfg.configured;

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(
    JSON.stringify({
      transparentReady: ready,
      transparentEnabled: cfg.transparentEnabled,
      configured: cfg.configured,
      missingServerVars: cfg.missing,
      hasWebhookSecret: cfg.hasWebhookSecret,
      priceBrl: 47,
      currency: 'BRL',
    })
  );
}
