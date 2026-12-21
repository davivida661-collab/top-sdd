'use strict';
// Testes de várias unidades renomeáveis: validação de nome/letra, criação
// aproveitando pasta existente, renomear por completo (principal e extra),
// excluir sem apagar arquivos, mesclagem entre PCs e WebDAV da unidade extra.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { IndexStore } = require('../src/index-store');
const { DriveServer, CAPACIDADE } = require('../src/webdav');
const { Engine } = require('../src/engine');
const { validarNomeUnidade, validarLetra, listarUnidades, mesclarUnidades } = require('../src/unidades');
const { mesclarIndices } = require('../src/sync');
const { urlDaUnidade } = require('../src/mount');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'top-sdd-unidades-'));
const pedir = (port, method, p, { headers, body } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: encodeURI(p), headers }, (res) => {
    const ch = [];
    res.on('data', (c) => ch.push(c));
    res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(ch).toString('utf8') }));
  });
  req.on('error', reject);
  req.end(body);
});

(async () => {
  // ---- nome e letra ----
  assert.strictEqual(validarNomeUnidade('  Meus   Jogos  '), 'Meus Jogos');
  assert.strictEqual(validarNomeUnidade('Filmes & Séries'), 'Filmes & Séries');
  assert.throws(() => validarNomeUnidade(''), /Digite um nome/);
  assert.throws(() => validarNomeUnidade('x'.repeat(33)), /32 caracteres/);
  assert.throws(() => validarNomeUnidade('Jogos: 2026'), /símbolos/);
  assert.throws(() => validarNomeUnidade('CON'), /reservado/);
  assert.throws(() => validarNomeUnidade('Telegram'), /conversas/);
  assert.throws(() => validarNomeUnidade('TOP-SDD Lixeira'), /interna/);
  assert.strictEqual(validarNomeUnidade('Telegram', { permitirInterno: true }), 'Telegram', 'principal pode ter qualquer nome visível');
  assert.strictEqual(validarLetra('j:'), 'J');
  assert.strictEqual(validarLetra('a:'), 'A');
  assert.strictEqual(validarLetra('B'), 'B');
  assert.throws(() => validarLetra('1'), /A: e Z:/);
  assert.strictEqual(urlDaUnidade(1234, '/'), 'http://127.0.0.1:1234/');
  assert.strictEqual(urlDaUnidade(1234, '/Meus Jogos'), 'http://127.0.0.1:1234/Meus%20Jogos/');
  console.log('OK: validação de nome/letra e endereço da unidade');

  // ---- mesclagem entre computadores ----
  const mesclado = mesclarUnidades(
    { principalNome: 'TOP-SDD', principalAt: 1, lista: [{ id: 'u1', nome: 'Jogos', caminho: '/Jogos', at: 1 }] },
    { principalNome: 'Meu HD', principalAt: 10, lista: [{ id: 'u1', nome: 'Games', caminho: '/Games', at: 10 }] },
    { principalNome: 'TOP-SDD', principalAt: 1, lista: [{ id: 'u1', nome: 'Jogos', caminho: '/Jogos', at: 1 }, { id: 'u2', nome: 'Filmes', caminho: '/Filmes', at: 5, apagada: true }] },
  );
  assert.strictEqual(mesclado.principalNome, 'Meu HD');
  assert.strictEqual(mesclado.lista.find((x) => x.id === 'u1').nome, 'Games');
  assert.strictEqual(mesclado.lista.find((x) => x.id === 'u2').apagada, true, 'exclusão vai para o outro PC');
  const idxLocal = new IndexStore(path.join(tmp(), 'indice.json'));
  idxLocal.meta.unidades = { principalNome: 'Meu HD', principalAt: 10, lista: [{ id: 'u1', nome: 'Games', caminho: '/Games', at: 10 }] };
  const junto = mesclarIndices(null, idxLocal.toJSON(), { nodes: [], meta: { unidades: { principalNome: 'TOP-SDD', principalAt: 1, lista: [] } } });
  assert.strictEqual(junto.json.meta.unidades.principalNome, 'Meu HD', 'unidades mesclam no índice');
  assert.strictEqual(junto.igualAoRemoto, false);
  console.log('OK: nomes das unidades mesclam entre PCs');

  // ---- engine: criar, renomear, excluir (montagem simulada) ----
  const dir = tmp();
  let configSalva = null;
  const engine = new Engine({
    dataDir: dir,
    rclonePath: path.join(dir, 'rclone.exe'),
    config: { letter: 'T' },
    saveConfig: (c) => { configSalva = JSON.parse(JSON.stringify(c)); },
    log: () => {},
    onState: () => {},
  });
  engine.server = { port: 9999, active: new Map() };
  const canaisRenomeados = [];
  engine.tg = {
    peer: {},
    criarCanal: async (titulo) => ({ type: 'channel', id: '77', hash: '88' }),
    renomearCanal: async (ref, titulo) => { canaisRenomeados.push([ref.id, titulo]); },
  };
  engine.index.mkdirp('/Jogos', true);
  engine.index.putFile('/Jogos/jogo.iso', { size: 10, parts: [{ msgId: 1, size: 10, chat: { type: 'channel', id: '77', hash: '88' }, dono: true }] });
  engine.index.meta.pastas = { '/jogos': { path: '/Jogos', title: 'Jogos', ref: { type: 'channel', id: '77', hash: '88' }, lastId: 0, at: 1 } };
  engine.index.meta.favoritos = { '/jogos/jogo.iso': { path: '/Jogos/jogo.iso', on: true, at: 1 } };
  // montagem simulada: registra a letra como se o rclone tivesse montado
  engine.montarUnidade = async (id, letra) => {
    const u = listarUnidades(engine.index, engine.config).find((x) => x.id === id);
    engine._montadas.set(id, { letter: letra || u.letra || 'J', mode: 'rclone', nome: u.nome, caminho: u.caminho });
    engine._salvarLetra(id, letra || u.letra || 'J');
    return engine.state();
  };

  await engine.criarUnidade('Jogos', 'J');
  clearTimeout(engine.pastas._timer);
  let unidades = engine.unidades();
  assert.strictEqual(unidades.length, 2, 'principal + Jogos');
  assert.strictEqual(unidades[0].nome, 'TOP-SDD');
  assert.strictEqual(unidades[1].montada, true);
  assert.strictEqual(unidades[1].letra, 'J');
  assert.strictEqual(unidades[1].arquivos, 1, 'pasta existente virou unidade sem mover arquivos');
  await assert.rejects(() => engine.criarUnidade('jogos', 'K'), /Já existe uma unidade/);
  await assert.rejects(() => engine.criarUnidade('Nome: ruim', 'K'), /símbolos/);
  const idJogos = unidades[1].id;

  // renomear extra por completo: pasta, canal, favoritos e letra remontada
  await engine.renomearUnidade(idJogos, 'Games 2026');
  assert.strictEqual(engine.index.get('/Jogos'), null);
  assert.ok(engine.index.get('/Games 2026/jogo.iso'), 'arquivo acompanhou a pasta renomeada');
  assert.strictEqual(engine.index.meta.pastas['/games 2026'].title, 'Games 2026');
  assert.deepStrictEqual(canaisRenomeados, [['77', 'Games 2026']], 'canal do Telegram renomeado junto');
  assert.ok(engine.index.meta.favoritos['/games 2026/jogo.iso'], 'favorito acompanhou o nome novo');
  unidades = engine.unidades();
  assert.strictEqual(unidades[1].nome, 'Games 2026');
  assert.strictEqual(unidades[1].caminho, '/Games 2026');
  assert.strictEqual(unidades[1].montada, true, 'remontou depois de renomear');
  assert.strictEqual(configSalva.unidadeLetras[idJogos], 'J');

  // renomear principal e trocar letra desmontada
  await engine.montarUnidade('principal', 'T');
  await engine.renomearUnidade('principal', 'Meu HD Gigante');
  assert.strictEqual(engine.unidades()[0].nome, 'Meu HD Gigante');
  assert.strictEqual(engine.state().mounted.nome, 'Meu HD Gigante');
  await engine.desmontarUnidade(idJogos);
  await engine.trocarLetraUnidade(idJogos, 'G');
  assert.strictEqual(engine.unidades()[1].letra, 'G');

  // abrir caminho escolhe a unidade mais específica
  engine._montadas.set(idJogos, { letter: 'G', mode: 'rclone', nome: 'Games 2026', caminho: '/Games 2026' });
  assert.deepStrictEqual(engine.destinoNoExplorador('/Games 2026/jogo.iso'), { letra: 'G', rel: '/jogo.iso', nome: 'Games 2026', tam: 11, mountpoint: null });
  assert.strictEqual(engine.destinoNoExplorador('/foto.jpg').letra, 'T');

  // excluir unidade não apaga pasta nem arquivos
  await engine.excluirUnidade(idJogos);
  assert.strictEqual(engine.unidades().length, 1);
  assert.ok(engine.index.get('/Games 2026/jogo.iso'), 'arquivos continuam guardados');
  await assert.rejects(() => engine.excluirUnidade('principal'), /principal não pode ser excluída/);
  console.log('OK: criar, renomear por completo, trocar letra e excluir sem apagar arquivos');

  // ---- WebDAV: raiz da extra mostra 1 EB e pasta-unidade é protegida ----
  const idx2 = new IndexStore(path.join(tmp(), 'indice.json'));
  idx2.mkdirp('/Jogos', true);
  idx2.putFile('/Jogos/a.txt', { size: 3, parts: [{ msgId: 1, size: 3 }] });
  const storage = {
    novoEnvio: () => ({ escrever: async () => {}, concluir: async () => ({ msgId: 9, size: 0 }), cancelar() {} }),
    async *readRange() { yield Buffer.from('abc'); },
    deleteMessages: async () => {},
  };
  const server = new DriveServer({
    index: idx2, storage,
    ganchos: { nomeRaiz: () => 'Meu HD Gigante', ehRaizUnidade: (p) => p.toLowerCase() === '/jogos' },
  });
  const port = await server.listen(0);
  try {
    let r = await pedir(port, 'PROPFIND', '/', { headers: { Depth: '0' } });
    assert.ok(r.body.includes('<D:displayname>Meu HD Gigante</D:displayname>'), 'principal renomeada aparece no WebDAV');
    r = await pedir(port, 'PROPFIND', '/Jogos', { headers: { Depth: '0' } });
    assert.ok(r.body.includes(`<D:quota-available-bytes>${CAPACIDADE - 3}</D:quota-available-bytes>`), 'unidade extra mostra 1 EB');
    r = await pedir(port, 'DELETE', '/Jogos');
    assert.strictEqual(r.status, 403, 'não apaga a pasta de uma unidade pelo Explorador');
    assert.ok(idx2.get('/Jogos/a.txt'));
    r = await pedir(port, 'MOVE', '/Jogos', { headers: { Destination: `http://127.0.0.1:${port}/Pasta/Jogos` } });
    assert.strictEqual(r.status, 403, 'unidade não sai da raiz');
    r = await pedir(port, 'MOVE', '/Jogos', { headers: { Destination: `http://127.0.0.1:${port}/Games` } });
    assert.ok([201, 204].includes(r.status), 'renomear a pasta na raiz continua permitido');
    assert.ok(idx2.get('/Games/a.txt'));
    // data de modificação de verdade (instalador/Steam conferem a data)
    r = await pedir(port, 'PROPPATCH', '/Games/a.txt', {
      headers: { 'Content-Type': 'application/xml' },
      body: '<?xml version="1.0"?><D:propertyupdate xmlns:D="DAV:"><D:set><D:prop><D:getlastmodified>2020-01-02T03:04:05Z</D:getlastmodified></D:prop></D:set></D:propertyupdate>',
    });
    assert.strictEqual(r.status, 207);
    assert.strictEqual(idx2.get('/Games/a.txt').mtime, Date.parse('2020-01-02T03:04:05Z'), 'PROPPATCH grava a data do arquivo');
  } finally {
    await server.close();
  }
  console.log('OK: WebDAV com nome novo, 1 EB na extra e proteção da pasta-unidade');

  // ---- modo nativo (net use): Digest com usuário top-sdd + token como senha ----
  const server2 = new DriveServer({ index: idx2, storage, token: 'segredo-teste' });
  const port2 = await server2.listen(0);
  try {
    const md5 = (x) => crypto.createHash('md5').update(x).digest('hex');
    let r = await pedir(port2, 'PROPFIND', '/', { headers: { Depth: '0' } });
    assert.strictEqual(r.status, 401, 'sem credencial não entra');
    r = await pedir(port2, 'PROPFIND', '/', { headers: { Depth: '0', Authorization: 'Bearer segredo-teste' } });
    assert.strictEqual(r.status, 207, 'rclone continua entrando com Bearer');
    // desafio Digest -> resposta como o cliente WebDAV do Windows monta
    const desafio = await new Promise((resolve, reject) => {
      http.request({ host: '127.0.0.1', port: port2, method: 'PROPFIND', path: '/' }, (res) => { res.resume(); res.on('end', () => resolve(res.headers['www-authenticate'])); }).on('error', reject).end();
    });
    const nonce = /nonce="([^"]+)"/.exec([].concat(desafio).join(' '))[1];
    const ha1 = md5('top-sdd:TOP-SDD:segredo-teste');
    const ha2 = md5('PROPFIND:/');
    const resposta = md5(`${ha1}:${nonce}:00000001:abc123:auth:${ha2}`);
    const digest = `Digest username="top-sdd", realm="TOP-SDD", nonce="${nonce}", uri="/", qop=auth, nc=00000001, cnonce="abc123", response="${resposta}", algorithm=MD5`;
    r = await pedir(port2, 'PROPFIND', '/', { headers: { Depth: '0', Authorization: digest } });
    assert.strictEqual(r.status, 207, 'net use entra com Digest (sem prompt de usuário)');
    const errada = digest.replace(resposta, md5('senha-errada'));
    r = await pedir(port2, 'PROPFIND', '/', { headers: { Depth: '0', Authorization: errada } });
    assert.strictEqual(r.status, 401, 'Digest com senha errada não entra');
  } finally {
    await server2.close();
  }
  console.log('OK: modo nativo autentica com Digest, sem pedir usuário na tela');

  console.log('\nTODOS OS TESTES DE UNIDADES PASSARAM');
})().catch((e) => { console.error('FALHOU:', e); process.exit(1); });
