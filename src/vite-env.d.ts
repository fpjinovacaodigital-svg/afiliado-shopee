/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_META_PIXEL_ID?: string;
  readonly VITE_CAKTO_CHECKOUT_URL?: string;
  readonly VITE_CAKTO_TRANSPARENT_ENABLED?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
