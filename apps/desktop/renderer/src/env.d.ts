/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>
  export default component
}

/** Electron webview 标签（仅 hub 页使用）。 */
declare namespace JSX {
  interface IntrinsicElements {
    webview: Record<string, unknown>
  }
}
