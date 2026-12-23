# SOE — Sistema de Organização de Estudos

[Catálogo técnico e contexto para novas sessões de IA](AI.md)

Plataforma de estudos para concursos baseada no método 25/50 dias + testes
aleatórios: agenda revisões pela curva do esquecimento, acompanha acertos/erros
por disciplina e tópico e tem um Mentor de IA (chave do próprio usuário).
Os dados ficam no aparelho — sem nuvem. Roda no desktop (Electron, Windows/
Linux), no Android (Capacitor, offline) e como web/PWA a partir do `dist`.

## Rodar

Requisitos: Node.js >= 22.12 (ver `.nvmrc`; versões anteriores quebram parte
dos testes) e npm >= 10 — é o único gerenciador/lockfile do projeto.

```bash
npm ci                  # instala exatamente o package-lock.json
npm run dev             # servidor em http://127.0.0.1:3000
npm run desktop:dev     # janela do Electron (sobe o dev junto)
```

O servidor escuta em `127.0.0.1`. Para sincronizar com o celular na mesma
rede, suba com `HOST=0.0.0.0`; o acesso remoto exige o token de sync
(header `X-SOE-Token`).

## Testar

```bash
npm run check    # tsc --noEmit (app + testes)
npm run lint     # eslint
npm run test     # vitest (happy-dom)
npm run build    # build de produção
```

## Arquitetura

- `client/src` — React + Vite. No Android/web sem servidor, a persistência é
  IndexedDB local; a chave de IA do Mentor fica no `localStorage` do aparelho
  (Gemini, OpenAI ou Claude, configurada em Mentor IA / Perfil).
- `server` — Express + tRPC; serve o cliente e a API local/sync.
- `shared` — regras puras compartilhadas entre cliente e servidor (agenda de
  revisões, retenção, política do Mentor etc.), testadas isoladamente.
- `electron` — janela desktop e a janela dedicada do Browser (IPC).
- `android` — app Capacitor; sincroniza com o PC por export/import `.json`
  ou pela rede local (QR Code).

Persistência no desktop/servidor, atrás da mesma API: SQLite (`node:sqlite`,
sem dependência nativa; padrão no Electron) em `DATA_DIR/soe.sqlite`, com
fallback JSON legado em `DATA_DIR/database.json` quando `node:sqlite` não
existe ou com `SOE_STORAGE=json` (`SOE_STORAGE=sqlite|json` força o motor).
Na primeira execução com SQLite o `database.json` é importado e o original
fica como `database.json.migrated-<timestamp>`; arquivo corrompido é
preservado como `.corrupt-<timestamp>` e o app falha — nunca sobrescreve.

Export/import: `Dashboard > Exportar Dados` gera um `.json`; importar
sobrescreve os dados do aparelho de destino.

## Release

Artefatos em `./release/`. `build:clean` não apaga um `data/database.json`
existente; para zerar de propósito: `node scripts/seed-clean.cjs --force`.

```bash
npm run build:clean            # build sem dados de exemplo
npm run desktop:build:linux    # .AppImage
npm run desktop:build:win      # instalador NSIS (.exe)
npm run android:apk            # APK debug: android/app/build/outputs/apk/debug/app-debug.apk
```

APK de release exige a keystore privada (`android/keystore.properties`, não
versionado — ver `keystore.properties.example`). Histórico de versões em
[CHANGELOG.md](CHANGELOG.md); binários publicados em
https://github.com/D4rkl1nk708/SOE/releases
