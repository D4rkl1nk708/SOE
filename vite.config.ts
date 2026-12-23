import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "path";
import { pipeline } from "node:stream";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { vitePluginManusRuntime } from "vite-plugin-manus-runtime";
import { VitePWA } from "vite-plugin-pwa";
import packageJson from "./package.json";

const questionBankFilename = "soe-question-bank.zip";
const questionBankFile = path.join(import.meta.dirname, questionBankFilename);

function bundledQuestionBank(): Plugin {
  return {
    name: "soe-bundled-question-bank",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (
          req.url?.split("?")[0] !== `/${questionBankFilename}` ||
          (req.method !== "GET" && req.method !== "HEAD")
        ) {
          next();
          return;
        }
        void fs.promises.stat(questionBankFile).then(({ size }) => {
          res.setHeader("Content-Type", "application/zip");
          res.setHeader("Content-Length", size);
          if (req.method === "HEAD") res.end();
          else pipeline(fs.createReadStream(questionBankFile), res, () => {});
        }, next);
      });
    },
    async writeBundle({ dir }) {
      if (dir) {
        await fs.promises.copyFile(
          questionBankFile,
          path.join(dir, questionBankFilename),
        );
      }
    },
  };
}

// Mantém só woff2 do KaTeX: woff/ttf ocupam ~800 KB e nenhum navegador alvo usa.
const katexWoff2Only = (): Plugin => ({
  name: "katex-woff2-only",
  generateBundle(_options, bundle) {
    for (const fileName of Object.keys(bundle)) {
      if (/KaTeX.*\.(woff|ttf)$/i.test(fileName)) delete bundle[fileName];
    }
  },
});

// Separa vendor do app. recharts/pdfjs/katex/xlsx ficam de fora: já saem em chunk próprio.
const manualChunks = (id: string): string | undefined => {
  const m = id
    .replace(/\\/g, "/")
    .match(/\/node_modules\/((?:@[^/]+\/)?[^/]+)\//);
  if (!m) return undefined;
  const dep = m[1];
  if (dep === "react" || dep === "react-dom" || dep === "scheduler")
    return "react";
  if (
    dep.startsWith("@trpc/") ||
    dep === "@tanstack/react-query" ||
    dep === "superjson"
  )
    return "trpc";
  if (
    dep.startsWith("@radix-ui/") ||
    dep === "cmdk" ||
    dep === "vaul" ||
    dep === "sonner"
  )
    return "radix";
  if (dep === "framer-motion" || dep === "motion-dom" || dep === "motion-utils")
    return "motion";
  if (
    dep === "zod" ||
    dep === "date-fns" ||
    dep === "clsx" ||
    dep === "tailwind-merge" ||
    dep === "class-variance-authority"
  )
    return "libs";
  return undefined;
};

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const hasQuestionBank = fs
    .statSync(questionBankFile, {
      throwIfNoEntry: false,
    })
    ?.isFile();
  const plugins = [
    react(),
    tailwindcss(),
    ...(hasQuestionBank ? [bundledQuestionBank()] : []),
    // só em dev: em produção o runtime injeta ~300 KB inline no index.html
    ...(mode === "development" ? [vitePluginManusRuntime()] : []),
    VitePWA({
      registerType: "autoUpdate",
      manifest: {
        name: "SOE",
        short_name: "SOE",
        description: "Sistema de organização de estudos para concursos.",
        theme_color: "#0066CC",
        background_color: "#f5f5f7",
        display: "standalone",
        start_url: "/",
        icons: [
          {
            src: "/icons/icon-192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "/icons/icon-512.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "/icons/maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,png,svg,ico,json}"],
        // Fica no precache offline só o que o app precisa para abrir: shell, CSS,
        // woff2 e os chunks das rotas. Chunks pesados e raros (xlsx, pdf, gráfico)
        // passam a runtime cache: baixam na primeira vez que a tela é usada.
        globIgnores: [
          "**/*.woff",
          "**/*.ttf",
          "**/xlsx-*.js",
          "**/pdf-*.js",
          "**/BarChart-*.js",
        ],
        runtimeCaching: [
          {
            urlPattern: /\/assets\/(?:xlsx|pdf|BarChart)-[^/]+\.js$/,
            handler: "CacheFirst",
            options: {
              cacheName: "soe-chunks-pesados",
              expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 60 },
            },
          },
        ],
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024, // 10 MiB
      },
    }),
    katexWoff2Only(),
  ];
  return {
    plugins,
    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "client", "src"),
        "@shared": path.resolve(import.meta.dirname, "shared"),
      },
    },
    envDir: path.resolve(import.meta.dirname),
    root: path.resolve(import.meta.dirname, "client"),
    publicDir: path.resolve(import.meta.dirname, "client", "public"),
    build: {
      outDir: path.resolve(import.meta.dirname, "dist/public"),
      emptyOutDir: true,
      rollupOptions: {
        output: {
          manualChunks,
        },
      },
    },
    define: {
      __APP_VERSION__: JSON.stringify(packageJson.version),
      __QUESTION_BANK_PACKAGE_URL__: JSON.stringify(
        hasQuestionBank ? `/${questionBankFilename}` : "",
      ),
      "import.meta.env.VITE_SUPABASE_URL": JSON.stringify(
        env.VITE_SUPABASE_URL || process.env.VITE_SUPABASE_URL || "",
      ),
      "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify(
        env.VITE_SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || "",
      ),
    },
    server: {
      host: true,
      allowedHosts: [
        ".manuspre.computer",
        ".manus.computer",
        ".manus-asia.computer",
        ".manuscomputer.ai",
        ".manusvm.computer",
        "localhost",
        "127.0.0.1",
      ],
      fs: {
        strict: true,
        deny: ["**/.*"],
      },
    },
  };
});
