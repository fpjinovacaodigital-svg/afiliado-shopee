# Shopee Curso

Página de vendas e checkout transparente **Shopee Curso** (produtor: **FPJ Inovação Digital**), publicada na **Vercel** com integração direta à API oficial da **Cakto** (`https://api.cakto.com.br/public_api/`) e rastreamento via **Meta Pixel (`1562187709080380`)**.

> **Aviso de independência:** Página independente de educação para afiliados. Não somos a Shopee e este curso não é oficial nem endossado pela Shopee.

## Arquitetura

- **Frontend estático otimizado para mobile:** Vite + TypeScript + HTML pré-renderizado (`index.html`), carregamento sob demanda da VSL (`public/assets/video-vsl.mp4`) e do modal de checkout (`src/checkoutModal.ts`).
- **Backend serverless (Vercel Functions):**
  - `GET /api/cakto/config` — status do checkout transparente, oferta ativa de R$ 47, parcelas reais permitidas e métodos elegíveis.
  - `POST /api/cakto/pix` — cobrança direta via Pix à vista com QR Code, copia e cola e expiração.
  - `POST /api/cakto/card` — cobrança no cartão de crédito parcelado (parcelas reais da oferta) e Parcelamento Inteligente (`smart_installment`) quando elegível.
  - `POST /api/cakto/multipayment` — cobrança dividida em Dois Cartões ou Cartão + Pix conforme contrato oficial `multipayment` da Cakto.
  - `GET /api/cakto/order-status` — consulta do status do pedido principal e partes sem recarregar a página.
  - `POST /api/cakto/webhook` — recebimento seguro de eventos Cakto com validação HMAC-SHA256 (`X-Cakto-Signature`), janela de 5 minutos e deduplicação.

## Variáveis de Ambiente na Vercel

Consulte [`.env.example`](./.env.example) para a lista de nomes de variáveis (nunca versione arquivos `.env` nem coloque segredos em variáveis `VITE_`):

- **Servidor:** `CAKTO_CLIENT_ID`, `CAKTO_CLIENT_SECRET`, `CAKTO_OFFER_ID`, `CAKTO_WEBHOOK_SECRET`, `CAKTO_TRANSPARENT_ENABLED`
- **Públicas (navegador):** `VITE_CAKTO_SDK_CLIENT_ID`, `VITE_CAKTO_CHECKOUT_URL`, `VITE_META_PIXEL_ID`

## Desenvolvimento e Deploy

```bash
npm install
npx tsc --noEmit
npm run build
```

O deploy em produção ocorre automaticamente pela **Vercel** conectada ao repositório GitHub da **FPJ Inovação Digital** (`branch: main`).

## Suporte

- E-mail: `fpj.inovacaodigital@gmail.com`
