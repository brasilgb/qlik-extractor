import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// `globals` está desligado no vite.config.ts (os testes importam `afterEach`
// explicitamente de "vitest"), então o auto-cleanup do Testing Library — que
// depende de um `afterEach` global — nunca dispara sozinho. Sem isso, o DOM
// de um teste vaza para o próximo sempre que mais de um teste no mesmo
// arquivo faz render().
afterEach(() => {
  cleanup();
});

// jsdom não implementa matchMedia — precisamos disso porque o hook
// use-mobile.ts do shadcn/ui (usado pela Sidebar) e o sonner (Toaster) chamam
// window.matchMedia no mount.
if (typeof window !== "undefined" && !window.matchMedia) {
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false
  }) as unknown as MediaQueryList;
}
