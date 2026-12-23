'use strict';
// Monta o servidor WebDAV local como letra de unidade.
// Modo principal: rclone + WinFsp (rápido, com cache, sem limite de tamanho).
// Modo reserva: cliente WebDAV nativo do Windows (net use) — limite padrão de
// 50 MB por arquivo, elevado para 4 GB pelo instalador do WinFsp (main.js).
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Windows: letra de unidade (rclone + WinFsp, ou net use de reserva).
// Linux/macOS: pasta montada em ~/TOP-SDD/<nome> (rclone + FUSE/macFUSE).
const EH_WINDOWS = process.platform === 'win32';

// macFUSE é quem monta a pasta no Mac; sem ele o rclone falha com erro seco.
// Conferir antes permite avisar o caminho completo (instalar, permitir a
// extensão do sistema e reiniciar), que no Ventura é onde a pessoa trava.
function macfuseInstalled() {
  if (process.platform !== 'darwin') return true;
  const candidates = [
    '/Library/Filesystems/macfuse.fs',
    '/Library/Filesystems/macfuse.fs/Contents/Resources/mount_macfuse',
    '/usr/local/lib/libfuse.2.dylib',
  ];
  return candidates.some((c) => fs.existsSync(c));
}

function winfspInstalled() {
  if (!EH_WINDOWS) return true; // fora do Windows quem monta é o FUSE/macFUSE
  const candidates = [
    'C:\\Program Files (x86)\\WinFsp\\bin\\winfsp-x64.dll',
    'C:\\Program Files\\WinFsp\\bin\\winfsp-x64.dll',
  ];
  return candidates.some((p) => fs.existsSync(p));
}

// IMPORTANTE: nunca usar fs.*Sync em letras de unidade — este mesmo processo serve
// os arquivos da unidade montada e uma chamada síncrona trava tudo (deadlock).
const driveExists = (L) => new Promise((resolve) => {
  let done = false;
  const finish = (v) => { if (!done) { done = true; clearTimeout(t); resolve(v); } };
  const t = setTimeout(() => finish(true), 3000); // sem resposta = considera ocupada
  fs.promises.access(`${L}:\\`).then(() => finish(true), (e) => finish(e.code !== 'ENOENT'));
});

async function freeLetters(skip) {
  const pular = new Set([].concat(skip || []).filter(Boolean));
  if (!EH_WINDOWS) { // sem letras: A-Z viram nomes de pasta em ~/TOP-SDD
    const todas = [];
    for (let c = 65; c <= 90; c++) todas.push(String.fromCharCode(c));
    return todas.filter((L) => !pular.has(L));
  }
  const letters = [];
  for (let c = 65; c <= 90; c++) letters.push(String.fromCharCode(c)); // A: a Z: (só as livres são oferecidas)
  const used = await Promise.all(letters.map((L) => (pular.has(L) ? true : driveExists(L))));
  return letters.filter((L, i) => !used[i]);
}

/** Endereço WebDAV da unidade: raiz "/" ou a pasta da unidade ("/Jogos"). */
function urlDaUnidade(port, caminho) {
  const c = String(caminho || '/').replace(/\\/g, '/');
  const limpo = '/' + c.split('/').filter(Boolean).map((x) => encodeURIComponent(x)).join('/');
  return `http://127.0.0.1:${port}${limpo === '/' ? '/' : limpo + '/'}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Perfis de montagem (1.2.8: instalar jogo/programa mais rápido). Mais
// transferências/conferências em paralelo = muitos arquivos pequenos da
// instalação andam juntos; write-back mais paciente = a Steam grava no cache
// local sem o envio reiniciar no meio. Tetos conservadores para não estourar
// memória (buffer é por arquivo aberto) nem provocar espera do Telegram.
// 1.2.9 (Steam lenta na 1.2.8): o gargalo não era só paralelismo.
// - dir-cache de 10s + attr de 1s: a Steam confere milhares de arquivos e o
//   cache vencia o tempo todo, virando uma enxurrada de listagens/stats.
//   Agora minutos (escrita local pela própria unidade atualiza o cache;
//   mudança vinda de outro PC pode demorar esse tempo para aparecer).
// - read-chunk inicial de 16M: ler um arquivo pequeno do jogo baixava 16M
//   do Telegram. Começa em 1M-4M e dobra até 64M em leitura contínua.
// - write-back mais paciente: a Steam regrava o mesmo arquivo várias vezes
//   instalando/atualizando; esperar mais junta as regravações num envio só
//   (a leitura de volta sai do cache local). O arquivo sujo fica no cache
//   em disco e sobe na próxima abertura se o PC desligar no meio.
// 1.3.0 (Steam "privilégios do arquivo ausentes" no Witcher 3): o write-back
// longo da 1.2.9 (30s-120s) deixava o arquivo "sujo" no cache por muito tempo,
// com o enviador segurando o arquivo local; a Steam então tentava mover/
// apagar/renomear por cima e o Windows negava (arquivo em uso = privilégio
// ausente para a Steam). Write-back curto de novo: o envio começa logo após
// fechar e a janela de conflito encolhe. Os ganhos da 1.2.9 (dir-cache em
// minutos, leitura pequena, prévia esperando) ficam.
const PERFIS_MONTAGEM = {
  equilibrado: { transfers: 4, checkers: 16, buffer: '16M', writeBack: '5s', readAhead: '128M', dirCache: '5m', attrTimeout: '30s', readChunk: '1M', pollCache: '1m' },
  turbo: { transfers: 8, checkers: 24, buffer: '32M', writeBack: '5s', readAhead: '256M', dirCache: '15m', attrTimeout: '60s', readChunk: '2M', pollCache: '1m' },
  maximo: { transfers: 12, checkers: 32, buffer: '32M', writeBack: '10s', readAhead: '256M', dirCache: '30m', attrTimeout: '60s', readChunk: '4M', pollCache: '1m' },
};
// Invocação da 1.3.0, guardada como reserva: se o rclone/WinFsp recusar
// alguma flag nova da 1.3.1, monta do jeito da 1.3.0 em vez de deixar sem unidade.
const PERFIS_LEGADO = {
  equilibrado: { transfers: 4, checkers: 16, buffer: '16M', writeBack: '5s', readAhead: '128M', dirCache: '5m', attrTimeout: '30s', readChunk: '1M', pollCache: '1m' },
  turbo: { transfers: 8, checkers: 24, buffer: '32M', writeBack: '5s', readAhead: '256M', dirCache: '15m', attrTimeout: '60s', readChunk: '2M', pollCache: '1m' },
  maximo: { transfers: 12, checkers: 32, buffer: '32M', writeBack: '10s', readAhead: '256M', dirCache: '30m', attrTimeout: '60s', readChunk: '4M', pollCache: '1m' },
};

function perfilMontagem(velocidade, legado) {
  const tabela = legado ? PERFIS_LEGADO : PERFIS_MONTAGEM;
  return tabela[velocidade] || tabela.equilibrado;
}

const ERRO_FLAG_RCLONE = /unknown flag|unknown shorthand|invalid argument|failed to parse|flag provided but not defined/i;

/** Argumentos do `rclone mount` (função pura, testável sem montar de verdade). */
function argsMontagem({ alvo, letter, port, token, label, cacheSizeGB, comCache, velocidade, caminho, rede, cacheDir, conf, legado, ehWindows = EH_WINDOWS }) {
  const p = perfilMontagem(velocidade, legado);
  return [
    'mount', ':webdav:', alvo,
    `--webdav-url=${urlDaUnidade(port, caminho)}`,
    `--webdav-bearer-token=${token}`,
    '--webdav-vendor=other',
    // Padrão: com cache no disco (armazenamento local): cópia rápida, download
    // guardado no disco e edição direto na unidade. "Envio direto" (opção)
    // manda para o Telegram sem gravar nada no disco local.
    ...(comCache ? ['--vfs-cache-mode=full', `--vfs-cache-max-size=${cacheSizeGB || 50}G`, '--vfs-cache-max-age=720h', `--vfs-write-back=${p.writeBack}`, `--vfs-read-ahead=${p.readAhead}`,
      // Instalação de programa/jogo: conferência rápida do cache (tamanho+data),
      // limpeza frequente e nunca encher o disco C: até travar o Windows.
      '--vfs-fast-fingerprint', `--vfs-cache-poll-interval=${p.pollCache}`, '--vfs-cache-min-free-space=1G'] : ['--vfs-cache-mode=off']),
    `--vfs-read-chunk-size=${p.readChunk}`,
    // Teto de 64M (antes 512M): pedido gigante que falha no meio derrubava a
    // cópia inteira; em pedaços menores o rclone retoma sem recomeçar do zero.
    '--vfs-read-chunk-size-limit=64M',
    `--buffer-size=${p.buffer}`, // escrita/leitura de jogo (Steam) em blocos grandes sem travar
    // Sem permissão de execução o Windows recusa abrir .exe da unidade
    // ("não pode acessar o dispositivo, caminho ou arquivo especificado").
    '--file-perms=0777',
    '--dir-perms=0777',
    // umask padrão (022) mascara as permissões acima; 000 garante arquivo
    // gravável/executável para qualquer processo (Steam roda parte como
    // serviço/admin). Na reserva (legado) não vai, igual à 1.2.9.
    ...(legado ? [] : ['--umask=000']),
    `--dir-cache-time=${p.dirCache}`,
    ...(p.attrTimeout ? [`--attr-timeout=${p.attrTimeout}`] : []),
    '--poll-interval=0',
    '--timeout=2h',
    '--contimeout=30s',
    '--low-level-retries=20',
    `--transfers=${p.transfers}`,
    ...(p.checkers ? [`--checkers=${p.checkers}`] : []),
    `--cache-dir=${cacheDir}`,
    ...(process.platform !== 'linux' ? [`--volname=${ehWindows && rede ? `${String(label || 'TOP-SDD').replace(/\s+/g, '-')}-${letter}` : (label || 'TOP-SDD')}`] : []),
    // 1.3.2 (pedido do Davi: unidade como armazenamento do PC, tipo
    // pendrive/disco local, não servidor de rede): SEM --network-mode o
    // rclone/WinFsp monta como disco fixo local (documentação oficial do
    // rclone mount, "Mounting modes on windows": padrão = fixed disk;
    // --network-mode = network share). Até a 1.3.1 montava em modo rede
    // (desde a 1.2.5, pelo erro 1005 de canonicalize no log do Larp) e a
    // Steam negava gravar/mover ("privilégios do arquivo ausentes" no
    // Witcher 3 e no PixARK): programa que trata unidade de rede diferente
    // de disco local. FileSystemName=NTFS fica (reconhecimento do volume).
    // Se o modo local falhar, a reserva monta do jeito da 1.3.1 (rede).
    // Prefixo manual do WinFsp (1.2.4) fazia a montagem falhar: não usar.
    ...(ehWindows ? ['-o', 'FileSystemName=NTFS'] : []),
    // 1.3.1 (Steam "privilégios ausentes" persistiu na 1.3.0): file-perms
    // 0777 NÃO vira controle total no Windows — a conversão POSIX->ACL do
    // WinFsp deixa "Todos" sem apagar/gravar atributos estendidos, e a parte
    // da Steam que roda como serviço (SYSTEM)/admin é negada ao mover/apagar
    // em steamapps/downloading. FileSecurity (WinFsp >= 1.9) fixa a ACL de
    // verdade: controle total (FA) para Todos (WD), incluindo SYSTEM/admin.
    // --allow-other não existe no Windows. Na reserva (legado=1.3.0) não vai:
    // WinFsp antigo que recusar a opção cai na montagem anterior, sem perder
    // a unidade.
    ...(ehWindows && !legado ? ['-o', 'FileSecurity=D:P(A;;FA;;;WD)'] : []),
    ...(ehWindows && rede ? ['--network-mode'] : []),
    '--log-level=NOTICE',
    '--no-checksum',
    `--config=${conf}`,
  ];
}

/**
 * O rclone cria uma pasta de cache por montagem (o endereço muda a cada vez), e as antigas nunca eram
 * reaproveitadas: em versões anteriores isso enchia o disco C:. Apaga as pastas antigas que não têm
 * nenhum envio pendente ("Dirty"). Devolve {apagados, bytes, mantidas}.
 */
async function limparCacheAntigo(cacheDir, manter) {
  const fsp = fs.promises;
  const r = { apagados: 0, bytes: 0, mantidas: 0 };
  const meta = path.join(cacheDir, 'vfsMeta'), dados = path.join(cacheDir, 'vfs');
  let pastas = [];
  try { pastas = await fsp.readdir(dados); } catch { return r; }
  const tamanho = async (d) => { let t = 0; try { for (const e of await fsp.readdir(d, { withFileTypes: true, recursive: true })) if (e.isFile()) { try { t += (await fsp.stat(path.join(e.parentPath || e.path, e.name))).size; } catch {} } } catch {} return t; };
  const temPendente = async (d) => {
    try {
      for (const e of await fsp.readdir(d, { withFileTypes: true, recursive: true })) {
        if (!e.isFile()) continue;
        const txt = await fsp.readFile(path.join(e.parentPath || e.path, e.name), 'utf8').catch(() => '');
        if (/"Dirty":\s*true/.test(txt)) return true;
      }
    } catch {}
    return false;
  };
  for (const p of pastas) {
    if (manter && p === manter) continue;
    if (await temPendente(path.join(meta, p))) { r.mantidas++; continue; }
    r.bytes += await tamanho(path.join(dados, p));
    await fsp.rm(path.join(dados, p), { recursive: true, force: true }).catch(() => {});
    await fsp.rm(path.join(meta, p), { recursive: true, force: true }).catch(() => {});
    r.apagados++;
  }
  return r;
}

class Mounter {
  constructor({ rclonePath, cacheDir, log }) {
    this.rclonePath = rclonePath;
    this.cacheDir = cacheDir;
    this.log = log || (() => {});
    this.proc = null;
    this.mode = null;
    this.letter = null;
    this.mountpoint = null;
  }

  /** Pasta onde a unidade monta fora do Windows: ~/TOP-SDD/<nome>. */
  _pastaMontagem(label, letter) {
    const nome = String(label || letter || 'TOP-SDD').replace(/[\\/:*?"<>|]/g, '-').trim() || 'TOP-SDD';
    return path.join(os.homedir(), 'TOP-SDD', nome);
  }

  _emptyConf() { const p = path.join(this.cacheDir, 'rclone-vazio.conf'); if (!fs.existsSync(p)) fs.writeFileSync(p, ''); return p; }

  hasRclone() { return fs.existsSync(this.rclonePath); }

  async mount({ letter, port, token, label, cacheSizeGB, comCache, velocidade, caminho }) {
    letter = String(letter || 'T').replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 1) || 'T';
    if (!EH_WINDOWS) {
      // Mac sem macFUSE: monta pelo WebDAV nativo do macOS (mount_webdav),
      // sem instalar extensão, sem administrador e sem reiniciar.
      if (process.platform === 'darwin' && !macfuseInstalled()) {
        return this._mountWebdavMac({ letter, port, token, label, caminho });
      }
      if (!this.hasRclone()) throw new Error('O rclone não veio junto nesta versão; não dá para montar a unidade.');
      try {
        return await this._mountRclone({ letter, port, token, label, cacheSizeGB, comCache, velocidade, caminho });
      } catch (e) {
        if (!ERRO_FLAG_RCLONE.test(this._ultimoErro || '')) throw e;
        this.log('rclone recusou flag nova de velocidade; montando do jeito antigo:', this._ultimoErro);
        return this._mountRclone({ letter, port, token, label, cacheSizeGB, comCache, velocidade, caminho, legado: true });
      }
    }
    if (await driveExists(letter)) throw new Error(`A letra ${letter}: já está em uso. Escolha outra.`);
    if (this.hasRclone() && winfspInstalled()) {
      try {
        // 1.3.2: disco LOCAL primeiro (sem --network-mode), como pendrive/
        // disco do PC no Explorer. ACL FileSecurity e umask da 1.3.1 ficam.
        const r = await this._mountRclone({ letter, port, token, label, cacheSizeGB, comCache, velocidade, caminho, rede: false });
        this.log('Unidade montada como disco local (não é unidade de rede).');
        return r;
      } catch (e) {
        // Reserva 1: montagem exata da 1.3.1 (modo rede + FileSecurity).
        this.log('Disco local falhou, tentando modo rede do jeito da 1.3.1:', e.message);
        try {
          return await this._mountRclone({ letter, port, token, label, cacheSizeGB, comCache, velocidade, caminho, rede: true });
        } catch (e2) {
          // Reserva 2: flags da 1.3.0 (sem FileSecurity/umask), para WinFsp
          // antigo que recuse a opção — nunca deixar sem unidade.
          this.log('Modo rede também falhou, tentando do jeito da 1.3.0:', e2.message);
          return this._mountRclone({ letter, port, token, label, cacheSizeGB, comCache, velocidade, caminho, rede: false, legado: true });
        }
      }
    }
    if (!winfspInstalled()) this.log('WinFsp não encontrado — usando modo nativo do Windows (esse é unidade de rede WebDAV; arquivos grandes e Steam podem falhar; instale o WinFsp pelo aviso no app para montar como disco local).');
    return this._mountNetUse({ letter, port, token, caminho });
  }

  async _mountRclone({ letter, port, token, label, cacheSizeGB, comCache, velocidade, caminho, rede, legado }) {
    fs.mkdirSync(this.cacheDir, { recursive: true });
    const alvo = EH_WINDOWS ? `${letter}:` : this._pastaMontagem(label, letter);
    if (!EH_WINDOWS) fs.mkdirSync(alvo, { recursive: true });
    const args = argsMontagem({ alvo, letter, port, token, label, cacheSizeGB, comCache, velocidade, caminho, rede, legado, cacheDir: this.cacheDir, conf: this._emptyConf() });
    this.log('Montando com rclone em', EH_WINDOWS ? `${letter}:` : alvo, label ? `(${label})` : '', comCache ? '(com cache no disco)' : '(envio direto, sem cache no disco)');
    const proc = spawn(this.rclonePath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = proc;
    let lastErr = ''; this._ultimoErro = '';
    // avisos normais do modo direto (o Windows tenta reservar o tamanho do arquivo antes de copiar)
    const RUIDO = /can't change size without --vfs-cache-mode|is recommended for this remote|symlinks not supported|have no hashes in common/i;
    const onData = (d) => { for (const s of d.toString().split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) { if (RUIDO.test(s)) continue; lastErr = s; this._ultimoErro = s; this.log('[rclone]', s); } };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    let exited = false;
    proc.on('exit', (code) => { exited = true; this.log('rclone saiu com código', code); if (this.proc === proc) { this.proc = null; this.mode = null; this.letter = null; if (this.onUnexpectedExit) this.onUnexpectedExit(code); } });
    for (let i = 0; i < 60; i++) {
      if (exited) throw new Error('rclone não conseguiu montar: ' + lastErr);
      if (EH_WINDOWS && await driveExists(letter)) { this.mode = 'rclone'; this.letter = letter; this.mountpoint = alvo; return { mode: 'rclone', letter, mountpoint: alvo }; }
      if (!EH_WINDOWS && i >= 6) { this.mode = 'rclone'; this.letter = letter; this.mountpoint = alvo; return { mode: 'rclone', letter, mountpoint: alvo }; }
      await sleep(500);
    }
    this.unmount();
    throw new Error('Tempo esgotado esperando a unidade aparecer. ' + lastErr);
  }

  async _mountWebdavMac({ letter, port, token, label, caminho }) {
    const alvo = this._pastaMontagem(label, letter);
    fs.mkdirSync(alvo, { recursive: true });
    const base = urlDaUnidade(port, caminho).replace('http://', `http://top-sdd:${encodeURIComponent(token)}@`);
    this.log('Montando pelo WebDAV nativo do Mac em', alvo, label ? `(${label})` : '');
    const r = await this._run('/sbin/mount_webdav', [base, alvo]);
    for (let i = 0; i < 20; i++) {
      const m = await this._run('/sbin/mount', []);
      if (m.out.includes(` on ${alvo} `) || m.out.includes(` on ${alvo}(`)) {
        this.mode = 'webdav-mac'; this.letter = letter; this.mountpoint = alvo;
        return { mode: 'webdav-mac', letter, mountpoint: alvo };
      }
      await sleep(500);
    }
    throw new Error('O Mac não conseguiu montar a unidade pelo WebDAV nativo. ' + (r.out || '').trim().slice(0, 300));
  }

  _run(cmd, args) {
    return new Promise((resolve) => execFile(cmd, args, { windowsHide: true }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout) + String(stderr) })));
  }

  async _mountNetUse({ letter, port, token, caminho }) {
    await this._run('sc', ['start', 'WebClient']);
    // Sem usuário/senha o Windows abria um prompt pedindo login (erro 1223 ao
    // cancelar): o servidor exige o token, então ele vai como senha Digest do
    // usuário top-sdd (ver src/webdav.js). chcp 65001 = saída em UTF-8, sem
    // os caracteres quebrados do console.
    const url = urlDaUnidade(port, caminho);
    const credencial = token ? ` "${token}" /user:top-sdd` : '';
    const r = await this._run('cmd', ['/d', '/c', `chcp 65001 >nul & net use ${letter}: "${url}"${credencial} /persistent:no`]);
    if (!r.ok) {
      const detalhe = r.out.split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !/Digite o nome de usu|Enter the user name/i.test(x)).join(' ');
      throw new Error('Falha no modo nativo (net use): ' + detalhe + '\nClique em "Instalar WinFsp" no app para o modo completo, sem limite de tamanho.');
    }
    this.mode = 'netuse'; this.letter = letter;
    return { mode: 'netuse', letter };
  }

  async unmount() {
    const letter = this.letter;
    if (this.mode === 'netuse' && letter) await this._run('net', ['use', `${letter}:`, '/delete', '/y']);
    if (!EH_WINDOWS && this.mountpoint) {
      await this._run(process.platform === 'darwin' ? 'umount' : 'fusermount', process.platform === 'darwin' ? [this.mountpoint] : ['-u', this.mountpoint]);
    }
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      try { p.kill(); } catch {}
      // garante que o processo saiu (o WinFsp desmonta junto)
      if (EH_WINDOWS) await this._run('taskkill', ['/PID', String(p.pid), '/T', '/F']);
    }
    this.mode = null; this.letter = null; this.mountpoint = null;
  }
}

/**
 * A Steam aberta "como administrador" não enxerga a letra de rede montada na
 * sessão normal do usuário (conexões ligadas do Windows/UAC): ela vê a pasta
 * da biblioteca mas é negada ao gravar — o mesmo "privilégios ausentes".
 * Detecta steam.exe elevado (não o serviço steamservice, que é normal) para
 * o app avisar em português em vez de a Steam falhar calada.
 * Devolve true/false; fora do Windows ou sem conseguir conferir, false.
 */
function interpretarSteamElevado(saida) { return /(^|\n)\s*ELEVADO\s*(\r?\n|$)/.test(String(saida || '')); }
let _steamElevadoCache = { em: 0, valor: false };
let _steamElevadoPromise = null;
function steamElevado() {
  if (!EH_WINDOWS) return Promise.resolve(false);
  if (Date.now() - _steamElevadoCache.em < 30000) return Promise.resolve(_steamElevadoCache.valor);
  const script = [
    "$ErrorActionPreference='SilentlyContinue'",
    'Add-Type -TypeDefinition "using System;using System.Runtime.InteropServices;public static class Tok{[DllImport(\"advapi32.dll\",SetLastError=true)]public static extern bool OpenProcessToken(IntPtr h,uint a,out IntPtr t);[DllImport(\"advapi32.dll\",SetLastError=true)]public static extern bool GetTokenInformation(IntPtr t,int c,IntPtr i,uint l,out uint r);[DllImport(\"kernel32.dll\")]public static extern bool CloseHandle(IntPtr h);}"',
    "foreach($p in Get-Process steam){$t=[IntPtr]::Zero;if([Tok]::OpenProcessToken($p.Handle,8,[ref]$t)){$buf=[Runtime.InteropServices.Marshal]::AllocHGlobal(4);$len=0;[void][Tok]::GetTokenInformation($t,20,$buf,4,[ref]$len);$e=[Runtime.InteropServices.Marshal]::ReadInt32($buf);[Runtime.InteropServices.Marshal]::FreeHGlobal($buf);[void][Tok]::CloseHandle($t);if($e -ne 0){'ELEVADO';break}}}",
  ].join(';');
  if (_steamElevadoPromise) return _steamElevadoPromise;
  _steamElevadoPromise = new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 8000 }, (err, stdout) => {
      const valor = !err && interpretarSteamElevado(stdout);
      _steamElevadoCache = { em: Date.now(), valor };
      _steamElevadoPromise = null;
      resolve(valor);
    });
  });
  return _steamElevadoPromise;
}

module.exports = { Mounter, winfspInstalled, macfuseInstalled, freeLetters, driveExists, limparCacheAntigo, urlDaUnidade, EH_WINDOWS, argsMontagem, perfilMontagem, steamElevado, interpretarSteamElevado };
