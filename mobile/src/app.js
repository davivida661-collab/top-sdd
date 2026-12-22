'use strict';
/* TOP-SDD celular (Android): mesmo índice/canais do app de computador.
   Login por telefone+código, navegar, buscar, baixar, enviar, criar pasta,
   renomear e apagar (o índice volta para o canal, igual ao PC). */
import { Buffer } from 'buffer';
globalThis.Buffer = Buffer; // o GramJS usa Buffer, que o navegador/WebView não tem
import { TelegramClient, Api } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { computeCheck } from 'telegram/Password';
import { CustomFile } from 'telegram/client/uploads';
import { Filesystem, Directory } from '@capacitor/filesystem';

// Substituídos na compilação pelos secrets do GitHub (nunca ficam no código).
const API_ID = Number('__TOP_SDD_API_ID__');
const API_HASH = '__TOP_SDD_API_HASH__';

const $ = (id) => document.getElementById(id);
const status = (m) => { $('status').textContent = m || ''; };
const fmt = (n) => {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
};
const norm = (p) => '/' + String(p || '/').split('/').filter((s) => s && s !== '.').join('/');
const pai = (p) => { const n = norm(p); const i = n.lastIndexOf('/'); return i <= 0 ? '/' : n.slice(0, i); };
const base = (p) => norm(p).split('/').pop();

let client = null;
let canal = null;          // canal principal TOP-SDD
let indice = { rev: 0, nodes: [], meta: {} };
let pastaAtual = '/';
let phoneCodeHash = null;

function novoCliente() {
  const sessao = new StringSession(localStorage.getItem('top-sdd-sessao') || '');
  return new TelegramClient(sessao, API_ID, API_HASH, {
    connectionRetries: 10, autoReconnect: true, useWSS: true,
    deviceModel: 'TOP-SDD Celular', appVersion: '1.3.0', systemVersion: 'Android',
  });
}
function salvarSessao() {
  try { localStorage.setItem('top-sdd-sessao', client.session.save()); } catch {}
}

async function acharCanal() {
  const dialogos = await client.getDialogs({ limit: 200 });
  const achado = dialogos.find((d) => d.isChannel && /^TOP-SDD$/i.test((d.title || '').trim()))
    || dialogos.find((d) => d.isChannel && /top-sdd/i.test(d.title || ''));
  if (!achado) throw new Error('Não achei o canal TOP-SDD nesta conta. Abra o TOP-SDD no computador uma vez para criar.');
  canal = achado.entity;
}

async function baixarIndice() {
  status('Baixando o índice dos arquivos...');
  const msgs = await client.getMessages(canal, { limit: 100, search: 'indice.json' });
  const comArquivo = msgs.filter((m) => m.media && m.media.document);
  if (!comArquivo.length) { indice = { rev: 0, nodes: [{ path: '/', type: 'dir' }], meta: {} }; return; }
  const buf = await client.downloadMedia(comArquivo[0], {});
  indice = JSON.parse(Buffer.from(buf).toString('utf8'));
  if (!Array.isArray(indice.nodes)) indice.nodes = [];
  if (!indice.nodes.some((n) => n.path === '/')) indice.nodes.push({ path: '/', type: 'dir' });
}

async function enviarIndice() {
  indice.rev = (indice.rev || 0) + 1;
  indice.savedAt = Date.now();
  const dados = Buffer.from(JSON.stringify({ app: 'top-sdd', compat: 'xerife-teledisco', version: 1, ...indice }), 'utf8');
  const arq = new CustomFile('teledisco-indice.json', dados.length, '', dados);
  await client.sendFile(canal, { file: arq, forceDocument: true, caption: '📁 /teledisco-indice.json' });
}

const filhos = (p) => indice.nodes
  .filter((n) => n.path !== '/' && pai(n.path) === norm(p))
  .sort((a, b) => (a.type === b.type ? a.path.localeCompare(b.path) : a.type === 'dir' ? -1 : 1));

function desenhar() {
  const termo = $('busca').value.trim().toLowerCase();
  $('caminho').textContent = termo ? `Busca: "${termo}"` : pastaAtual;
  const itens = termo
    ? indice.nodes.filter((n) => n.type === 'file' && n.path.toLowerCase().includes(termo)).slice(0, 200)
    : filhos(pastaAtual);
  const lista = $('lista');
  lista.innerHTML = itens.length ? '' : '<p>Nada aqui ainda. Envie um arquivo pelo botão acima.</p>';
  for (const n of itens) {
    const div = document.createElement('div');
    div.className = 'item';
    const icone = n.type === 'dir' ? '📁' : '📄';
    div.innerHTML = `<span>${icone}</span><span class="nome"></span><span class="tam">${n.type === 'file' ? fmt(n.size || 0) : ''}</span>`;
    div.querySelector('.nome').textContent = termo ? n.path : base(n.path);
    const bt = document.createElement('button');
    bt.textContent = n.type === 'dir' ? 'Abrir' : 'Baixar';
    bt.onclick = () => (n.type === 'dir' ? (pastaAtual = n.path, desenhar()) : baixar(n));
    const btRen = document.createElement('button');
    btRen.textContent = 'Renomear';
    btRen.onclick = () => renomear(n);
    const btDel = document.createElement('button');
    btDel.textContent = 'Apagar';
    btDel.onclick = () => apagar(n);
    div.append(bt, btRen, btDel);
    lista.appendChild(div);
  }
}

async function peerDaParte(parte) {
  if (!parte.chat || parte.chat.type === 'channel' && !parte.chat.id) return canal;
  if (parte.chat.type === 'self') return 'me';
  try { return await client.getEntity(BigInt('-100' + parte.chat.id)); } catch { return canal; }
}

async function baixar(node) {
  try {
    status(`Baixando ${base(node.path)} (${fmt(node.size || 0)})...`);
    const pedacos = [];
    for (const parte of node.parts || []) {
      const peer = await peerDaParte(parte);
      const [msg] = await client.getMessages(peer, { ids: [parte.msgId] });
      if (!msg) throw new Error('Uma parte do arquivo não foi encontrada no Telegram.');
      pedacos.push(Buffer.from(await client.downloadMedia(msg, {})));
    }
    const tudo = Buffer.concat(pedacos);
    try {
      // No Android, grava de verdade em Documentos/TOP-SDD (o clique de
      // download do navegador não salva arquivo dentro do app).
      await Filesystem.writeFile({
        path: 'TOP-SDD/' + base(node.path),
        data: tudo.toString('base64'),
        directory: Directory.Documents,
        recursive: true,
      });
      status(`Baixado para Documentos/TOP-SDD/${base(node.path)}`);
    } catch {
      const blob = new Blob([tudo]);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = base(node.path);
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      status(`Baixado: ${base(node.path)}`);
    }
  } catch (e) { status('Erro ao baixar: ' + e.message); }
}

async function enviarArquivos(files) {
  for (const f of files) {
    try {
      status(`Enviando ${f.name} (${fmt(f.size)})...`);
      const dados = Buffer.from(await f.arrayBuffer());
      const arq = new CustomFile(f.name, dados.length, '', dados);
      const caminho = norm(pastaAtual + '/' + f.name);
      const msg = await client.sendFile(canal, {
        file: arq, forceDocument: true, caption: `📁 ${caminho}`,
        progressCallback: (p) => status(`Enviando ${f.name}: ${Math.round(p * 100)}%`),
      });
      indice.nodes = indice.nodes.filter((n) => n.path.toLowerCase() !== caminho.toLowerCase());
      indice.nodes.push({ path: caminho, type: 'file', size: f.size, mtime: Date.now(), ctime: Date.now(), parts: [{ msgId: msg.id, size: f.size }] });
      await enviarIndice();
      status(`Enviado: ${f.name}`);
    } catch (e) { status(`Erro ao enviar ${f.name}: ` + e.message); }
  }
  desenhar();
}

async function renomear(node) {
  const novo = prompt('Novo nome:', base(node.path));
  if (!novo || novo === base(node.path)) return;
  const destino = norm(pai(node.path) + '/' + novo.replace(/[\\/:*?"<>|]/g, '-'));
  for (const n of indice.nodes) {
    if (n.path === node.path) n.path = destino;
    else if (n.path.startsWith(node.path + '/')) n.path = destino + n.path.slice(node.path.length);
  }
  status('Renomeando...');
  await enviarIndice().catch((e) => status('Erro: ' + e.message));
  desenhar();
}

async function apagar(node) {
  if (!confirm(`Apagar "${base(node.path)}" do TOP-SDD?`)) return;
  indice.nodes = indice.nodes.filter((n) => n.path !== node.path && !n.path.startsWith(node.path + '/'));
  status('Apagando...');
  await enviarIndice().catch((e) => status('Erro: ' + e.message));
  desenhar();
}

async function entrar() {
  await acharCanal();
  await baixarIndice();
  $('telaLogin').classList.add('oculto');
  $('telaArquivos').classList.remove('oculto');
  status('');
  desenhar();
}

$('btCodigo').onclick = async () => {
  try {
    status('Conectando ao Telegram...');
    client = novoCliente();
    await client.connect();
    const tel = $('telefone').value.replace(/[^\d+]/g, '');
    const r = await client.sendCode({ apiId: API_ID, apiHash: API_HASH }, tel);
    phoneCodeHash = r.phoneCodeHash;
    $('blocoCodigo').classList.remove('oculto');
    status('Código enviado. Olhe o app do Telegram.');
  } catch (e) { status('Erro: ' + e.message); }
};

$('btEntrar').onclick = async () => {
  try {
    status('Entrando...');
    const tel = $('telefone').value.replace(/[^\d+]/g, '');
    try {
      await client.invoke(new Api.auth.SignIn({
        phoneNumber: tel, phoneCodeHash, phoneCode: $('codigo').value.trim(),
      }));
    } catch (e) {
      if (!/SESSION_PASSWORD_NEEDED/.test(e.message || '')) throw e;
      $('senha').classList.remove('oculto');
      if (!$('senha').value) { status('Esta conta tem senha de duas etapas: digite e toque em Entrar de novo.'); return; }
      const pwd = await client.invoke(new Api.account.GetPassword());
      await client.invoke(new Api.auth.CheckPassword({ password: await computeCheck(pwd, $('senha').value) }));
    }
    salvarSessao();
    await entrar();
  } catch (e) { status('Erro ao entrar: ' + e.message); }
};

$('btVoltar').onclick = () => { pastaAtual = pai(pastaAtual); desenhar(); };
$('busca').oninput = desenhar;
$('btEnviar').onclick = () => $('arquivo').click();
$('arquivo').onchange = (e) => enviarArquivos([...e.target.files]);
$('btPasta').onclick = async () => {
  const nome = prompt('Nome da pasta:');
  if (!nome) return;
  const caminho = norm(pastaAtual + '/' + nome.replace(/[\\/:*?"<>|]/g, '-'));
  if (!indice.nodes.some((n) => n.path.toLowerCase() === caminho.toLowerCase())) {
    indice.nodes.push({ path: caminho, type: 'dir', mtime: Date.now(), ctime: Date.now() });
    await enviarIndice().catch((e) => status('Erro: ' + e.message));
  }
  desenhar();
};
$('btAtualizar').onclick = async () => { await baixarIndice(); desenhar(); status('Atualizado.'); };
$('btSair').onclick = async () => {
  localStorage.removeItem('top-sdd-sessao');
  try { await client.logOut(); } catch {}
  location.reload();
};

(async () => {
  if (!API_ID || API_HASH.startsWith('__')) { status('Esta cópia foi compilada sem a chave do Telegram.'); return; }
  if (!localStorage.getItem('top-sdd-sessao')) return;
  try {
    status('Reconectando...');
    client = novoCliente();
    await client.connect();
    if (await client.isUserAuthorized()) await entrar();
    else status('');
  } catch (e) { status(''); }
})();
