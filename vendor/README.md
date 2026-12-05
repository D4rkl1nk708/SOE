# vendor/

Dependências empacotadas no próprio repositório, fora do npm.

## `xlsx-0.20.3.tgz`

| Item    | Valor                                                                        |
| ------- | ---------------------------------------------------------------------------- |
| Pacote  | `xlsx@0.20.3` (SheetJS Community Edition)                                    |
| Origem  | `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` (distribuição oficial) |
| Tamanho | 2.409.319 bytes                                                              |
| SHA-256 | `8dc73fc3b00203e72d176e85b50938627c7b086e607c682e8d3c22c02bb99fe8`           |
| Uso     | `package.json` → `"xlsx": "file:vendor/xlsx-0.20.3.tgz"`                     |

**Por que vendorizado:** a SheetJS não publica as versões novas no npm (0.18.5 é a
última do registry, com duas vulnerabilidades high). O `ci.yml` e o `release.yml`
usam `npm ci`, então depender de `cdn.sheetjs.com` no install deixaria o build
refém de um host externo. Com o tarball no repo, o install é reproduzível e
offline; o custo é 2,4 MB no git.

**Limite conhecido:** o `npm audit` não enxerga dependência `file:`, então este
pacote deixa de ser monitorado automaticamente. A conferência é manual: comparar
o SHA-256 acima com o do tarball baixado do CDN antes de atualizar.

**Como atualizar:** baixar o tarball novo do CDN oficial, rodar `sha256sum`,
atualizar esta tabela e o caminho em `package.json`, e rodar
`npm run test` (o teste `tests/xlsxParity.test.ts` compara a saída com a
referência gerada na 0.18.5).
