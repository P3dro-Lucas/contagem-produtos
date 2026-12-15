# Contagem de Produtos – Almoxarifado e Contagem da Rua

Ferramenta web para contagem de produtos (celular/tablet), publicada no **GitHub Pages**.

## Locais de contagem

- **Almoxarifado**
- **Contagem da Rua**

## Fluxo de uso

1. Cada pessoa entra com **nome** e **cadastro**.
2. Escolhe o **local** (Almoxarifado ou Contagem da Rua).
3. Conta os produtos (código, busca, scanner, sem código…).
4. **Finalizar contagem** → grava na **aba da pessoa** no Google Sheets
   (só aquele local; se já tiver contado o outro local, ele é preservado).
5. Quando **todos** terminarem as contagens dos dois locais (ou do que for fazer na rodada):
   - Na planilha Google Sheets use o menu **Contagem → Consolidar no Resumo**
   - O Resumo é atualizado com:
     - **Soma por local** (só soma itens do mesmo local; coluna **Local**)
     - **Tabelas de cada contador** lado a lado (por local; os dois locais ficam um abaixo do outro)
   - As **abas individuais são apagadas**, prontas para a **próxima contagem**
6. Na próxima rodada: contem de novo → Finalizar → no fim **Consolidar** de novo na planilha
   (as novas quantidades **somam** no Histórico/Resumo).

## Estrutura da planilha Google

| Aba | Função |
|-----|--------|
| **Resumo** | Somas por local + tabelas por contador (lado a lado) |
| **Historico** | Registro de tudo que já foi consolidado (append) |
| **Log** | Eventos (finalizar / consolidar) |
| **Nome da pessoa** | Contagem em andamento (duas seções: Almoxarifado e Contagem da Rua) |

### Coluna Local

No Resumo, a soma traz a coluna **Local**. Produtos iguais em locais diferentes **não** se misturam.

## Publicar no GitHub Pages

1. Crie um repositório e envie os arquivos desta pasta.
2. **Settings → Pages** → branch `main` / root.
3. Abra o link no celular.

## Configurar Google Sheets

1. Crie uma planilha no Google Sheets.
2. **Extensões → Apps Script** → cole o conteúdo de `GoogleAppsScript.gs`.
3. Salve → **Implantar → Nova implantação** → **Aplicativo da Web**.
4. Executar como: **Eu** · Quem tem acesso: **Qualquer pessoa**.
5. Autorize e copie a URL (`/exec`).
6. No app → ⚙️ Configurações → cole a URL.

**Sempre que alterar o script:** Implantações → lápis → **Nova versão** → Implantar.

## Arquivos

```
contagem-produtos/
├── index.html
├── styles.css
├── app.js
├── products.json
├── GoogleAppsScript.gs
└── README.md
```
