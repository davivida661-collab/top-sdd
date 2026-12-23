'use strict';
// Testes do TOP-SDD: capacidade, lixeira, versões, biblioteca, pastas
// inteligentes, favoritos, saúde do índice, catálogo e perfis de velocidade.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { IndexStore, PASTA_LIXEIRA, PASTA_VERSOES, PASTA_INTELIGENTE } = require('../src/index-store');
const { DriveServer, CAPACIDADE } = require('../src/webdav');
const biblioteca = require('../src/biblioteca');
const { mesclarIndices } = require('../src/sync');
const { Pastas } = require('../src/pastas');
const { TelegramStorage, CHANNEL_TITLE } = require('../src/telegram');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'top-sdd-test-'));
const pedir = (port, method, p, { body, headers } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: encodeURI(p), headers }, (res) => {
    const ch = [];
    res.on('data', (c) => ch.push(c));
    res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(ch).toString('utf8'), headers: res.headers }));
  });
  req.on('error', reject);
  if (body !== undefined) req.write(body);
  req.end();
});

(async () => {
  // ---- índice: estatísticas, batch, .bak e compatibilidade ----
  const dir = tmp();
  const index = new IndexStore(path.join(dir, 'indice.json'));
  index.mkdirp('/Filmes', true);
  index.putFile('/Filmes/ação 2026.mp4', { size: 100, parts: [{ msgId: 1, size: 100 }] });
  index.putFile('/Filmes/copia.mp4', { size: 100, parts: [{ msgId: 1, size: 100 }] });
  index.putFile('/foto praia.jpg', { size: 50, parts: [{ msgId: 2, size: 50 }] });
  let st = index.stats();
  assert.strictEqual(st.files, 3);
  assert.strictEqual(st.bytes, 250, 'bytes lógicos contam cópias');
  assert.strictEqual(st.totalBytes, 150, 'bytes no Telegram não contam mensagem compartilhada 2x');
  assert.strictEqual(index.toJSON().app, 'top-sdd');
  assert.strictEqual(index.toJSON().compat, 'xerife-teledisco');
  index.saveNow();
  index.putFile('/novo.txt', { size: 3, parts: [{ msgId: 3, size: 3 }] });
  index.saveNow();
  assert.ok(fs.existsSync(path.join(dir, 'indice.json.bak')), 'índice mantém .bak');
  fs.writeFileSync(path.join(dir, 'indice.json'), '{corrompido');
  const recuperado = new IndexStore(path.join(dir, 'indice.json'));
  assert.strictEqual(recuperado.load(), true, 'load recupera do .bak');
  assert.ok(recuperado.get('/foto praia.jpg'));
  console.log('OK: índice TOP-SDD, estatísticas únicas e recuperação pelo .bak');

  // ---- biblioteca: busca, favoritos, análise, saúde, catálogo, inteligentes ----
  const busca = biblioteca.buscar(index, { texto: 'acao filme' });
  assert.strictEqual(busca.total, 1, 'busca ignora acento e aceita vários termos');
  assert.strictEqual(biblioteca.buscar(index, { categoria: 'Fotos' }).total, 1);
  biblioteca.alternarFavorito(index, '/foto praia.jpg');
  assert.strictEqual(biblioteca.buscar(index, { favoritos: true }).total, 1);
  const analise = biblioteca.analisar(index);
  assert.strictEqual(analise.favoritos, 1);
  assert.ok(analise.categorias.some((c) => c.nome === 'Vídeos' && c.arquivos === 2));
  assert.strictEqual(analise.compartilhados, 1);
  assert.strictEqual(analise.economiaCompartilhada, 100);
  assert.strictEqual(biblioteca.verificar(index).ok, true);
  assert.ok(biblioteca.catalogo(index, 'csv').includes('foto praia.jpg'));
  assert.strictEqual(JSON.parse(biblioteca.catalogo(index, 'json')).app, 'top-sdd');
  const inteligente = biblioteca.reconstruirInteligente(index);
  assert.ok(inteligente.arquivos >= 3);
  assert.ok(index.get(`${PASTA_INTELIGENTE}/Fotos/foto praia.jpg`));
  assert.ok(index.get(`${PASTA_INTELIGENTE}/Favoritos/foto praia.jpg`));
  assert.ok(index.get(`${PASTA_INTELIGENTE}/Maiores/Filmes/ação 2026.mp4`));
  st = index.stats();
  assert.strictEqual(st.files, 4, 'pastas inteligentes não inflam a contagem principal');
  assert.ok(st.inteligente.files > 0);
  console.log('OK: biblioteca, favoritos, catálogo, saúde e pastas inteligentes');

  // favoritos mesclam entre computadores
  const local = index.toJSON();
  const remoto = JSON.parse(JSON.stringify(local));
  remoto.meta.favoritos = { '/filmes/copia.mp4': { path: '/Filmes/copia.mp4', on: true, at: Date.now() + 1000 } };
  const mesclado = mesclarIndices(null, local, remoto);
  assert.strictEqual(mesclado.json.app, 'top-sdd');
  assert.ok(mesclado.json.meta.favoritos['/foto praia.jpg'].on);
  assert.ok(mesclado.json.meta.favoritos['/filmes/copia.mp4'].on);
  console.log('OK: favoritos e marca top-sdd na mesclagem entre PCs');

  // pastas internas nunca viram canal
  const pastas = new Pastas({ index, log: () => {}, tg: null });
  assert.strictEqual(pastas.topo(`${PASTA_LIXEIRA}/x.txt`), null);
  assert.strictEqual(pastas.topo(`${PASTA_VERSOES}/x.txt`), null);
  assert.strictEqual(pastas.topo(`${PASTA_INTELIGENTE}/Fotos/x.jpg`), null);
  assert.strictEqual(pastas.topo('/Filmes/x.mp4'), '/Filmes');
  console.log('OK: pastas internas protegidas de virar canal');

  // ---- WebDAV: 1 EB, versões, lixeira e Depth infinity ----
  assert.strictEqual(CAPACIDADE, 1024 ** 6);
  assert.strictEqual(CHANNEL_TITLE, 'TOP-SDD');
  const dir2 = tmp();
  const idx2 = new IndexStore(path.join(dir2, 'indice.json'));
  let proxMsg = 100;
  const apagadas = [];
  const dados = new Map();
  const storage = {
    novoEnvio({ tamanho }) {
      const partes = [];
      return {
        async escrever(buf) { partes.push(Buffer.from(buf)); },
        async concluir() {
          const buf = Buffer.concat(partes);
          const msgId = proxMsg++;
          dados.set(msgId, buf);
          return { msgId, size: buf.length };
        },
        cancelar() {},
      };
    },
    async *readRange(part, start, end) { yield dados.get(part.msgId).subarray(start, end + 1); },
    async deleteMessages(ids) { apagadas.push(...ids); ids.forEach((id) => dados.delete(id)); },
  };
  const server = new DriveServer({ index: idx2, storage, partSize: 4 });
  const port = await server.listen(0);
  try {
    let r = await pedir(port, 'PROPFIND', '/', { headers: { Depth: '0' } });
    assert.strictEqual(r.status, 207);
    assert.ok(r.body.includes('<D:displayname>TOP-SDD</D:displayname>'));
    assert.ok(r.body.includes(`<D:quota-available-bytes>${CAPACIDADE}</D:quota-available-bytes>`), 'capacidade de 1 EB');

    r = await pedir(port, 'PUT', '/doc.txt', { body: 'versao um', headers: { 'Content-Length': '9' } });
    assert.ok([201, 204].includes(r.status), 'PUT inicial: ' + r.status);
    assert.strictEqual(idx2.get('/doc.txt').parts.length, 3, 'parte pequena configurável divide o arquivo');
    r = await pedir(port, 'PUT', '/doc.txt', { body: 'versao dois!', headers: { 'Content-Length': '12' } });
    assert.ok([201, 204].includes(r.status));
    const versoes = idx2.descendentes(PASTA_VERSOES).filter((n) => n.type === 'file');
    assert.strictEqual(versoes.length, 1, 'substituir guarda a versão anterior');
    assert.strictEqual(versoes[0].size, 9);
    assert.deepStrictEqual(apagadas, [], 'versão guardada não apaga mensagens do Telegram');

    r = await pedir(port, 'DELETE', '/doc.txt');
    assert.strictEqual(r.status, 204);
    assert.strictEqual(idx2.get('/doc.txt'), null);
    const lixo = idx2.descendentes(PASTA_LIXEIRA).filter((n) => n.type === 'file');
    assert.strictEqual(lixo.length, 1, 'apagar move para a lixeira');
    assert.deepStrictEqual(apagadas, [], 'lixeira não apaga mensagens do Telegram');

    r = await pedir(port, 'DELETE', lixo[0].path);
    assert.strictEqual(r.status, 204);
    assert.ok(apagadas.length > 0, 'apagar dentro da lixeira é definitivo');

    await pedir(port, 'MKCOL', '/Pasta');
    await pedir(port, 'PUT', '/Pasta/a.txt', { body: 'abc', headers: { 'Content-Length': '3' } });
    r = await pedir(port, 'PROPFIND', '/', { headers: { Depth: 'infinity' } });
    assert.ok(r.body.includes('/Pasta/a.txt'), 'Depth infinity lista descendentes');
  } finally {
    await server.close();
  }
  console.log('OK: WebDAV 1 EB, partes, versões, lixeira e Depth infinity');

  // ---- 1.3.0: Steam sem "privilégios ausentes" ----
  {
    const { ehSteamTemporario, ehSteam } = require('../src/webdav');
    assert.ok(ehSteamTemporario('/SteamLibrary/steamapps/downloading/292030/file.pak'));
    assert.ok(ehSteamTemporario('/steamapps/temp/x'));
    assert.ok(!ehSteamTemporario('/steamapps/common/The Witcher 3/file.pak'), 'jogo instalado mantém lixeira');
    assert.ok(ehSteam('/steamapps/appmanifest_292030.acf'));
    const dir3 = tmp(); const idx3 = new IndexStore(path.join(dir3, 'i.json'));
    const srv3 = new DriveServer({ index: idx3, storage, partSize: 1024 });
    const port3 = await srv3.listen(0);
    try {
      await pedir(port3, 'PUT', '/steamapps/downloading/292030/a.pak', { body: '12345', headers: { 'Content-Length': '5' } });
      let r = await pedir(port3, 'PROPFIND', '/steamapps/downloading/292030/a.pak', { headers: { Depth: '0' } });
      assert.ok(r.body.includes('<Z:Win32FileAttributes>00000080</Z:Win32FileAttributes>'), 'arquivo normal, sem readonly');
      assert.ok(!r.body.includes('00000001'), 'nunca atributo somente-leitura');
      // MOVE para pasta destino ainda inexistente (downloading -> common novo)
      r = await pedir(port3, 'MOVE', '/steamapps/downloading/292030/a.pak', { headers: { Destination: 'http://127.0.0.1/steamapps/common/Witcher3/a.pak' } });
      assert.ok([201, 204].includes(r.status), 'rename Steam cria pasta destino: ' + r.status);
      assert.ok(idx3.get('/steamapps/common/Witcher3/a.pak'));
      // apagar temporário da Steam é definitivo, não vai para lixeira
      await pedir(port3, 'PUT', '/steamapps/downloading/292030/b.tmp', { body: 'xy', headers: { 'Content-Length': '2' } });
      const antes = apagadas.length;
      r = await pedir(port3, 'DELETE', '/steamapps/downloading/292030/b.tmp');
      assert.strictEqual(r.status, 204);
      assert.strictEqual(idx3.descendentes(PASTA_LIXEIRA).filter((n) => n.type === 'file').length, 0, 'temporário Steam fora da lixeira');
      assert.ok(apagadas.length > antes, 'temporário Steam apaga de verdade');
      // regravar .acf não gera versão
      await pedir(port3, 'PUT', '/steamapps/appmanifest_292030.acf', { body: 'um', headers: { 'Content-Length': '2' } });
      await pedir(port3, 'PUT', '/steamapps/appmanifest_292030.acf', { body: 'dois', headers: { 'Content-Length': '4' } });
      assert.strictEqual(idx3.descendentes(PASTA_VERSOES).filter((n) => n.type === 'file').length, 0, 'steamapps sem versões a cada regravação');
      // PROPPATCH Win32LastModifiedTime vale; readonly é ignorado
      r = await pedir(port3, 'PROPPATCH', '/steamapps/appmanifest_292030.acf', { body: '<?xml version="1.0"?><D:propertyupdate xmlns:D="DAV:" xmlns:Z="urn:schemas-microsoft-com:"><D:set><D:prop><Z:Win32FileAttributes>00000001</Z:Win32FileAttributes><Z:Win32LastModifiedTime>Wed, 01 Jan 2025 00:00:00 GMT</Z:Win32LastModifiedTime></D:prop></D:set></D:propertyupdate>' });
      assert.strictEqual(r.status, 207);
      assert.strictEqual(idx3.get('/steamapps/appmanifest_292030.acf').mtime, Date.parse('2025-01-01T00:00:00Z'), 'data Win32 aplicada');
    } finally { await srv3.close(); }
    console.log('OK: 1.3.0 Steam privilégios (Win32 sem readonly, rename, temporário definitivo)');
  }

  // ---- perfis de velocidade ----
  const tg = new TelegramStorage({ apiId: 12345, apiHash: '0123456789abcdef0123456789abcdef', session: '', velocidade: 'turbo' });
  assert.strictEqual(tg.uploadParalelo, 12);
  assert.strictEqual(tg.downloadParalelo, 8);
  tg.setVelocidade('maximo');
  assert.strictEqual(tg.uploadParalelo, 16);
  tg.setVelocidade('qualquer-coisa');
  assert.strictEqual(tg.velocidade, 'equilibrado');
  await tg.disconnect().catch(() => {});
  console.log('OK: perfis de velocidade');

  // ---- 1.2.8: montagem rápida para instalar + pacote enxuto ----
  const { argsMontagem, perfilMontagem } = require('../src/mount');
  const baseArgs = { alvo: 'T:', letter: 'T', port: 1234, token: 't', label: 'TOP-SDD', comCache: true, caminho: '/', cacheDir: '/cache', conf: '/cache/rclone-vazio.conf' };
  const eq = argsMontagem({ ...baseArgs, velocidade: 'equilibrado' });
  assert.ok(eq.includes('--transfers=4') && eq.includes('--checkers=16') && eq.includes('--vfs-write-back=5s') && eq.includes('--umask=000'), '1.3.0 equilibrado: write-back curto (Steam renomeia sem arquivo preso) + umask 000');
  const mx = argsMontagem({ ...baseArgs, velocidade: 'maximo' });
  assert.ok(mx.includes('--transfers=12') && mx.includes('--checkers=32') && mx.includes('--buffer-size=32M'), 'máximo com teto seguro');
  const legado = argsMontagem({ ...baseArgs, velocidade: 'turbo', legado: true });
  assert.ok(legado.includes('--transfers=8') && legado.includes('--checkers=24') && legado.includes('--vfs-write-back=5s') && legado.includes('--dir-cache-time=15m') && legado.includes('--attr-timeout=60s') && !legado.includes('--umask=000'), 'reserva = flags exatas da 1.3.0');
  // ---- 1.3.1: ACL de verdade no Windows + Steam como administrador ----
  const win = argsMontagem({ ...baseArgs, velocidade: 'equilibrado', rede: true, ehWindows: true });
  assert.ok(win.includes('FileSecurity=D:P(A;;FA;;;WD)'), '1.3.1: controle total para Todos (inclui SYSTEM/admin da Steam)');
  const winLegado = argsMontagem({ ...baseArgs, velocidade: 'equilibrado', rede: false, ehWindows: true, legado: true });
  assert.ok(!winLegado.some((a) => a.startsWith('FileSecurity=')), 'reserva 1.3.0 sem FileSecurity (WinFsp antigo não perde a unidade)');
  // ---- 1.3.2: disco local (pendrive/disco do PC), não unidade de rede ----
  const winLocal = argsMontagem({ ...baseArgs, velocidade: 'equilibrado', rede: false, ehWindows: true });
  assert.ok(!winLocal.includes('--network-mode'), '1.3.2: sem --network-mode = disco fixo local no Windows');
  assert.ok(winLocal.includes('FileSecurity=D:P(A;;FA;;;WD)') && winLocal.includes('--umask=000') && winLocal.includes('FileSystemName=NTFS'), '1.3.2 local mantém ACL total, umask e NTFS');
  assert.ok(!winLocal.some((a) => a.startsWith('--volname=TOP-SDD-')), '1.3.2 local: sem nome de compartilhamento de rede');
  assert.ok(win.includes('--network-mode'), 'reserva 1.3.1: modo rede');
  console.log('OK: 1.3.2 disco local, reserva rede 1.3.1');
  const { interpretarSteamElevado } = require('../src/mount');
  assert.strictEqual(interpretarSteamElevado('ELEVADO\r\n'), true);
  assert.strictEqual(interpretarSteamElevado(''), false);
  console.log('OK: 1.3.1 Steam privilégios (FileSecurity + aviso Steam admin)');
  // ---- 1.2.9: Steam sem enxurrada de listagem nem download de 16M por arquivo pequeno ----
  assert.ok(eq.includes('--dir-cache-time=5m') && eq.includes('--attr-timeout=30s') && eq.includes('--vfs-read-chunk-size=1M') && eq.includes('--vfs-cache-poll-interval=1m'), 'equilibrado: cache de pasta/atributo em minutos, leitura pequena');
  assert.ok(mx.includes('--dir-cache-time=30m') && mx.includes('--vfs-write-back=10s') && mx.includes('--vfs-read-chunk-size=4M'), 'máximo: dir-cache longo, write-back curto');
  console.log('OK: 1.2.9 Steam na unidade');
  assert.strictEqual(perfilMontagem('qualquer-coisa').transfers, 4, 'velocidade desconhecida cai no equilibrado');
  const pkg = require('../package.json');
  assert.deepStrictEqual(pkg.build.electronLanguages, ['pt-BR', 'pt_BR', 'en-US', 'en'], 'só pt-BR + inglês no instalador');
  assert.ok(!pkg.build.extraResources, 'sem vendor global para todas as plataformas');
  assert.deepStrictEqual(pkg.build.win.extraResources[0].filter, ['rclone.exe', 'winfsp.msi', 'LICENSE*']);
  for (const plat of ['linux', 'mac']) {
    assert.deepStrictEqual(pkg.build[plat].extraResources[0].filter, ['rclone', 'LICENSE-rclone.txt'], plat + ' sem pacote Windows');
  }
  console.log('OK: 1.2.8 montagem rápida e pacote por plataforma');

  console.log('\nTODOS OS TESTES TOP-SDD PASSARAM');
})().catch((e) => { console.error('FALHOU:', e); process.exit(1); });
