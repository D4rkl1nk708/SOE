import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "path";

const rootDir = path.resolve(import.meta.dirname);

export default defineConfig({
  root: rootDir,
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(rootDir, "client", "src"),
      "@server": path.resolve(rootDir, "server"),
      "@shared": path.resolve(rootDir, "shared"),
    },
  },
  test: {
    globals: true,
    // happy-dom em vez de jsdom: o jsdom 29 traz `html-encoding-sniffer` +
    // `@exodus/bytes` (ESM puro) e, em Node < 22.12, o require() interno estoura
    // ERR_REQUIRE_ESM e os arquivos de teste nem iniciam.
    environment: "happy-dom",
    include: ["tests/**/*.test.{ts,tsx}", "server/**/*.test.{ts,tsx}"],
    // tests/tz assume TZ=America/Sao_Paulo e só rodam em vitest.journeys.config.ts
    // (que força o fuso). Na suíte principal falhavam no runner do CI (UTC).
    exclude: ["**/node_modules/**", "tests/tz/**"],
    // 6.10.0: teto de tempo de cada teste. Os testes que importam o router e o
    // engine de storage em runtime levam ~1,6 s sozinhos e passavam de 5 s
    // (padrão) quando a suíte roda em paralelo, derrubando o CI de forma
    // aleatória: "Test timed out in 5000ms" em experiment69615 e ExtraPages.
    // Não é teste lento de verdade; é contenção de CPU no mesmo processo.
    testTimeout: 20_000,
    hookTimeout: 20_000,
    setupFiles: ["tests/setup.ts"],
    // Metade dos núcleos: com um worker por núcleo, os imports pesados
    // (router, storage, localDb) saturam a CPU e um teste aleatório estoura
    // o timeout por contenção, não por lentidão própria (1719/1720 com o
    // mesmo teste verde isolado). Menos paralelismo, mesma cobertura.
    maxWorkers: "50%",
    // A suíte histórica assume o motor JSON (arquivos database.json).
    // O motor SQLite tem spec dedicado: `npm run test:sqlite`.
    env: {
      SOE_STORAGE: "json",
    },
    server: {
      deps: {
        inline: ["html-encoding-sniffer", "@exodus/bytes"],
      },
    },
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      reportsDirectory: "./coverage",
      include: ["**/*.ts", "**/*.tsx"],
      exclude: [
        "node_modules",
        "dist",
        "scripts/**",
        "**/*.d.ts",
        "**/index.ts",
        "**/router.ts",
        "**/server/_core/**",
        "**/client/src/pages/**/index.tsx",
      ],
    },
  },
});
