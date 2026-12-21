'use strict';
const { app, BrowserWindow, ipcMain, Tray, Menu, shell, safeStorage, nativeImage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Engine } = require('./src/engine');
const { spawn, execFile } = require('child_process');
const { winfspInstalled } = require('./src/mount');
const armazenamento = require('./src/armazenamento');


if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
// GPUs/drivers problemáticos deixavam a janela invisível em alguns PCs: sem aceleração, abre sempre.
app.disableHardwareAcceleration();

// Versão portátil: guarda tudo ao lado do .exe.
// Migração TeleDisco -> TOP-SDD: reaproveita login, índice e chave do app antigo.
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
let dataDir = portableDir ? path.join(portableDir, 'TOP-SDD-dados') : path.join(app.getPath('userData'), 'dados');
if (portableDir) {
  const legado = path.join(portableDir, 'TeleDisco-dados');
  if (!fs.existsSync(dataDir) && fs.existsSync(legado)) {
    try { fs.renameSync(legado, dataDir); } catch { dataDir = legado; }
  }
}
fs.mkdirSync(dataDir, { recursive: true });
if (!portableDir && !fs.existsSync(path.join(dataDir, 'config.json')) && !fs.existsSync(path.join(dataDir, 'indice.json'))) {
  const appData = app.getPath('appData');
  for (const nome of ['xerife-teledisco', 'Xerife TeleDisco', 'TeleDisco', 'top-sdd']) {
    const legado = path.join(appData, nome, 'dados');
    if (path.resolve(legado) === path.resolve(dataDir) || !fs.existsSync(legado)) continue;
    for (const f of ['config.json', 'config.json.bak', 'indice.json', 'indice.json.bak', 'indice-base.json', 'chave-local.bin']) {
      try { if (fs.existsSync(path.join(legado, f))) fs.copyFileSync(path.join(legado, f), path.join(dataDir, f)); } catch {}
    }
    break;
  }
}
const configFile = path.join(dataDir, 'config.json');
const rcloneNome = process.platform === 'win32' ? 'rclone.exe' : 'rclone';
const rclonePath = app.isPackaged ? path.join(process.resourcesPath, 'vendor', rcloneNome) : path.join(__dirname, 'vendor', rcloneNome);
const iconPath = path.join(__dirname, 'assets', 'icon.ico');
const winfspMsi = app.isPackaged ? path.join(process.resourcesPath, 'vendor', 'winfsp.msi') : path.join(__dirname, 'vendor', 'winfsp.msi');

// ---------- Config com segredos cifrados (safeStorage / DPAPI do Windows) ----------
// Login salvo à prova de falhas:
//  - segredos cifrados pelo Windows (DPAPI, só este usuário deste PC abre);
//  - se o DPAPI não estiver disponível, cifra com uma chave local (AES-256-GCM) em vez de texto puro;
//  - se a decifragem falhar uma vez, o valor original é mantido no arquivo (o login não se perde);
//  - cópia de segurança (config.json.bak) usada se o config.json corromper (ex.: queda de energia).
const SECRET_KEYS = ['apiHash', 'session', 'chaveCifra'];
const naoLidos = {}; // segredos que não consegui decifrar: preservados como estavam
// Registro em arquivo (dados\registro.log) — ajuda a entender problemas sem precisar de console.
const arqRegistro = path.join(dataDir, 'registro.log');
function registrar(line) {
  try {
    const st = fs.statSync(arqRegistro);
    if (st.size > 1024 * 1024) fs.renameSync(arqRegistro, arqRegistro + '.1');
  } catch {}
  try { fs.appendFileSync(arqRegistro, line + '\r\n'); } catch {}
}

process.on('uncaughtException', (e) => { registrar('ERRO FATAL: ' + (e && e.stack || e)); try { dialog.showErrorBox('TOP-SDD', 'Erro ao abrir: ' + (e && e.message || e) + '\nDetalhes em dados\\registro.log'); } catch {} });
process.on('unhandledRejection', (e) => { registrar('ERRO: ' + (e && e.stack || e)); });

function chaveLocal() {
  const p = path.join(dataDir, 'chave-local.bin');
  try { const k = fs.readFileSync(p); if (k.length === 32) return k; } catch {}
  const k = crypto.randomBytes(32);
  fs.writeFileSync(p, k);
  return k;
}
function cifrarSegredo(v) {
  if (safeStorage.isEncryptionAvailable()) return safeStorage.encryptString(v).toString('base64');
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', chaveLocal(), iv);
  const d = Buffer.concat([c.update(v, 'utf8'), c.final()]);
  return 'l1:' + Buffer.concat([iv, c.getAuthTag(), d]).toString('base64');
}
function decifrarSegredo(enc) {
  if (enc.startsWith('l1:')) {
    const b = Buffer.from(enc.slice(3), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', chaveLocal(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  }
  return safeStorage.decryptString(Buffer.from(enc, 'base64'));
}

function lerArquivoConfig() {
  for (const f of [configFile, configFile + '.bak']) {
    try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (f !== configFile) registrar('config.json ilegível: usando a cópia de segurança'); return j; }
    catch (e) { if (e.code !== 'ENOENT') registrar(`${path.basename(f)} ilegível: ${e.message}`); }
  }
  return {};
}

function loadConfig() {
  const raw = lerArquivoConfig();
  const cfg = { ...raw };
  registrar(`--- Iniciando v${app.getVersion()} (${app.isPackaged ? 'instalado' : 'dev'}) dados=${dataDir} cifra=${safeStorage.isEncryptionAvailable()}`);
  for (const k of SECRET_KEYS) {
    if (raw[k + 'Enc']) {
      try { cfg[k] = decifrarSegredo(raw[k + 'Enc']); registrar(`${k}: lido (${cfg[k].length})`); }
      catch (e) { cfg[k] = ''; naoLidos[k] = raw[k + 'Enc']; registrar(`${k}: NÃO consegui decifrar (mantido no arquivo): ${e.message}`); }
      delete cfg[k + 'Enc'];
    } else if (raw[k]) registrar(`${k}: em texto (será cifrado)`);
  }
  return cfg;
}
function saveConfig(cfg) {
  const out = { ...cfg };
  for (const k of SECRET_KEYS) {
    if (out[k]) { out[k + 'Enc'] = cifrarSegredo(out[k]); delete naoLidos[k]; }
    else if (naoLidos[k]) out[k + 'Enc'] = naoLidos[k]; // não apaga o que não consegui ler
    delete out[k];
  }
  const txt = JSON.stringify(out, null, 2);
  const tmp = configFile + '.tmp';
  fs.writeFileSync(tmp, txt);
  fs.renameSync(tmp, configFile);
  try { fs.writeFileSync(configFile + '.bak', txt); } catch {}
}

let win = null;
let tray = null;
let engine = null;
let quitting = false;
let config = {};

function send(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); }

function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 760, minWidth: 760, minHeight: 540, center: true,
    backgroundColor: '#070b12',
    title: 'TOP-SDD',
    icon: iconPath,
    autoHideMenuBar: true,
    show: !process.argv.includes('--oculto'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  if (!process.argv.includes('--oculto')) {
    win.once('ready-to-show', () => { win.show(); win.focus(); });
    setTimeout(() => { if (win && !win.isDestroyed() && !win.isVisible()) { win.show(); win.focus(); } }, 3000);
  }
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  if ((process.env.TOP_SDD_SHOT || process.env.TELEDISCO_SHOT) && !app.isPackaged) { // teste: salva print da janela e fecha
    win.webContents.on('did-finish-load', () => setTimeout(async () => {
      fs.writeFileSync(process.env.TOP_SDD_SHOT || process.env.TELEDISCO_SHOT, (await win.webContents.capturePage()).toPNG());
      quitting = true; app.exit(0);
    }, 2500));
  }
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (!config.trayHintShown && tray) {
      tray.displayBalloon({ title: 'TOP-SDD', content: 'Continua rodando aqui na bandeja. As unidades seguem montadas.', iconType: 'info' });
      config.trayHintShown = true; saveConfig(config);
    }
      });
}

function updateTray(state) {
  if (!tray) return;
  const unidades = (state && state.unidades) || [];
  const montadas = unidades.filter((u) => u.montada);
  tray.setToolTip(montadas.length
    ? 'TOP-SDD — ' + montadas.map((u) => `${u.nome} (${u.letra}:)`).join(', ')
    : 'TOP-SDD');
  const itens = [{ label: 'Abrir TOP-SDD', click: () => { win.show(); win.focus(); } }];
  for (const u of montadas) {
    itens.push({ label: `Abrir ${u.nome} (${u.letra}:)`, click: () => shell.openPath(`${u.letra}:\\`) });
  }
  if (unidades.some((u) => !u.montada)) {
    itens.push({ label: montadas.length ? 'Montar as outras unidades' : 'Montar unidades', enabled: !!state && (state.status === 'conectado' || state.status === 'montado'), click: () => doMount().catch(() => {}) });
  }
  if (montadas.length) itens.push({ label: montadas.length > 1 ? 'Desmontar todas' : 'Desmontar', click: () => engine.unmount() });
  itens.push({ type: 'separator' }, { label: 'Sair', click: () => quitApp() });
  tray.setContextMenu(Menu.buildFromTemplate(itens));
}

// ---------- WinFsp (vem junto no app): sem ele a unidade fica limitada a arquivos de 50 MB ----------
let instalandoWinfsp = null;
function instalarWinfsp() {
  if (winfspInstalled()) return Promise.resolve(true);
  if (!fs.existsSync(winfspMsi)) return Promise.resolve(false);
  if (instalandoWinfsp) return instalandoWinfsp;
  engine.log('Instalando o WinFsp (componente da unidade). Confirme a permissão do Windows...');
  instalandoWinfsp = new Promise((resolve) => {
    // Eleva de verdade (janela Sim/Não do Windows): sem isso o msiexec podia
    // falhar calado e a unidade caía no modo nativo limitado. O mesmo script
    // elevado também sobe o limite do cliente WebDAV do Windows de 50 MB para
    // 4 GB (FileSizeLimitInBytes): se o WinFsp não instalar, o modo nativo
    // ainda baixa arquivos grandes em vez de falhar no meio.
    const msi = winfspMsi.replace(/'/g, "''");
    const linhas = [
      `$p = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i','${msi}','/passive','/norestart') -Wait -PassThru`,
      "try { New-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\WebClient\\Parameters' -Name FileSizeLimitInBytes -Value 4294967295 -PropertyType DWord -Force | Out-Null; $s = Get-Service WebClient -ErrorAction SilentlyContinue; if ($s -and $s.Status -eq 'Running') { Restart-Service WebClient -Force -ErrorAction SilentlyContinue } } catch {}",
      'exit $p.ExitCode',
    ].join('\r\n');
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    let comando;
    try {
      const arqScript = path.join(dataDir, 'instalar-winfsp.ps1');
      fs.writeFileSync(arqScript, linhas, 'utf8');
      comando = `$p = Start-Process -FilePath '${ps.replace(/'/g, "''")}' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','"${arqScript.replace(/'/g, "''")}"') -Verb RunAs -Wait -PassThru; exit $p.ExitCode`;
    } catch {
      comando = `$p = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i','${msi}','/passive','/norestart') -Verb RunAs -Wait -PassThru; exit $p.ExitCode`;
    }
    const p = spawn(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', comando], { windowsHide: true });
    p.on('error', () => resolve(-1));
    p.on('exit', (code) => resolve(code));
  }).then((code) => {
    const ok = winfspInstalled();
    engine.log(ok ? 'WinFsp instalado: unidade sem limite de tamanho.' : `O WinFsp não foi instalado (código ${code}). A unidade vai funcionar no modo limitado.`);
    instalandoWinfsp = null;
    engine._emit();
    return ok;
  });
  return instalandoWinfsp;
}

let tentouWinfspNestaSessao = false;
async function garantirWinfsp() {
  // Sem WinFsp, tenta instalar na primeira montagem de cada abertura do app.
  // Antes era uma vez para sempre (config.winfspPerguntado): se a instalação
  // falhasse ou fosse cancelada, nunca mais tentava e a unidade ficava presa
  // no modo nativo. O botão "Instalar WinFsp" tenta de novo a qualquer hora.
  if (!winfspInstalled() && !tentouWinfspNestaSessao) {
    tentouWinfspNestaSessao = true;
    await instalarWinfsp();
  }
}

async function doMount(letter) {
  await garantirWinfsp();
  try {
    if (letter) await engine.montarUnidade('principal', letter);
    return await engine.montarTodas();
  } catch (e) { engine.log('Erro ao montar:', e.message); throw e; }
}

async function doMountUnidade(id, letter) {
  await garantirWinfsp();
  try { return await engine.montarUnidade(id, letter || null); }
  catch (e) { engine.log('Erro ao montar unidade:', e.message); throw e; }
}

async function quitApp() {
  const busy = engine && engine.server && [...engine.server.active.values()].some((a) => a.type === 'enviando' || a.type === 'recebendo');
  if (busy) {
    const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Esperar', 'Sair mesmo assim'], defaultId: 0, cancelId: 0, title: 'Envio em andamento', message: 'Há arquivos sendo enviados ao Telegram agora. Se sair, essas cópias são interrompidas e o Windows avisa que não terminaram: é só copiar de novo depois.' });
    if (r.response === 0) return;
  }
  quitting = true;
  try { await engine.shutdown(); } catch {}
  app.quit();
}

app.whenReady().then(async () => {
  app.setAppUserModelId('com.davivida.top-sdd');
  config = loadConfig();
  engine = new Engine({
    dataDir, rclonePath, config,
    saveConfig: (c) => { config = c; saveConfig(c); },
    log: (line) => { console.log(line); registrar(line); },
    onState: (s) => { send('estado', s); updateTray(s); },
  });
  // depois de qualquer login (QR, telefone ou reconexão) monta a unidade sozinho
  engine.onLoggedIn = () => { if (config.autoMount !== false) doMount().then(() => engine.refreshLetters()).catch(() => {}); }; // monta todas as unidades
  createWindow();
  try {
    tray = new Tray(nativeImage.createFromPath(iconPath));
    tray.on('click', () => { win.show(); win.focus(); });
  } catch (e) { registrar('Bandeja não criada: ' + e.message); tray = null; }
  updateTray(engine.state());
  engine.refreshLetters();

  // reconecta sozinho e monta se estava configurado
  try {
    await engine.resume();
  } catch (e) { engine.log('Não reconectou:', e.message); }
  engine.refreshLetters();
});

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
app.on('before-quit', (e) => { if (!quitting) { e.preventDefault(); quitApp(); } });

// ---------- IPC (só invoke; o renderer não tem Node) ----------
const wrap = (fn) => async (_e, ...args) => {
  try { return { ok: true, data: await fn(...args) }; }
  catch (e) { const m = traduz(e); if (engine) engine.log('Erro:', m); return { ok: false, error: m }; }
};
function traduz(e) {
  const m = e.errorMessage || e.message || String(e);
  const map = {
    PHONE_NUMBER_INVALID: 'Número de telefone inválido. Digite com DDD, ex.: +55 00 00000-0000',
    PHONE_CODE_INVALID: 'Código incorreto.',
    PHONE_CODE_EXPIRED: 'Código expirou. Peça outro.',
    PASSWORD_HASH_INVALID: 'Senha de verificação em duas etapas incorreta.',
    API_ID_INVALID: 'Esta cópia do TOP-SDD está com a chave do app inválida. Baixe a versão mais nova.',
    FLOOD_WAIT: 'Muitas tentativas. Aguarde alguns minutos.',
    PHONE_NUMBER_BANNED: 'Esse número está banido pelo Telegram.',
  };
  for (const k of Object.keys(map)) if (m.includes(k)) return map[k];
  return m;
}

ipcMain.handle('estado', wrap(async () => engine.state()));
ipcMain.handle('salvarChaveApi', wrap((apiId, apiHash) => {
  apiId = String(apiId || '').trim(); apiHash = String(apiHash || '').trim();
  if (!/^\d{3,12}$/.test(apiId)) throw new Error('api_id inválido: são só números, copie de my.telegram.org.');
  if (!/^[a-f0-9]{32}$/i.test(apiHash)) throw new Error('api_hash inválido: são 32 letras/números, copie de my.telegram.org.');
  config.apiId = apiId; config.apiHash = apiHash;
  engine.config.apiId = apiId; engine.config.apiHash = apiHash;
  saveConfig(config);
  engine.log('Chave do app salva neste PC.');
  engine._emit();
  return true;
}));
ipcMain.handle('enviarCodigo', wrap((phone) => engine.sendCode(phone)));
ipcMain.handle('entrar', wrap((code) => engine.signIn(code)));
ipcMain.handle('senha', wrap((pw) => engine.checkPassword(pw)));
ipcMain.handle('qrIniciar', wrap(() => { engine.startQr().catch((e) => send('erro', traduz(e))); return true; }));
ipcMain.handle('qrCancelar', wrap(() => engine.cancelQr()));
ipcMain.handle('pararReconexao', wrap(() => engine.pararReconexao()));
ipcMain.handle('limparPrevias', wrap(() => engine.limparPrevias()));
ipcMain.handle('montar', wrap((letter) => doMount(letter)));
ipcMain.handle('desmontar', wrap(() => engine.unmount()));
ipcMain.handle('criarUnidade', wrap(async (nome, letra) => { await garantirWinfsp(); return engine.criarUnidade(nome, letra); }));
ipcMain.handle('criarUnidadesTodas', wrap(async () => { await garantirWinfsp(); return engine.criarUnidadesTodasLetras(); }));
ipcMain.handle('renomearUnidade', wrap((id, nome) => engine.renomearUnidade(id, nome)));
ipcMain.handle('excluirUnidade', wrap((id) => engine.excluirUnidade(id)));
ipcMain.handle('montarUnidade', wrap((id, letra) => doMountUnidade(id, letra)));
ipcMain.handle('desmontarUnidade', wrap((id) => engine.desmontarUnidade(id)));
ipcMain.handle('trocarLetraUnidade', wrap((id, letra) => engine.trocarLetraUnidade(id, letra)));
ipcMain.handle('instalarWinfsp', wrap(async () => {
  const ok = await instalarWinfsp();
  if (!ok) throw new Error('O WinFsp não foi instalado. Tente de novo e clique em "Sim" quando o Windows pedir permissão.');
  // estava no modo limitado: remonta no modo completo
  for (const u of engine.unidades().filter((x) => x.montada && x.mode !== 'rclone')) {
    await engine.desmontarUnidade(u.id);
    await doMountUnidade(u.id, u.letra);
  }
  return true;
}));
ipcMain.handle('abrirUnidade', wrap((id) => {
  const letra = engine.letraDaUnidade(id || 'principal');
  if (!letra) throw new Error('Monte a unidade primeiro.');
  return shell.openPath(`${letra}:\\`);
}));
ipcMain.handle('letras', wrap(() => engine.refreshLetters()));
ipcMain.handle('backup', wrap(() => engine.backupNow()));
ipcMain.handle('conversas', wrap(() => engine.listarConversas()));
ipcMain.handle('salvarSync', wrap((o) => engine.salvarSync(o)));
ipcMain.handle('sincronizar', wrap(() => { engine.sincronizar().catch((e) => send('erro', traduz(e))); return true; }));
ipcMain.handle('buscarMudancas', wrap(() => engine.buscarMudancas()));
ipcMain.handle('reativarPasta', wrap((k) => engine.reativarPasta(k)));
ipcMain.handle('biblioteca', wrap(() => engine.biblioteca()));
ipcMain.handle('buscarBiblioteca', wrap((o) => engine.buscarBiblioteca(o)));
ipcMain.handle('alternarFavorito', wrap((p) => engine.alternarFavorito(p)));
ipcMain.handle('reconstruirInteligente', wrap(() => engine.reconstruirInteligente()));
ipcMain.handle('esvaziarInterna', wrap((tipo) => engine.esvaziarInterna(tipo)));
ipcMain.handle('abrirArquivo', wrap(async (p) => {
  const limpo = String(p || '').replace(/\\/g, '/');
  if (!limpo.startsWith('/') || limpo.split('/').includes('..')) throw new Error('Caminho inválido.');
  const alvo = engine.destinoNoExplorador(limpo);
  if (!alvo) throw new Error('Monte a unidade primeiro.');
  const destino = process.platform === 'win32'
    ? alvo.letra + ':' + (alvo.rel === '/' ? '\\' : alvo.rel.replace(/\//g, '\\'))
    : path.join(alvo.mountpoint || path.join(app.getPath('home'), 'TOP-SDD'), alvo.rel);
  const erro = await shell.openPath(destino);
  if (erro) throw new Error(erro);
  return true;
}));
ipcMain.handle('exportarCatalogo', wrap(async (formato) => {
  const json = String(formato).toLowerCase() === 'json';
  const r = await dialog.showSaveDialog(win, {
    title: 'Exportar catálogo do TOP-SDD',
    defaultPath: json ? 'top-sdd-catalogo.json' : 'top-sdd-catalogo.csv',
    filters: [{ name: json ? 'JSON' : 'CSV', extensions: [json ? 'json' : 'csv'] }],
  });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, engine.catalogo(json ? 'json' : 'csv'), 'utf8');
  return r.filePath;
}));
ipcMain.handle('sair', wrap(async () => { await engine.logout(); }));
ipcMain.handle('abrirDados', wrap(() => shell.openPath(dataDir)));
ipcMain.handle('opcoes', wrap(() => ({
  autoMount: config.autoMount !== false,
  autoStart: app.getLoginItemSettings().openAtLogin,
  cacheSizeGB: config.cacheSizeGB || 50,
  miniaturas: config.miniaturas !== false,
  modoEnvio: config.modoEnvio === 'direto' ? 'direto' : 'cache',
  lixeira: config.lixeira !== false,
  versoes: config.versoes !== false,
  velocidade: ['turbo', 'maximo'].includes(config.velocidade) ? config.velocidade : 'equilibrado',
  parteGB: engine._parteGB(),
  cachePreviasMB: engine._limitePrevias(),
  pastaCache: engine._pastaCache(),
  pastaCachePadrao: !config.pastaCache,
  armazenamentoPadrao: config.armazenamentoPadrao || null,
  portable: !!portableDir,
})));
ipcMain.handle('salvarOpcoes', wrap(async (o) => {
  if ('autoMount' in o) config.autoMount = !!o.autoMount;
  if ('cacheSizeGB' in o) engine.setCacheSize(o.cacheSizeGB);
  if ('miniaturas' in o) engine.setMiniaturas(o.miniaturas);
  if ('autoStart' in o) app.setLoginItemSettings({ openAtLogin: !!o.autoStart, path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: ['--oculto'] });
  saveConfig(config);
  const remontar = engine.setOpcoesCache({ modoEnvio: o.modoEnvio, cachePreviasMB: o.cachePreviasMB, pastaCache: o.pastaCache, lixeira: o.lixeira, versoes: o.versoes, velocidade: o.velocidade, parteGB: o.parteGB });
  if (remontar) {
    const ocupado = engine.server && [...engine.server.active.values()].some((a) => a.type === 'enviando');
    if (ocupado) return { remontar: 'depois' };
    const montadas = engine.unidades().filter((u) => u.montada);
    await engine.unmount();
    for (const u of montadas) await doMountUnidade(u.id, u.letra);
    return { remontar: 'feito' };
  }
  return true;
}));
ipcMain.handle('escolherPastaCache', wrap(async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Pasta do cache do TOP-SDD', properties: ['openDirectory', 'createDirectory'], defaultPath: engine._pastaCache() });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  if (engine.unidades().some((u) => u.montada && p.toUpperCase().startsWith(u.letra + ':'))) throw new Error('O cache não pode ficar dentro de uma unidade do TOP-SDD.');
  return path.join(p, 'TOP-SDD-cache');
}));
// Armazenamento padrão do Windows: Documentos/Downloads/Músicas/Imagens/Vídeos
// apontando para a unidade principal (a tela do Windows só lista discos locais).
function rodarReg(cmds) {
  return cmds.reduce((fila, args) => fila.then(() => new Promise((resolve, reject) => {
    execFile('reg.exe', args, { windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error('Não consegui alterar o registro do Windows: ' + String(stderr || err.message).trim()));
      else resolve();
    });
  })), Promise.resolve());
}
// Lê o caminho atual de uma pasta conhecida, para o desfazer restaurar
// exatamente o que havia antes (ex.: Documentos no OneDrive).
function lerPastaAtual(chave) {
  return new Promise((resolve) => {
    execFile('reg.exe', ['query', armazenamento.CHAVE_USER, '/v', chave], { windowsHide: true }, (err, stdout) => {
      if (err) return resolve(null);
      const m = String(stdout).match(/REG_(?:EXPAND_)?SZ\s{2,}(.+?)\s*$/m);
      resolve(m ? m[1].trim() : null);
    });
  });
}
ipcMain.handle('armazenamentoPadrao', wrap(async () => {
  const letra = engine.letraDaUnidade('principal');
  if (!letra) throw new Error('Monte a unidade principal primeiro.');
  // Guarda os caminhos atuais antes de apontar para a unidade (só na primeira
  // ativação: ativar de novo não sobrescreve o caminho original guardado).
  if (!config.armazenamentoAnterior) {
    const anteriores = {};
    for (const p of armazenamento.PASTAS) {
      const atual = await lerPastaAtual(p.chave);
      if (atual && !atual.toUpperCase().startsWith(letra.toUpperCase() + ':')) anteriores[p.chave] = atual;
    }
    if (Object.keys(anteriores).length) config.armazenamentoAnterior = anteriores;
  }
  // Cria as pastas na unidade (assíncrono: fs síncrono em letra de unidade trava tudo).
  for (const p of armazenamento.pastasNaUnidade(letra)) await fs.promises.mkdir(p, { recursive: true });
  await rodarReg(armazenamento.comandosAtivar(letra));
  // Sem abrir sozinho ao ligar o PC, as pastas apontariam para uma unidade
  // ainda não montada: ativar liga o início com o Windows e a montagem
  // automática junto.
  config.autoMount = true;
  try { app.setLoginItemSettings({ openAtLogin: true, path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: ['--oculto'] }); } catch {}
  config.armazenamentoPadrao = letra;
  saveConfig(config);
  engine.log(`Armazenamento padrão do Windows: Documentos, Downloads, Músicas, Imagens e Vídeos agora ficam em ${letra}: (início com o Windows e montagem automática ligados).`);
  return letra;
}));
ipcMain.handle('armazenamentoPadraoDesfazer', wrap(async () => {
  await rodarReg(armazenamento.comandosDesfazer(config.armazenamentoAnterior, process.env));
  config.armazenamentoPadrao = null;
  config.armazenamentoAnterior = null;
  saveConfig(config);
  engine.log('Armazenamento padrão do Windows voltou ao caminho anterior.');
  return true;
}));
ipcMain.handle('cifraLigar', wrap((senha) => engine.ligarCifra(senha)));
ipcMain.handle('cifraDesligar', wrap(() => engine.desligarCifra()));
ipcMain.handle('cifraDesbloquear', wrap((senha) => engine.desbloquearCifra(senha)));
ipcMain.handle('cifraTrocar', wrap((atual, nova) => engine.trocarSenhaCifra(atual, nova)));
