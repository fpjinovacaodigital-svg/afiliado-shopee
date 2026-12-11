import type { IncomingMessage, ServerResponse } from 'http';
import { getCaktoServerConfig, getLiveOfferAndFeesSnapshot } from '../_lib/cakto.js';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }

  const cfg = getCaktoServerConfig();
  const ready = cfg.transparentEnabled && cfg.configured;
  const snapshot = await getLiveOfferAndFeesSnapshot();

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
      priceBrl: snapshot.priceBrl,
      priceCents: snapshot.priceCents,
      currency: 'BRL',
      offerName: snapshot.offerName,
      maxInstallments: snapshot.maxInstallments,
      minPartCents: snapshot.minPartCents,
      buyerServiceFeeCents: snapshot.buyerServiceFeeCents,
      buyerServiceFeeLabel: snapshot.buyerServiceFeeLabel,
      ratesAvailable: snapshot.ratesAvailable,
      installmentOptions: snapshot.installmentOptions,
      smartInstallment: snapshot.smartInstallment,
      acceptedMethods: snapshot.acceptedMethods,
      diagnostics: snapshot.diagnostics,
    })
  );
}
