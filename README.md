<p align="center"><img src="assets/icon.png" width="128" alt="Logo do TOP-SDD"></p>

<h1 align="center">TOP-SDD ∞</h1>

<p align="center"><b>Transforme o Telegram em um HD gigante no Windows.</b><br>
Várias unidades no Explorador de Arquivos, cada uma com nome e letra próprios, com tudo guardado em canais privados da sua própria conta do Telegram.</p>

<p align="center">
  <img src="https://img.shields.io/badge/vers%C3%A3o-1.2.6-22E1FF?style=for-the-badge" alt="Versão 1.2.6">
  <img src="https://img.shields.io/badge/capacidade_mostrada-1_EB-3DFF9A?style=for-the-badge" alt="Capacidade mostrada de 1 EB">
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-2B2B2B?style=for-the-badge&logo=windows" alt="Windows 10 e 11">
  <img src="https://img.shields.io/badge/idioma-pt--BR-FFD34D?style=for-the-badge" alt="Português do Brasil">
</p>

> [!WARNING]
> ### Versão em testes: não use como único backup
> O TOP-SDD continua em evolução. Teste primeiro com cópias. O Telegram não é um serviço de backup e pode aplicar limites, esperas e regras próprias: **"infinito" significa sem um teto artificial do programa, não uma garantia do Telegram.** Mantenha cópia do que é insubstituível em outro lugar.

## O que mudou no TOP-SDD

O **top-sdd** mantém compatibilidade com instalações anteriores: o canal privado antigo é encontrado e renomeado para **TOP-SDD**, o índice antigo é lido e login/configuração locais são migrados.

- **Várias unidades renomeáveis:** crie quantas quiser (ex.: Jogos (J:), Filmes (F:), Backup (B:)), cada uma com nome e letra próprios, montadas juntas ao abrir. Renomear troca o nome por completo — no Explorador, no app, na pasta da raiz e no canal privado do Telegram; excluir uma unidade tira só a letra, sem apagar arquivos. Pasta que já existe pode virar unidade sem mover nada.
- **Capacidade mostrada 1024x maior:** de 1 PB para **1 EB** em cada unidade.
- **Arquivos sem limite prático de tamanho total:** partes de 1,9 GB, ou **3,9 GB no Telegram Premium** (opcional).
- **Lixeira recuperável:** apagar move para `TOP-SDD Lixeira`; apagar dentro dela é definitivo.
- **Versões infinitas:** substituir um arquivo guarda a versão anterior em `TOP-SDD Versões`.
- **Biblioteca ∞:** busca em tudo (sem acento, vários termos), filtros, favoritos, categorias, maiores, duplicados, saúde do índice e catálogo CSV/JSON.
- **Pastas inteligentes:** `TOP-SDD Inteligente` com categorias, Favoritos, Recentes e Maiores, apontando para as mesmas mensagens, sem espaço extra.
- **Velocidade configurável:** Equilibrado, Turbo e Máximo.
- **Limites ampliados:** cache de envio até 100.000 GB, prévias até 1 TB, sincronização de 1 minuto a 1 vez por semana e filas maiores.
- **Dados mais seguros:** índice com `.bak`, snapshots locais das últimas 50 revisões, backup no canal e verificação de integridade.
- **Transferências com velocidade e tempo estimado.**

## Recursos mantidos

Login por QR Code/telefone com 2FA e login salvo; várias unidades renomeáveis no Explorador; envio direto sem encher o C: ou com cache; criptografia opcional AES-256; pastas da raiz viram canais privados; sincronização de conversas sem reenviar; vários computadores com mesclagem do índice; ícones/miniaturas rápidos; bandeja e registro.

## Como funciona

```text
Explorador do Windows ──► unidades TOP-SDD/Jogos/Filmes... (WinFsp + rclone)
                              │ WebDAV em 127.0.0.1 (porta aleatória + token)
                              ▼
                     servidor local (src/webdav.js)
                       │ índice: pastas/arquivos → mensagens
                       ▼
                     Telegram — canal privado "TOP-SDD" + canais das pastas
```

Cada arquivo vira uma ou mais mensagens em canais privados da sua conta. Mover, renomear e copiar só mexe no índice. O índice fica localmente (com `.bak` e snapshots) e fixado no canal. Por compatibilidade, o arquivo de índice no canal mantém o nome interno antigo (`teledisco-indice.json`) e as marcas antigas são reconhecidas.

## Download

Baixe na página de Releases: Windows (`TOP-SDD-<versão>-instalador.exe` ou `-portatil.exe`), Linux (`TOP-SDD-<versão>-linux.AppImage`) e Mac (`TOP-SDD-<versão>-mac-universal.dmg` ou `.zip`). Requisitos: conta do Telegram; no Windows 10/11 64 bits, WinFsp para o modo completo (sem ele, o modo nativo é limitado — o instalador do WinFsp no app eleva esse limite para 4 GB).

### Mac (macOS Ventura 13 ou mais novo, Intel e Apple Silicon)

O arquivo do Mac é **universal**: o mesmo app funciona em Mac Intel e em Mac com chip Apple (M1/M2/M3/M4), a partir do **macOS Ventura (13)**.

1. Baixe o `.dmg`, abra e arraste o **TOP-SDD** para **Aplicativos**.
2. Na primeira abertura o macOS pode bloquear dizendo que o app é de um "desenvolvedor não identificado" — isso acontece porque o TOP-SDD ainda não tem assinatura/notarização da Apple (que exige conta paga de desenvolvedor). Para liberar, escolha um caminho:
   - Clique com o **botão direito** (ou Control + clique) no TOP-SDD em Aplicativos → **Abrir** → **Abrir** de novo; ou
   - Abra **Ajustes do Sistema → Privacidade e Segurança**, desça até a mensagem sobre o TOP-SDD e clique em **Abrir mesmo assim**; ou
   - No Terminal: `xattr -dr com.apple.quarantine /Applications/TOP-SDD.app`
3. Instale o **macFUSE** uma vez em [macfuse.github.io](https://macfuse.github.io) — é ele que monta a unidade. Durante a instalação o macOS pede para **permitir a extensão do sistema** em Ajustes do Sistema → Privacidade e Segurança; permita e **reinicie o Mac**.
4. Abra o TOP-SDD, escaneie o QR Code e a unidade monta em `~/TOP-SDD/<nome>`.

## Compilar

Node.js 20+ e Windows para a unidade real.

```powershell
git clone https://github.com/davivida661-collab/top-sdd.git
cd top-sdd
npm install
node build/definir-chave.js <api_id> <api_hash>
```

Registre seu próprio app em my.telegram.org; não use chaves de apps oficiais.

**Compilar pelo GitHub Actions:** cada push na `main` (ou **Actions → Compilar TOP-SDD (Windows) → Run workflow**) baixa rclone/WinFsp oficiais, roda os testes e gera instalador + portátil no artifact **TOP-SDD-windows**. Para o .exe já sair com a chave do Telegram embutida, cadastre os secrets `TOP_SDD_API_ID` e `TOP_SDD_API_HASH` em **Settings → Secrets and variables → Actions**; sem eles o .exe compila, mas o login pede a chave.

**Compilar no PC:** coloque `vendor/rclone.exe` e `vendor/winfsp.msi`. Depois: `rodar.bat`, `npm run test:unit`, `npm test` (inclui testes de Windows/WinFsp) e `build.bat`.

## Estrutura

| Arquivo | O que é |
|---|---|
| `main.js`, `preload.js` | Electron, bandeja, migração e ponte segura |
| `renderer/` | interface em português |
| `src/engine.js` | login, índice, servidor, montagem, sincronização e biblioteca |
| `src/telegram.js` | Telegram via GramJS/MTProto e perfis de velocidade |
| `src/webdav.js` | unidade WebDAV, 1 EB, lixeira e versões |
| `src/index-store.js` | índice, pastas internas, estatísticas e `.bak` |
| `src/biblioteca.js` | busca, favoritos, pastas inteligentes, saúde e catálogo |
| `src/sync.js`, `src/pastas.js` | conversas sincronizadas e pastas = canais |
| `src/unidades.js`, `src/mount.js` | várias unidades renomeáveis e montagem de cada letra |
| `src/previas.js`, `src/miniaturas.js` | prévias e ícones/miniaturas |
| `src/cifra.js` | criptografia opcional AES-256 |

Regra importante: nunca use `fs.*Sync` em letras de unidade no processo principal; ele serve a unidade e pode travar. Use `fs.promises`.

## Segurança e créditos

Cada pessoa usa a própria conta, sem servidor do TOP-SDD no meio e sem telemetria. Segredos ficam cifrados pelo Windows quando possível. Criptografia de arquivos é opcional; sem a senha, arquivos cifrados não são recuperáveis. Respeite os termos do Telegram.

Veja o arquivo LICENCA.txt. Usa Electron, GramJS, rclone e WinFsp. Não é afiliado ao Telegram.
