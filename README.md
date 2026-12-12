# Afiliado Shopee — Projeto Pronto para Lovable (React + Vite + TypeScript)

## Como conectar ao Lovable em 3 passos

1. **Faça login no GitHub CLI** (apenas na primeira vez):
   ```powershell
   gh auth login
   ```
2. **Crie o repositório no GitHub e envie este projeto**:
   ```powershell
   cd C:\Users\sewel\.gemini\antigravity\scratch\afiliado-shopee-lovable
   gh repo create afiliado-shopee --public --source=. --push
   ```
3. **Importe no Lovable**:
   - Acesse [lovable.dev](https://lovable.dev)
   - Clique em **Import from GitHub** (ou conecte sua conta GitHub em **Settings → GitHub**)
   - Selecione o repositório **`afiliado-shopee`**
   - Pronto! O Lovable sincroniza automaticamente com seu código, imagens, prints e vídeo em `public/assets/`.

## Configurar link de checkout real
Edite `SITE_CONFIG.CHECKOUT_URL` em `src/initInteractions.ts` com seu link da Kiwify, Hotmart, Kirvano ou Cakto.
