'use strict';
// Login salvo (reconexão sem internet / sessão encerrada) e cache de carregamento (prévias).
const assert = require('assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { Engine } = require('../src/engine');
const { TelegramStorage } = require('../src/telegram');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdlogin-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // ---------- login salvo ----------
  const salvo = { session: 'SESSAO-SALVA', apiId: '1', apiHash: 'a'.repeat(32) };
  let gravado = null;
  const e = new Engine({ dataDir: path.join(tmp, 'd1'), rclonePath: 'x', config: { ...salvo }, saveConfig: (c) => { gravado = { ...c }; } });
  assert.strictEqual(e.state().status, 'reconectando', 'abre já reconectando (não mostra QR)');
  let falhas = 2, entrou = false;
  e._newClient = function () { this.tg = { connect: async () => { if (falhas-- > 0) throw new Error('sem internet'); }, sessaoValida: async () => true, disconnect: () => {} }; };
  e._afterLogin = async function () { entrou = true; this.status = 'conectado'; };
  const qr = e.startQr(); // a tela tenta gerar QR enquanto reconecta: tem que ser ignorado
  assert.strictEqual(await qr, undefined);
  const t0 = Date.now();
  assert.strictEqual(await e.resume(), true);
  assert.ok(entrou && e.status === 'conectado');
  assert.ok(Date.now() - t0 > 10000, 'tentou de novo depois de falhar');
  assert.strictEqual(e.config.session, 'SESSAO-SALVA', 'login continua salvo');
  console.log('OK: sem internet ao ligar, reconecta sozinho com o login salvo');

  const e2 = new Engine({ dataDir: path.join(tmp, 'd2'), rclonePath: 'x', config: { ...salvo }, saveConfig: (c) => { gravado = { ...c }; } });
  e2._newClient = function () { this.tg = { connect: async () => {}, sessaoValida: async () => false, disconnect: () => {} }; };
  assert.strictEqual(await e2.resume(), false);
  assert.strictEqual(e2.status, 'desconectado');
  assert.strictEqual(gravado.session, '', 'sessão encerrada no Telegram: pede login de novo');
  console.log('OK: sessão encerrada pelo Telegram pede login de novo');

  const e3 = new Engine({ dataDir: path.join(tmp, 'd3'), rclonePath: 'x', config: { ...salvo } });
  e3._newClient = function () { this.tg = { connect: async () => { throw new Error('sem internet'); }, disconnect: () => {} }; };
  const pr = e3.resume();
  await sleep(300);
  e3.pararReconexao();
  assert.strictEqual(await pr, false);
  assert.strictEqual(e3.status, 'desconectado', '"Entrar com outra conta" funciona');
  console.log('OK: dá para trocar de conta enquanto reconecta');

  // ---------- cache de carregamento ----------
  const dir = path.join(tmp, 'previas');
  const mk = () => new TelegramStorage({ apiId: 1, apiHash: 'a'.repeat(32), session: '', cacheDir: dir });
  const MB = 1024 * 1024;
  let baixados = [];
  const falso = (tg) => { tg._getChunk = async (part, o) => { baixados.push(o); return Buffer.alloc(Math.min(MB, part.size - o), o / MB + 1); }; tg._aquecerMensagens = async () => {}; return tg; };
  const video = { path: '/v/filme.mp4', parts: [{ msgId: 5, size: 5 * MB + 10, chat: { type: 'channel', id: '9', hash: '1' } }] };
  const ler = async (tg, pt, s, e) => { const out = []; for await (const b of tg.readRange(pt, s, e)) out.push(b); return Buffer.concat(out); };

  const tg1 = falso(mk());
  tg1.preaquecer([video, { path: '/v/a.txt', parts: [{ msgId: 6, size: 100 }] }]);
  for (let i = 0; i < 50 && (tg1._trabalhando || tg1._filaPrev.length); i++) await sleep(20);
  await sleep(100);
  assert.deepStrictEqual(baixados.sort((a, b) => a - b), [0, 5 * MB], 'abrir a pasta baixa começo e fim do vídeo (txt não)');

  const tg2 = falso(mk()); // depois de reiniciar o app
  baixados = [];
  const inicio = await ler(tg2, video.parts[0], 0, 1000);
  assert.strictEqual(inicio.length, 1001);
  assert.strictEqual(inicio[0], 1);
  const fim = await ler(tg2, video.parts[0], 5 * MB, 5 * MB + 9);
  assert.strictEqual(fim.length, 10);
  assert.deepStrictEqual(baixados, [], 'começo e fim vieram do cache em disco, sem baixar');
  await ler(tg2, video.parts[0], 2 * MB, 2 * MB + 5);
  assert.deepStrictEqual(baixados, [2 * MB], 'o meio do arquivo é baixado normalmente');
  assert.ok(tg2.previas.info().arquivos >= 2);
  await tg2.previas.limpar();
  assert.strictEqual(tg2.previas.info().arquivos, 0);
  console.log('OK: cache de carregamento (prévias) em disco');

  // ---------- download: trecho curto do Telegram não corta o arquivo ----------
  const tg3 = new TelegramStorage({ apiId: 1, apiHash: 'a'.repeat(32), session: '' });
  const dados = Buffer.alloc(3 * MB + 123);
  for (let i = 0; i < dados.length; i++) dados[i] = i % 251;
  // Telegram devolvendo só 100 KB por pedido, mesmo longe do fim do arquivo
  tg3._getChunk = async (part, o, state, limite) => dados.subarray(o, Math.min(dados.length, o + Math.min(limite || MB, 100 * 1024)));
  const parte3 = { msgId: 7, size: dados.length };
  const inteiro = await ler(tg3, parte3, 0, dados.length - 1);
  assert.ok(inteiro.equals(dados), 'arquivo inteiro mesmo com trechos curtos');
  const meio = await ler(tg3, parte3, MB + 10, 2 * MB + 20);
  assert.ok(meio.equals(dados.subarray(MB + 10, 2 * MB + 21)), 'trecho do meio íntegro com trechos curtos');
  console.log('OK: download não corta quando o Telegram manda trecho curto');

  // ---------- armazenamento em cache no disco é o padrão ----------
  const cfgAntiga = { modoEnvio: 'direto' };
  const eCache = new Engine({ dataDir: path.join(tmp, 'd4'), rclonePath: 'x', config: cfgAntiga, saveConfig: () => {} });
  assert.strictEqual(eCache._modoEnvio(), 'cache', 'quem atualiza entra no armazenamento em cache');
  assert.strictEqual(cfgAntiga.modoCachePadrao, true);
  const cfgEscolheuDireto = { modoEnvio: 'direto', modoCachePadrao: true };
  const eDireto = new Engine({ dataDir: path.join(tmp, 'd5'), rclonePath: 'x', config: cfgEscolheuDireto, saveConfig: () => {} });
  assert.strictEqual(eDireto._modoEnvio(), 'direto', 'voltar ao envio direto em Opções fica guardado');
  console.log('OK: armazenamento em cache no disco como padrão');

  // ---------- armazenamento padrão do Windows ----------
  const armazenamento = require('../src/armazenamento');
  assert.deepStrictEqual(armazenamento.pastasNaUnidade('t'),
    ['T:\\Documentos', 'T:\\Downloads', 'T:\\Músicas', 'T:\\Imagens', 'T:\\Vídeos']);
  const ativar = armazenamento.comandosAtivar('T');
  assert.strictEqual(ativar.length, 10, 'User Shell Folders + Shell Folders para as 5 pastas');
  assert.ok(ativar.every((c) => c[0] === 'add' && c.includes('/f')));
  assert.ok(ativar.some((c) => c.includes('Personal') && c.includes('T:\\Documentos')));
  assert.ok(ativar.some((c) => c.includes('{374DE290-123F-4565-9164-39C4925E467B}') && c.includes('T:\\Downloads')));
  const desfazer = armazenamento.comandosDesfazer(null, { USERPROFILE: 'C:\\Users\\Davi' });
  assert.ok(desfazer.some((c) => c.includes('Personal') && c.includes('%USERPROFILE%\\Documents')));
  assert.ok(desfazer.some((c) => c.includes('Personal') && c.includes('C:\\Users\\Davi\\Documents')), 'Shell Folders recebe o caminho expandido');
  const restaurar = armazenamento.comandosDesfazer({ Personal: '%USERPROFILE%\\OneDrive\\Documentos' }, { USERPROFILE: 'C:\\Users\\Davi' });
  assert.ok(restaurar.some((c) => c.includes('Personal') && c.includes('%USERPROFILE%\\OneDrive\\Documentos')), 'desfazer restaura o caminho anterior');
  assert.ok(restaurar.some((c) => c.includes('C:\\Users\\Davi\\OneDrive\\Documentos')));
  assert.throws(() => armazenamento.comandosAtivar('1'), /inválida/);
  console.log('OK: armazenamento padrão do Windows (pastas conhecidas na unidade)');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('TUDO OK');
  process.exit(0);
})().catch((e) => { console.error('FALHOU:', e); process.exit(1); });
