# TOP-SDD — notas de desenvolvimento (v1.2.0)

Visão geral, download, prints e como compilar: veja o [README.md](README.md).

## Regras importantes de código

- Nunca use `fs.*Sync` em letras de unidade no processo principal: ele mesmo serve os arquivos da
  unidade e uma chamada síncrona trava tudo (deadlock). Use `fs.promises`.
- A chave do app (`src/chave-api.dat`) é de cada build e **não vai para o repositório**. Gravar com
  `node build/definir-chave.js <api_id> <api_hash>`. Nunca usar chaves de apps oficiais do Telegram.
- Nenhum dado pessoal no app publicado: exemplos de telefone sempre `+55 00 00000-0000`.
- `vendor/rclone.exe` e `vendor/winfsp.msi` vão embutidos no .exe, mas não ficam no git.
- Dados do app: instalado → pasta de dados do TOP-SDD; portátil → `TOP-SDD-dados` ao lado do .exe. Na primeira abertura, login/índice do TeleDisco antigo são migrados e o canal antigo é renomeado para TOP-SDD. Marcas e nome interno do índice antigos são mantidos para compatibilidade.
  (`registro.log` ali ajuda no diagnóstico).

## Comandos

- `rodar.bat` — modo desenvolvimento
- `npm test` — testes (sync, pastas, login/cache, ícones e unidade real com armazenamento falso; esse último precisa do WinFsp)
- `build.bat` — gera `dist\TOP-SDD-<versão>-instalador.exe` e `-portatil.exe`
- `publicar-github.ps1` — envia código + Release com os dois .exe (nomes fixos para o link "latest")

## Histórico

- **1.2.8** (23/12/2026) — **Mais rápido para instalar, nos dois sentidos** (Davi: "os dois"): (1) jogo/programa na unidade — montagem com mais transferências e conferências em paralelo por perfil de velocidade (equilibrado 4/8, turbo 8/16, máximo 12/24), write-back do cache mais paciente (10–15 s) e leitura adiantada maior no turbo/máximo; se o rclone recusar alguma flag nova, monta automaticamente com as flags da 1.2.7. (2) o próprio TOP-SDD — instalador sem os idiomas do Electron que ninguém usa (só pt-BR + inglês), cada plataforma carregando só o seu binário em `vendor/` (sem pacote Windows no Mac/Linux) e unidades extras montando em paralelo (até 4) na abertura, com a principal primeiro e letras reservadas para não disputar.

- **1.2.7** (22/12/2026) — **Steam: erro de gravação de disco** em arquivo grande (`.pak` do PUBG Test Server): escrita do cache mais paciente (`--vfs-write-back=5s`, sem reiniciar envio no meio da gravação aleatória da Steam), buffer de 16M e leitura adiantada de 128M. Cache precisa ser maior que o jogo e o disco C: precisa ter esse espaço livre.

- **1.2.6** (22/12/2026) — **Mac sem macFUSE**: sem o macFUSE instalado, a unidade monta pelo WebDAV nativo do macOS (`mount_webdav`) em `~/TOP-SDD/<nome>` — sem instalar extensão, sem administrador e sem reiniciar. Com macFUSE presente, continua o rclone com cache.

- **1.2.5** (22/12/2026) — **Montagem quebrada na 1.2.4** (`failed to umount FUSE fs: mount failed`): prefixo manual do WinFsp removido; modo rede agora pela flag oficial do rclone (`--network-mode`, nome único por letra) e, se recusar, monta automaticamente no modo disco antigo em vez de ficar sem unidade.

- **1.2.4** (22/12/2026) — **Erro 1005 resolvendo caminho do cache** (log do Larp na 1.2.3 já remontada): montagem Windows agora com `VolumePrefix` (modo rede do WinFsp), serial fixo por letra e setor de 512, para o Windows reconhecer o volume por completo ao resolver caminhos.

- **1.2.3** (22/12/2026) — **Jogo criando cache na unidade** (erro 1005, “o volume não contém um sistema de arquivos reconhecido”, ex.: `Larp/cache/images` na T:): a unidade agora se apresenta como **NTFS** para o Windows e criar pasta/arquivo em caminho aninhado cria as pastas que faltam em vez de recusar.

- **Celular (Android)** (21/12/2026) — app completo em `mobile/`: login por telefone+código (com senha de duas etapas), mesmo canal/índice do computador, navegar, buscar, baixar, enviar, criar pasta, renomear e apagar. APK anexado no Releases.

- **1.2.0** (21/12/2026) — **Todos os sistemas** (pedido do Davi): além do Windows, versões para **Linux** (AppImage, unidade montada em `~/TOP-SDD/<nome>` via FUSE) e **macOS** (dmg/zip, via macFUSE). Android/iPhone não montam unidade de disco desse jeito; neles o acesso continua pelo app do Telegram.

- **1.1.8** (21/12/2026) — **Instalar programa/jogo na unidade** (Davi: “não instala nada no disco”): data de modificação dos arquivos agora é gravada de verdade (PROPPATCH/`X-OC-Mtime`), porque instalador e Steam conferem a data e reinstalavam/baixavam de novo; montagem com conferência rápida do cache, limpeza a cada 10 s, reserva de 1 GB livre no disco local e envio começando 1 s após fechar o arquivo.

- **1.1.7** (21/12/2026) — **Unidades de A: a Z:** (pedido do Davi): letras A: e B: liberadas e botão “Criar unidades de A: a Z:” na aba Unidades, que cria e monta uma unidade para cada letra livre do Windows.

- **1.1.6** (21/12/2026) — **Executar .exe direto da unidade** (print do Davi: instalador do CapCut em `S:` recusado pelo Windows por permissão): montagem rclone com `--file-perms=0777` e `--dir-perms=0777`; sem permissão de execução o Windows bloqueia instaladores e jogos abertos da unidade.

- **1.1.5** (21/12/2026) — **Proteções do armazenamento padrão**: ativar agora liga junto o início com o Windows (minimizado na bandeja) e a montagem automática, para as pastas nunca apontarem para uma unidade ainda não montada ao ligar o PC; os caminhos anteriores das pastas são guardados na ativação (`config.armazenamentoAnterior`) e o desfazer restaura exatamente o que havia (ex.: OneDrive), com a chave Shell Folders gravada já expandida. Cache de envio padrão sobe de 10 GB para 50 GB (jogo da Steam maior que o cache quebrava a instalação na unidade) e Opções avisa para deixar o cache maior que o jogo.

- **1.1.4** (20/12/2026) — **Armazenamento padrão do Windows** (print do Davi da tela "Alterar onde o novo conteúdo é salvo"): botão em Opções que aponta Documentos, Downloads, Músicas, Imagens e Vídeos para pastas na unidade principal (`src/armazenamento.js`, registro do usuário User Shell Folders + Shell Folders, sem admin), com botão para voltar ao disco C:. A tela do Windows só lista discos locais, por isso a unidade montada nunca aparece nela; aplicativos novos e mapas offline o Windows não deixa tirar do disco local. Arquivos existentes não são movidos.

- **1.1.3** (20/12/2026) — **Armazenamento em cache no disco como padrão** (pedido do Davi): `modoEnvio` padrão vira `cache` (`Engine._modoEnvio()`), com migração única (`config.modoCachePadrao`) para quem atualiza entrar no modo cache uma vez e depois poder voltar ao envio direto em Opções, com a escolha guardada. Opções mostram "Armazenamento em cache no disco (padrão)" primeiro.

- **1.1.2** (20/12/2026) — **Download reforçado** (Davi relatou download de arquivos bugado, sem detalhe): trecho menor que 1 MiB vindo do Telegram não encerra mais a leitura no meio (busca a continuação até completar, em vez de entregar arquivo cortado); trechos paralelos já pedidos não viram rejeição não tratada quando o Windows fecha a leitura (miniaturas); o servidor WebDAV nunca fecha um GET faltando bytes — derruba a conexão para o Windows/rclone tentar de novo e registra o erro; nonce Digest válido por 30 dias (token muda a cada abertura) para download longo no modo nativo não pedir login de novo; o script elevado que instala o WinFsp também eleva o limite do cliente WebDAV do Windows de 50 MB para 4 GB (`FileSizeLimitInBytes`), então mesmo sem WinFsp o modo nativo baixa arquivo grande; rclone com teto de leitura de 64M (antes 512M) para retomar sem recomeçar a cópia. Teste de trecho curto em `test/test-login-cache.js`.

- **1.1.1** (20/12/2026) — **Correção do modo nativo**: sem WinFsp, o `net use` caía num prompt pedindo usuário (erro 1223 ao cancelar), porque o servidor só aceitava Bearer e o cliente WebDAV do Windows não entende Bearer. Agora o servidor também aceita Digest (usuário `top-sdd`, token como senha, nonce assinado) e o `net use` já manda a credencial, sem prompt; saída do comando em UTF-8. Instalação do WinFsp agora eleva de verdade (janela Sim/Não via PowerShell RunAs) e tenta de novo a cada abertura do app, em vez de uma vez para sempre. Teste de Digest em `test/test-unidades.js`.

- **1.1.0** (20/12/2026) — **Várias unidades renomeáveis** (`src/unidades.js`, `meta.unidades` no índice): principal + extras, cada uma com nome (até 32 caracteres, para aparecer inteiro no Explorador) e letra próprios, montadas juntas no login/bandeja. Unidade extra = pasta da raiz + canal privado com o mesmo nome, montada via WebDAV na subpasta; renomear troca Explorador/app/pasta/canal (principal: nome visível; canal principal continua TOP-SDD por dentro para ser encontrado em outro PC); excluir tira só a letra, sem apagar arquivos; pasta existente pode virar unidade; nomes mesclam entre PCs e a letra fica em `config.unidadeLetras` de cada PC. Pasta de unidade é protegida contra apagar/mover para fora da raiz pelo Explorador. Teste: `test/test-unidades.js`.

- **1.0.0 TOP-SDD** (18/12/2026) — lançamento do top-sdd com migração de dados/canal/índice; capacidade mostrada de 1 PB para 1 EB; lixeira recuperável; versões infinitas ao substituir; Biblioteca ∞ com busca/favoritos/categorias/duplicados/saúde/catálogo CSV-JSON; pastas inteligentes sem espaço extra; velocidade Equilibrado/Turbo/Máximo; partes de 3,9 GB opcionais para Premium; limites de cache/sincronização ampliados; índice com .bak e snapshots locais; velocidade/ETA nas transferências; testes novos em `test/test-top-sdd.js` e CI.

- **0.10.0 beta** (06/12/2026) — **envio direto**: rclone com `--vfs-cache-mode=off` (testado: Explorador, copy, robocopy, Copy-Item e CopyFileEx funcionam; "minimal" grava tudo no disco porque o Windows abre para leitura+escrita) e o servidor manda o PUT em fluxo para o Telegram (`novoEnvio` em `telegram.js`: SaveFilePart/SaveBigFilePart de 512 KB, 6 em paralelo, sem arquivo temporário; sem Content-Length usa `-1` até o último pedaço). Opção "Com cache no disco" (modo antigo, full) com tamanho e **pasta do cache** escolhíveis; cache de carregamento com tamanho escolhível (0 a 10 GB). **Criptografia opcional** (`src/cifra.js`): AES-256-CTR por arquivo, chave-mestra embrulhada pela senha (scrypt + GCM) em `meta.cifra` do índice, chave guardada no PC via DPAPI (`chaveCifra`); nome no Telegram aleatório `.tdc` e legenda `🔒`. **Agenda da sincronização**: intervalo (5 min a 24 h) ou horário fixo diário. Login salvo mais robusto: segredo que falha ao decifrar é preservado no arquivo, `config.json.bak`, e cifra local AES-GCM se o DPAPI faltar. Aviso de versão de testes no app, README e release. Teste novo `test-envio-cifra.js`.
- **0.9.3** (04/12/2026) — lista "Pastas = canais privados" com nome e status alinhados (CSS `.conv` em `div`). Publicação no GitHub: README com prints, LICENCA.txt, licença do rclone em `vendor/`.
- **0.2.4** (27/11/2026) — lê a chave no layout novo do my.telegram.org; se o app já existe não tenta criar de novo (só 1 por conta); a janela lê o texto da página e fecha sozinha; salva dadosmytg-pagina.txt se não achar a chave (diagnóstico).
- **0.3.0** (28/11/2026) — chave do app embutida em src/chave-api.dat (não vai para o repositório): o app abre direto no login por QR Code/telefone, sem tela de ativação; leitor da página /apps também lê data-value.
- **0.4.0** (28/11/2026) — **Sincronizar**: traz os arquivos de Mensagens Salvas, grupos e canais escolhidos para `\Telegram\<conversa>\<Fotos|Vídeos|Músicas|Documentos|Programas|Compactados|Outros>` sem reenviar nada (a parte guarda `chat` + `msgId`; apagar na unidade nunca apaga a mensagem original). Incremental por `lastId` por conversa, automático a cada 15 min. **Vários computadores**: o índice do canal é mesclado (3 vias, base em `dados\indice-base.json`) a cada 1 min e antes de cada backup; a escolha de conversas vai junto no índice (`meta.sync`). Testes: `test/test-sync.js`.
- **0.5.0** (28/11/2026) — versão para publicar: só login por QR Code ou telefone (sem tela de ativação; removidos my-telegram.js e a janela da página oficial). Exemplos de telefone genéricos (+55 00 00000-0000), prévia do número no login por telefone, sem nenhum dado pessoal no app. Cada pessoa usa a própria conta: canal, índice e sessão ficam só no computador/conta dela.
- **0.6.0** (28/11/2026) — WinFsp 2.2 embutido (`vendor/winfsp.msi`, assinado pela Navimatics; licença em `vendor/LICENSE-winfsp.txt`). O instalador instala o WinFsp se faltar (`build/installer.nsh`); o app (inclusive o portátil) instala sozinho na primeira montagem e tem o botão "Instalar WinFsp", remontando no modo completo.
- **0.7.0** (28/11/2026) — **Pastas = canais privados** (`src/pastas.js`, `meta.pastas` no índice): cada pasta da raiz (menos \Telegram) ganha um canal privado e os arquivos dela vão para ele (subpastas também; parte com `chat` + `dono: true`). Canais privados seus (broadcast, criador, sem @) viram pastas, inclusive os criados pelo celular; envios no canal aparecem na pasta (legenda "📁 /caminho" = enviado pela unidade: só é importado depois de 10 min, no caminho original), apagados no canal saem da pasta, renomear pasta <-> renomear canal, mover arquivo para a pasta encaminha para o canal dela (sem reenviar). Apagar a pasta inteira só desliga (canal fica); "Trazer de volta" na aba Sincronizar. Pastas que já existiam ganham canal na 1ª vez (`meta.pastasMigradas`). Ciclo a cada 2 min; conferência de apagados na sincronização completa (15 min). Teste: `test/test-pastas.js`.
- **0.8.0** (28/11/2026) — **Login salvo de verdade**: o app abre em "reconectando" (status novo) e a tela não inicia o QR nesse meio tempo (antes o QR derrubava a reconexão); QR/telefone usam cliente com sessão vazia sem apagar a salva; sem internet ao ligar, tenta de novo sozinho (5s, 10s… até 30s); só pede login se o Telegram disser que a sessão acabou (`sessaoValida`). Botão "Entrar com outra conta". **Cache de carregamento** (`src/previas.js`, `dados\previas`, máx. 1 GB, apaga os mais antigos): guarda o 1º trecho de 1 MB de cada arquivo e o último dos vídeos; ao listar uma pasta (PROPFIND) busca em lote os dados das mensagens e baixa em segundo plano as prévias de fotos/vídeos/músicas/PDF/Office/exe (3 ao mesmo tempo, pasta aberta primeiro). Botão "Limpar cache de carregamento" em Opções. Teste: `test/test-login-cache.js`.
- **0.9.0** (28/11/2026) — **Ícones e miniaturas rápidos**. Causa da lentidão: o Windows lê ~64 KB de cada arquivo para desenhar o ícone, mas o rclone pedia 16 MB adiantados (`--buffer-size`) e o servidor baixava 4 pedaços em paralelo por arquivo — numa pasta com 30 arquivos, ~120 pedidos ao Telegram ao mesmo tempo. Agora `--buffer-size=1M` e `readRange` começa com 1 pedaço e só acelera para 4 quando a leitura é contínua (cópia/vídeo). `.exe/.dll`: lê o cabeçalho PE e guarda também o pedaço com os ícones (seção de recursos, que em exe grande fica no fim). PDF/Office/EPUB/ZIP guardam o fim. **Pré-carregador** (`src/miniaturas.js`): processo PowerShell separado, prioridade baixa, pede ao Windows (IShellItemImageFactory) as miniaturas/ícones de toda a unidade, 1 por vez; ficam no thumbcache/iconcache do Windows. Pasta aberta passa na frente; progresso em `dados\miniaturas.json`. Opção para desligar em Opções. Teste: `test/test-icones.js`.
- **0.9.1** (28/11/2026) — Downloads do cache de carregamento e do pré-carregador de miniaturas ficam ocultos na tela (só aparece download acima de 8 MB, ou seja, cópia/arquivo aberto de verdade). `Engine._atividadeVisivel`.
- **0.9.2** (28/11/2026) — Ao entrar, `me()` e `ensureChannel()` têm tempo limite (30 s / 60 s): se o Telegram não responder, reconecta e tenta de novo em vez de ficar parado em "Entrando...".

- **0.2.3** (27/11/2026) — criação do app no my.telegram.org igual a um navegador (referer /apps, nomes sem "Tele"), registra a resposta no Registro e, se o Telegram recusar, abre a página oficial dentro do app já logada e preenchida (1 clique em Create application); código não precisa ser digitado de novo.

- **0.2.2** (26/11/2026) — remove o 0 antes do DDD (+55 0 92...), mostra prévia do número antes de enviar, valida número incompleto sem gastar tentativa no Telegram.

- **0.2.1** (26/11/2026) — telefone aceito em qualquer formato (sem DDI assume +55), erro aparece na própria tela e no Registro.

- **0.2.0** (26/11/2026) — login por QR Code (padrão) ou telefone, chave do app embutida,
  montagem automática logo após o login, escolha automática de letra livre.

- **0.1.0** (26/11/2026) — primeira versão: login, canal privado, unidade montada, partes > 2 GB,
  backup do índice no canal, bandeja, instalador + portátil.
