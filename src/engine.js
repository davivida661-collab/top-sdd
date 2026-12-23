'use strict';
// Liga tudo: Telegram + índice + servidor local + montagem da unidade.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { IndexStore } = require('./index-store');
const { TelegramStorage } = require('./telegram');
const { DriveServer, CAPACIDADE } = require('./webdav');
const biblioteca = require('./biblioteca');
const { PASTA_LIXEIRA, PASTA_VERSOES, PASTA_INTELIGENTE } = require('./index-store');
const { Mounter, winfspInstalled, freeLetters, limparCacheAntigo, steamElevado } = require('./mount');
const { lerChaveEmbutida } = require('./chave-api');
const QRCode = require('qrcode');
const { importarConversas, mesclarIndices } = require('./sync');
const { Pastas } = require('./pastas');
const { Miniaturas } = require('./miniaturas');
const cifra = require('./cifra');
const { ID_PRINCIPAL, validarNomeUnidade, validarLetra, metaUnidades, listarUnidades, acharUnidade, nomeEmUso, novoId } = require('./unidades');
const { keyOf: chaveCaminho, baseOf: nomeBase } = require('./index-store');

function normalizaTelefone(p) {
  let s = String(p || '').trim();
  const temMais = s.startsWith('+') || s.startsWith('00');
  let d = s.replace(/[^0-9]/g, '');
  if (s.startsWith('00')) d = d.slice(2);
  if (!temMais) { d = d.replace(/^0+/, ''); if (d.length === 10 || d.length === 11) d = '55' + d; }
  // Brasil: tira o 0 antes do DDD (+55 0 92 ...) e confere o formato
  if (d.startsWith('55')) {
    d = '55' + d.slice(2).replace(/^0+/, '');
    const resto = d.slice(2);
    if (resto.length !== 10 && resto.length !== 11) throw new Error('Número incompleto. Digite DDD + número, ex.: +55 00 00000-0000');
  }
  if (d.length < 8) throw new Error('Número incompleto. Digite DDD + número, ex.: +55 00 00000-0000');
  return '+' + d;
}

const comTempo = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('tempo esgotado')), ms))]);

class Engine {
  /**
   * @param {object} o
   * @param {string} o.dataDir  pasta de dados (índice, cache, temporários)
   * @param {string} o.rclonePath
   * @param {(cfg:object)=>void} o.saveConfig  persiste config (segredos já cifrados pelo main)
   * @param {object} o.config   config atual {apiId, apiHash, session, channel, letter, cacheSizeGB, lastBackupMsgId}
   */
  constructor({ dataDir, rclonePath, config, saveConfig, log, onState }) {
    this.dataDir = dataDir;
    this.config = config || {};
    this.saveConfig = saveConfig || (() => {});
    // Armazenamento em cache no disco virou o padrão (pedido do Davi): quem
    // atualiza entra no modo cache uma vez; depois pode voltar ao direto em
    // Opções e a escolha fica guardada.
    if (!this.config.modoCachePadrao) {
      this.config.modoCachePadrao = true;
      this.config.modoEnvio = 'cache';
      try { this.saveConfig(this.config); } catch {}
    }
    this.logLines = [];
    this.log = (...a) => {
      const line = `[${new Date().toLocaleTimeString('pt-BR')}] ` + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
      this.logLines.push(line); if (this.logLines.length > 2000) this.logLines.shift();
      if (log) log(line);
      this._emit();
    };
    this.onState = onState || (() => {});
    this.tg = null;
    this.index = new IndexStore(path.join(dataDir, 'indice.json'));
    this.server = null;
    this.rclonePath = rclonePath;
    this.mounter = new Mounter({ rclonePath, cacheDir: path.join(this._pastaCache(), 'cache'), log: this.log });
    this.mounters = new Map([[ID_PRINCIPAL, this.mounter]]); // id da unidade -> Mounter
    this._montadas = new Map(); // id -> {letter, mode, nome, caminho} do que está montado agora
    this._letrasEmMontagem = new Set(); // letras reservadas por montagens em andamento (paralelas)
    this.mounter.onUnexpectedExit = () => this._aoDesmontarInesperado(ID_PRINCIPAL);
    this.miniaturas = new Miniaturas({ dir: dataDir, index: this.index, letra: () => (this.mounter.mode === 'rclone' ? this.mounter.letter : null), log: this.log, onChange: () => this._emit() });
    this.user = null;
    // reconectando | desconectado | aguardando-qr | aguardando-codigo | aguardando-senha | conectado | montado
    this.status = this.config.session && this._api() ? 'reconectando' : 'desconectado';
    this._backupTimer = null;
    this._backingUp = false;
    this.index.onChange = () => { this._scheduleBackup(); this._emit(); };
    this.pastas = new Pastas(this);
  }

  /** Onde ficam os caches (padrão: pasta de dados; a pessoa pode escolher outro disco em Opções). */
  _pastaCache() { return this.config.pastaCache || this.dataDir; }
  /** Modo de armazenamento: 'cache' (padrão, guarda no disco) | 'direto' (nada no disco). */
  _modoEnvio() { return this.config.modoEnvio === 'direto' ? 'direto' : 'cache'; }
  _limitePrevias() { const mb = this.config.cachePreviasMB; return mb === undefined || mb === null ? 1024 : Math.max(0, Number(mb) || 0); }

  async refreshLetters() { this._letters = await freeLetters([...this._montadas.values()].map((m) => m.letter)); this._emit(); return this._letters; }

  _emit() {
    clearTimeout(this._emitT);
    steamElevado().then((v) => { if (v !== !!this._steamElevado) { this._steamElevado = v; if (v) this.log('Steam aberta como administrador: ela não enxerga a letra da unidade. Feche a Steam e abra sem administrador para instalar jogos na unidade.'); this._emit(); } }).catch(() => {});
    this._emitT = setTimeout(() => this.onState(this.state()), 100);
  }

  state() {
    const s = this.index.stats();
    return {
      status: this.status,
      semRede: !!this._semRede,
      user: this.user,
      hasApi: !!this._api(),
      phone: this._phone || '',
      qr: this.qr,
      channel: this.config.channel ? { title: this.config.channel.title } : null,
      mounted: this._montadas.has(ID_PRINCIPAL) ? { id: ID_PRINCIPAL, nome: this._montadas.get(ID_PRINCIPAL).nome, letter: this._montadas.get(ID_PRINCIPAL).letter, mode: this._montadas.get(ID_PRINCIPAL).mode } : null,
      unidades: this._unidadesInfo(s),
      letter: (this.config.unidadeLetras && this.config.unidadeLetras[ID_PRINCIPAL]) || this.config.letter || 'T',
      cacheSizeGB: this.config.cacheSizeGB || 50,
      capacidade: CAPACIDADE,
      lixeira: this.config.lixeira !== false,
      versoes: this.config.versoes !== false,
      velocidade: ['turbo', 'maximo'].includes(this.config.velocidade) ? this.config.velocidade : 'equilibrado',
      parteGB: this._parteGB(),
      modoEnvio: this._modoEnvio(),
      pastaCache: this._pastaCache(),
      cachePreviasMB: this._limitePrevias(),
      cifra: this._cifraInfo(),
      freeLetters: this._letters || [],
      winfsp: winfspInstalled(),
      steamElevado: !!this._steamElevado,
      rclone: this.mounter.hasRclone(),
      stats: s,
      activity: this._atividadeVisivel(),
      log: this.logLines.slice(-300),
      dataDir: this.dataDir,
      sync: this._syncInfo(),
      previas: this.tg && this.tg.previas ? this.tg.previas.info() : null,
      miniaturas: { ...this.miniaturas.info(), ligado: this.config.miniaturas !== false },
    };
  }

  /**
   * Transferências mostradas na tela. Leituras pequenas (o Windows montando ícones/miniaturas e o
   * pré-carregador) ficam ocultas: só aparece download de verdade (cópia, abrir arquivo grande).
   */
  _atividadeVisivel() {
    if (!this.server) return [];
    const mini = this.miniaturas.atual ? this.miniaturas.atual.split('/').pop() : null;
    return [...this.server.active.values()].filter((a) => a.type !== 'baixando' || (a.name !== mini && a.done >= 8 * 1024 * 1024));
  }

  _newClient(session) {
    if (this.tg) this.tg.disconnect();
    const k = this._api();
    if (!k) throw new Error('Chave do app não configurada.');
    const lim = this._limitePrevias();
    this.tg = new TelegramStorage({ apiId: k.apiId, apiHash: k.apiHash, session: session === undefined ? this.config.session : session, log: this.log, velocidade: this.config.velocidade, cacheDir: lim > 0 ? path.join(this._pastaCache(), 'previas') : null });
    if (this.tg.previas) this.tg.previas.limite = lim * 1024 * 1024;
    this._carregarChave();
  }

  // ---------- Criptografia opcional dos arquivos ----------
  _carregarChave() {
    if (!this.tg) return;
    this.tg.chave = null;
    if (!this.config.chaveCifra) return;
    try {
      const k = Buffer.from(this.config.chaveCifra, 'base64');
      const cofre = this.index.meta.cifra;
      if (k.length === 32 && (!cofre || !cofre.id || cofre.id === cifra.idChave(k))) this.tg.chave = k;
    } catch {}
  }

  _cifraInfo() {
    const cofre = this.index.meta.cifra;
    const temChave = !!(this.tg && this.tg.chave);
    return { ligado: !!this.config.cifrar && temChave, existe: !!cofre, desbloqueada: temChave, precisaSenha: !!cofre && !temChave };
  }

  _guardarChave(k) {
    this.config.chaveCifra = k.toString('base64');
    if (this.tg) this.tg.chave = k;
  }

  /** Liga a criptografia dos próximos envios. 1ª vez cria a chave; depois só confere a senha. */
  async ligarCifra(senha) {
    if (!this.tg) throw new Error('Conecte ao Telegram primeiro.');
    await this.buscarMudancas().catch(() => {}); // outro PC pode já ter criado a chave
    let k;
    if (this.index.meta.cifra && this.tg.chave && !senha) k = this.tg.chave; // já desbloqueada neste PC
    else if (this.index.meta.cifra) k = cifra.abrirCofre(this.index.meta.cifra, senha);
    else {
      const r = cifra.criarCofre(senha);
      k = r.chave;
      this.index.meta.cifra = r.cofre;
      this.index.changed();
      this.log('Chave de criptografia criada. Guarde a senha: sem ela ninguém abre os arquivos cifrados.');
    }
    this._guardarChave(k);
    this.config.cifrar = true;
    this.saveConfig(this.config);
    this.log('Criptografia ligada: os próximos arquivos enviados vão cifrados.');
    this._emit();
    return this._cifraInfo();
  }

  desligarCifra() {
    this.config.cifrar = false;
    this.saveConfig(this.config);
    this.log('Criptografia desligada para os próximos envios (os arquivos já cifrados continuam abrindo).');
    this._emit();
    return this._cifraInfo();
  }

  /** Outro computador: digita a senha para abrir os arquivos cifrados. */
  desbloquearCifra(senha) {
    if (!this.index.meta.cifra) throw new Error('Nenhum arquivo cifrado nesta conta.');
    this._guardarChave(cifra.abrirCofre(this.index.meta.cifra, senha));
    this.saveConfig(this.config);
    this.log('Senha de criptografia aceita: os arquivos cifrados já abrem neste computador.');
    this._emit();
    return this._cifraInfo();
  }

  trocarSenhaCifra(atual, nova) {
    if (!this.index.meta.cifra) throw new Error('A criptografia ainda não foi ligada.');
    const k = cifra.abrirCofre(this.index.meta.cifra, atual);
    this.index.meta.cifra = cifra.embrulhar(k, nova);
    this.index.changed();
    this._guardarChave(k);
    this.saveConfig(this.config);
    this.log('Senha de criptografia trocada.');
    this._emit();
    return this._cifraInfo();
  }

  /** Chave própria (avançado) tem prioridade; senão usa a embutida no app. */
  _api() {
    if (this.config.apiId && this.config.apiHash) return { apiId: this.config.apiId, apiHash: this.config.apiHash };
    return lerChaveEmbutida();
  }

  // ---------- Login por QR Code ----------
  async startQr() {
    if (this._qrCancel) return; // já rodando
    if (this.status === 'reconectando') return; // ainda entrando com o login salvo
    const cancel = { cancelled: false };
    this._qrCancel = cancel;
    try {
      this._newClient('');
      await this.tg.connect();
      this.status = 'aguardando-qr';
      this._emit();
      const r = await this.tg.qrLogin(async (url, expires) => {
        if (cancel.cancelled) return;
        const dataUrl = await QRCode.toDataURL(url, { margin: 1, width: 320, color: { dark: '#04121a', light: '#ffffff' } });
        this.qr = { dataUrl, expires };
        this._emit();
      }, cancel);
      this.qr = null;
      if (r.needPassword) { this.status = 'aguardando-senha'; this._emit(); return r; }
      await this._afterLogin();
      return r;
    } catch (e) {
      this.qr = null;
      if (e.cancelled) return { cancelled: true };
      if (this.status === 'aguardando-qr') this.status = 'desconectado';
      this._emit();
      throw e;
    } finally {
      if (this._qrCancel === cancel) this._qrCancel = null;
    }
  }

  cancelQr() {
    const c = this._qrCancel;
    if (!c) return;
    c.cancelled = true;
    if (c.wake) c.wake();
    this._qrCancel = null;
    this.qr = null;
    if (this.status === 'aguardando-qr') this.status = 'desconectado';
    this._emit();
  }

  /**
   * Ao abrir o app: entra com o login salvo. Sem internet (PC acabou de ligar), tenta de novo sozinho
   * até conseguir. Só pede login de novo se o Telegram disser que a sessão foi encerrada.
   */
  async resume() {
    if (!this._api() || !this.config.session) { this.log(`Sem login salvo (chave: ${this._api() ? 'ok' : 'falta'}, sessão: ${this.config.session ? 'ok' : 'vazia'}). Mostrando login.`); this.status = 'desconectado'; this._emit(); return false; }
    this.log('Entrando com o login salvo...');
    this.status = 'reconectando';
    this._emit();
    for (let t = 0; this.status === 'reconectando'; t++) {
      try {
        this._newClient();
        await comTempo(this.tg.connect(), 25000);
        const r = await comTempo(this.tg.sessaoValida(), 25000);
        if (r === false) {
          this.log('O Telegram encerrou esta sessão (removida em Dispositivos?). Entre de novo.');
          this.config.session = ''; this.saveConfig(this.config);
          this.status = 'desconectado'; this._emit();
          return false;
        }
        if (this.status !== 'reconectando') return false;
        await this._afterLogin();
        return true;
      } catch (e) {
        if (this.status !== 'reconectando') return false;
        const seg = Math.min(5 * (t + 1), 30);
        this._semRede = true;
        this.log(`Sem conexão com o Telegram (${e.errorMessage || e.message}). Tentando de novo em ${seg}s...`);
        this._emit();
        await new Promise((res) => { this._acordar = res; setTimeout(res, seg * 1000); });
      } finally { this._semRede = this.status === 'reconectando' && this._semRede; }
    }
    return false;
  }

  /** "Entrar com outra conta" enquanto reconecta. */
  pararReconexao() {
    if (this.status !== 'reconectando') return;
    this.status = 'desconectado';
    if (this._acordar) this._acordar();
    if (this.tg) this.tg.disconnect();
    this._emit();
  }

  async sendCode(phone) {
    phone = normalizaTelefone(phone);
    this.cancelQr();
    this._newClient('');
    await this.tg.connect();
    const r = await this.tg.sendCode(phone);
    this.status = 'aguardando-codigo';
    this.log('Código enviado para', phone, r.viaApp ? '(no app do Telegram)' : '(por SMS)');
    this._emit();
    return r;
  }

  async signIn(code) {
    const r = await this.tg.signIn(code);
    if (r.needPassword) { this.status = 'aguardando-senha'; this._emit(); return r; }
    await this._afterLogin();
    return r;
  }

  async checkPassword(pw) {
    await this.tg.checkPassword(pw);
    await this._afterLogin();
    return { ok: true };
  }

  async _afterLogin() {
    this.qr = null;
    this.config.session = this.tg.sessionString();
    // com tempo limite: se o Telegram não responder (ex.: app fechado à força há pouco), tenta de novo
    this.user = await comTempo(this.tg.me(), 30000);
    this.log('Conectado como', this.user.name || this.user.phone);
    const ch = await comTempo(this.tg.ensureChannel(this.config.channel), 60000);
    if (ch.created) this.log('Canal privado criado:', ch.title);
    else this.log('Usando canal:', ch.title || this.config.channel?.title);
    this.config.channel = { id: ch.id, hash: ch.hash, title: ch.title || this.config.channel?.title || 'TOP-SDD' };
    this.saveConfig(this.config);
    await this._loadIndex(ch.created);
    this._reconciliarUnidades();
    this._carregarChave();
    if (this.index.meta.cifra && !this.tg.chave) this.log('Esta conta tem arquivos cifrados: digite a senha em Opções > Criptografia para abri-los neste computador.');
    this.status = 'conectado';
    await this._startServer();
    this._iniciarTimers();
    this._emit();
    if (this.onLoggedIn) this.onLoggedIn();
  }

  async _loadIndex(fresh) {
    const hasLocal = this.index.load();
    if (fresh) { if (!hasLocal) this.index.saveNow(); return; }
    try {
      const remoto = await this.tg.findLatestIndex(hasLocal ? this.config.lastBackupMsgId : null);
      if (remoto && !remoto.igual) {
        if (!hasLocal) {
          this.index.fromJSON(remoto.data);
          this.index.saveNow();
          this._gravarBase(remoto.data);
          this.config.lastBackupMsgId = remoto.msgId;
          this.saveConfig(this.config);
          this.log(`Índice restaurado do Telegram (${this.index.stats().files} arquivos).`);
        } else this._aplicarRemoto(remoto);
      }
    } catch (e) { this.log('Não consegui ler o índice do canal:', e.message); }
    this.log(`Índice: ${this.index.stats().files} arquivos, ${this.index.stats().dirs} pastas.`);
  }

  // ---------- Vários computadores: o índice no canal é mesclado com o local ----------
  _arqBase() { return path.join(this.dataDir, 'indice-base.json'); }
  _lerBase() { try { return JSON.parse(fs.readFileSync(this._arqBase(), 'utf8')); } catch { return null; } }
  _gravarBase(json) { try { fs.writeFileSync(this._arqBase(), JSON.stringify(json)); } catch {} }

  /** Junta o índice que outro computador salvou no canal com o deste computador. */
  _aplicarRemoto(remoto) {
    const { json, igualAoRemoto } = mesclarIndices(this._lerBase(), this.index.toJSON(), remoto.data);
    const antes = this.index.stats().files;
    this.index.fromJSON(json);
    this.index.saveNow();
    this._gravarBase(remoto.data);
    this.config.lastBackupMsgId = remoto.msgId;
    this.saveConfig(this.config);
    if (!igualAoRemoto) this.index.changed(); // envia a versão juntada
    this._carregarChave();
    const depois = this.index.stats().files;
    this.log(`Mudanças de outro computador aplicadas (${depois - antes >= 0 ? '+' : ''}${depois - antes} arquivos).`);
    this._emit();
    this._verificarMontagens().catch((e) => this.log('Unidades:', e.message));
  }

  _serial(fn) {
    const r = (this._fila || Promise.resolve()).then(fn, fn);
    this._fila = r.catch(() => {});
    return r;
  }

  /** Procura no canal um índice mais novo salvo por outro computador. */
  buscarMudancas() {
    return this._serial(async () => {
      if (!this.tg || !this.tg.peer) return false;
      const remoto = await this.tg.findLatestIndex(this.config.lastBackupMsgId);
      this._ultimaBusca = Date.now();
      if (!remoto || remoto.igual) { this._emit(); return false; }
      this._aplicarRemoto(remoto);
      return true;
    });
  }

  // ---------- Sincronização com as conversas do Telegram ----------
  _syncInfo() {
    const sy = this.index.meta.sync || {};
    const chats = Object.values(sy.chats || {});
    return {
      rodando: !!this._sync, progresso: this._syncProg || null, ultimo: sy.ultimo || null,
      marcadas: chats.filter((c) => c.on).length, auto: this.config.syncAuto !== false, ultimaBusca: this._ultimaBusca || null,
      modo: this.config.syncModo === 'horario' ? 'horario' : 'intervalo', intervaloMin: this._intervaloSync(), horario: this.config.syncHorario || '03:00',
      proxima: this._proximaSync(),
      pastas: this.pastas.lista(),
    };
  }

  async listarConversas() {
    if (!this.tg) throw new Error('Conecte ao Telegram primeiro.');
    const pastaIds = new Set(Object.values(this.index.meta.pastas || {}).map((e) => String(e.ref.id)));
    const lista = (await this.tg.listarConversas()).filter((c) => !(c.ref.type === 'channel' && (pastaIds.has(String(c.ref.id)) || (c.kind === 'canal' && c.criador && c.privado))));
    const salvas = this.index.meta.sync?.chats;
    for (const c of lista) {
      const s = salvas?.[c.key];
      c.on = s ? !!s.on : (!salvas && (c.kind === 'salvas' || c.criador)); // 1ª vez: Mensagens Salvas + o que é seu
      c.jaSincronizada = !!(s && s.lastId);
    }
    return lista;
  }

  _intervaloSync() { return Math.max(1, Math.min(7 * 24 * 60, Number(this.config.syncIntervaloMin) || 15)); }

  /** Quando será a próxima sincronização automática (ms), ou null se desligada. */
  _proximaSync() {
    if (this.config.syncAuto === false) return null;
    const ultimo = this._ultimaAuto || this.index.meta.sync?.ultimo || 0;
    if (this.config.syncModo === 'horario') {
      const [h, m] = String(this.config.syncHorario || '03:00').split(':').map(Number);
      const hoje = new Date(); hoje.setHours(h || 0, m || 0, 0, 0);
      let alvo = hoje.getTime();
      if (ultimo >= alvo || Date.now() - alvo > 6 * 3600 * 1000) alvo += 24 * 3600 * 1000; // já feita hoje (ou muito atrasada: amanhã)
      return alvo;
    }
    return Math.max(ultimo + this._intervaloSync() * 60 * 1000, this._inicioTimers ? this._inicioTimers + 20 * 1000 : 0);
  }

  salvarSync({ conversas, auto, modo, intervaloMin, horario }) {
    if (modo !== undefined) this.config.syncModo = modo === 'horario' ? 'horario' : 'intervalo';
    if (intervaloMin !== undefined) this.config.syncIntervaloMin = Math.max(1, Math.min(7 * 24 * 60, Number(intervaloMin) || 15));
    if (horario !== undefined && /^\d{1,2}:\d{2}$/.test(String(horario))) this.config.syncHorario = String(horario).padStart(5, '0');
    if (modo !== undefined || intervaloMin !== undefined || horario !== undefined) this.saveConfig(this.config);
    const meta = this.index.meta;
    meta.sync = meta.sync || {};
    meta.sync.chats = meta.sync.chats || {};
    for (const c of conversas || []) {
      const old = meta.sync.chats[c.key];
      if (old && !!old.on === !!c.on && old.title === c.title) continue;
      if (!old && !c.on) continue;
      meta.sync.chats[c.key] = { ...(old || {}), key: c.key, title: c.title, kind: c.kind, ref: c.ref, on: !!c.on, at: Date.now() };
    }
    if (auto !== undefined) { this.config.syncAuto = !!auto; this.saveConfig(this.config); }
    this.index.changed();
    return this._syncInfo();
  }

  /** Traz para a unidade os arquivos novos das conversas marcadas. */
  sincronizar() {
    if (this._sync) return this._sync;
    this._sync = (async () => {
      try {
        await this.buscarMudancas().catch((e) => this.log('Não consegui buscar mudanças:', e.message));
        await this.cicloPastas(true).catch((e) => this.log('Pastas:', e.errorMessage || e.message));
        const chats = Object.values(this.index.meta.sync?.chats || {}).filter((c) => c.on);
        if (!chats.length) { this.index.meta.sync = this.index.meta.sync || {}; this.index.meta.sync.ultimo = Date.now(); this.index.changed(); return 0; }
        this.log(`Sincronizando ${chats.length} conversa(s)...`);
        this._emit();
        const n = await importarConversas(this.tg, this.index, chats, {
          log: this.log,
          progresso: (pr) => { this._syncProg = pr; this._emit(); },
          cancelado: () => this._parando,
        });
        this.index.meta.sync.ultimo = Date.now();
        this.index.changed();
        this.log(`Sincronização concluída: ${n} arquivo(s) novo(s) na unidade (pasta Telegram).`);
        return n;
      } catch (e) {
        this.log('Falha na sincronização:', e.errorMessage || e.message);
        throw e;
      } finally { this._sync = null; this._syncProg = null; this._emit(); }
    })();
    return this._sync;
  }

  _iniciarTimers() {
    this._pararTimers();
    this._parando = false;
    this._tBusca = setInterval(() => { if (!this._sync) this.buscarMudancas().catch((e) => this.log('Busca de mudanças falhou:', e.message)); }, 60 * 1000);
    // sincronização automática: a cada X minutos ou todo dia num horário (Sincronizar > agenda)
    this._inicioTimers = Date.now();
    const auto = () => {
      const prox = this._proximaSync();
      if (prox === null || Date.now() < prox || this._sync || !this._syncInfo().marcadas) return;
      this._ultimaAuto = Date.now();
      this.sincronizar().catch(() => {});
    };
    this._tSync = setInterval(auto, 30 * 1000);
    this._tSync1 = setTimeout(auto, 21 * 1000);
    const pastas = () => { if (!this._sync) this.cicloPastas(false).catch((e) => this.log('Pastas:', e.errorMessage || e.message)); };
    this._tPastas = setInterval(pastas, 2 * 60 * 1000);
    this._tPastas1 = setTimeout(pastas, 10 * 1000);
  }

  /** Pastas = canais: cria canais de pastas novas, detecta canais novos, traz o que chegou nos canais. */
  cicloPastas(completo) {
    return this._serial(async () => {
      if (!this.tg || !this.tg.peer) return;
      const meta = this.index.meta;
      if (!meta.pastasMigradas) { // versões antigas: as pastas que já existiam também ganham canal
        for (const n of this.index.list('/')) if (n.type === 'dir') { const t = this.pastas.topo(n.path); if (t) this.pastas.pendentes.add(t); }
        meta.pastasMigradas = true;
        this.index.changed();
      }
      await this.pastas.processarPendentes();
      await this.pastas.detectar();
      await this.pastas.importar();
      if (completo) await this.pastas.verificarApagados();
      this._reconciliarUnidades();
      await this._verificarMontagens();
      this._emit();
    });
  }

  reativarPasta(chave) {
    const e = this.pastas.reativar(chave);
    this.log(`Pasta ${e.path} de volta na unidade (canal "${e.title}").`);
    this.cicloPastas(false).catch(() => {});
    return this._syncInfo();
  }

  /** Apaga do Telegram as mensagens que nenhum arquivo usa mais (só nos canais do TOP-SDD). */
  async apagarOrfas(partes) { if (this.server && partes && partes.length) await this.server._deleteOrphans(partes); }

  _pararTimers() {
    this._parando = true;
    clearInterval(this._tBusca); clearInterval(this._tSync); clearTimeout(this._tSync1); clearInterval(this._tPastas); clearTimeout(this._tPastas1);
  }

  async _startServer() {
    if (this.server) return;
    this.token = crypto.randomBytes(24).toString('hex');
    const pa = this.pastas;
    this.server = new DriveServer({
      index: this.index, storage: this.tg, token: this.token, log: this.log, onActivity: () => this._emit(),
      partSize: Math.round(this._parteGB() * 1024 * 1024 * 1024),
      lixeira: this.config.lixeira !== false, versoes: this.config.versoes !== false,
      ganchos: { nomeRaiz: () => metaUnidades(this.index).principalNome, ehRaizUnidade: (p) => this._ehRaizUnidade(p), chaveCifra: () => (this.config.cifrar && this.tg && this.tg.chave) || null, podeAbrirCifrado: () => !!(this.tg && this.tg.chave), canalPara: (p) => pa.canalPara(p), aoCriarPasta: (p) => pa.aoCriarPasta(p), aoMover: (a, b, c) => { pa.aoMover(a, b, c); this._aposMoverPasta(a, b, c); }, antesDeApagar: (p) => pa.antesDeApagar(p), aoListar: (arqs) => {
          // Instalando/baixando (Steam): prévia e miniatura esperam, para não
          // disputar a internet com o jogo. Voltam na próxima listagem calma.
          if (this.server && this.server.active.size) return;
          if (this.tg) this.tg.preaquecer(arqs); this.miniaturas.priorizar(arqs);
        } },
    });
    await this.server.listen(0);
    this.log('Servidor local pronto na porta', this.server.port);
  }

  // ---------- Várias unidades, cada uma com nome e letra próprios ----------
  _cacheDirUnidade(id) {
    return id === ID_PRINCIPAL
      ? path.join(this._pastaCache(), 'cache')
      : path.join(this._pastaCache(), 'cache-unidades', id);
  }

  _mounterDe(id) {
    let m = this.mounters.get(id);
    if (!m) {
      m = new Mounter({ rclonePath: this.rclonePath, cacheDir: this._cacheDirUnidade(id), log: this.log });
      m.onUnexpectedExit = () => this._aoDesmontarInesperado(id);
      this.mounters.set(id, m);
    }
    return m;
  }

  _aoDesmontarInesperado(id) {
    const info = this._montadas.get(id);
    this._montadas.delete(id);
    if (id === ID_PRINCIPAL) this.miniaturas.parar();
    this._atualizarStatusMontagem();
    this.log(`A unidade ${info ? `"${info.nome}" (${info.letter}:)` : ''} foi desmontada inesperadamente.`);
    this._emit();
    this.refreshLetters().catch(() => {});
  }

  _atualizarStatusMontagem() {
    if (this.status === 'montado' || this.status === 'conectado') {
      this.status = this._montadas.size ? 'montado' : 'conectado';
    }
  }

  _ehRaizUnidade(p) {
    return listarUnidades(this.index, this.config).some((u) => !u.principal && chaveCaminho(u.caminho) === chaveCaminho(p));
  }

  /**
   * A pasta/canal de uma unidade pode ter sido renomeada pelo Explorador ou
   * pelo Telegram: traz o nome novo para a definição da unidade.
   */
  _reconciliarUnidades() {
    const u = metaUnidades(this.index);
    let mudou = false;
    for (const x of u.lista) {
      if (x.apagada) continue;
      const entrada = (x.canalId && this.pastas.porCanal(x.canalId)) || this.pastas.entrada(x.caminho);
      if (!entrada) continue;
      if (entrada.ref && String(x.canalId || '') !== String(entrada.ref.id)) { x.canalId = String(entrada.ref.id); mudou = true; }
      if (!entrada.off && entrada.path && (chaveCaminho(x.caminho) !== chaveCaminho(entrada.path) || x.nome !== nomeBase(entrada.path))) {
        x.caminho = entrada.path;
        x.nome = nomeBase(entrada.path);
        x.at = Date.now();
        mudou = true;
      }
    }
    if (mudou) this.index.changed();
    return mudou;
  }

  /** Informações das unidades para a tela (nome, letra, montada, arquivos). */
  _unidadesInfo(stats) {
    this._reconciliarUnidades();
    const porTopo = new Map();
    for (const n of this.index.nodes.values()) {
      if (n.type !== 'file') continue;
      const seg = n.path.split('/')[1];
      if (!seg) continue;
      const k = chaveCaminho('/' + seg);
      const atual = porTopo.get(k) || { arquivos: 0, bytes: 0 };
      atual.arquivos++;
      atual.bytes += n.size || 0;
      porTopo.set(k, atual);
    }
    return listarUnidades(this.index, this.config).map((u) => {
      const montada = this._montadas.get(u.id) || null;
      const uso = u.principal
        ? { arquivos: stats ? stats.files : 0, bytes: stats ? (stats.totalBytes ?? stats.bytes) : 0 }
        : (porTopo.get(chaveCaminho(u.caminho)) || { arquivos: 0, bytes: 0 });
      return {
        id: u.id, nome: u.nome, caminho: u.caminho, principal: u.principal,
        letra: montada ? montada.letter : (u.letra || ''),
        montada: !!montada, mode: montada ? montada.mode : null,
        arquivos: uso.arquivos, bytes: uso.bytes,
      };
    });
  }

  unidades() { return this._unidadesInfo(this.index.stats()); }

  _salvarLetra(id, letra) {
    if (!this.config.unidadeLetras || typeof this.config.unidadeLetras !== 'object') this.config.unidadeLetras = {};
    if (letra) this.config.unidadeLetras[id] = letra;
    else delete this.config.unidadeLetras[id];
    if (id === ID_PRINCIPAL && letra) this.config.letter = letra; // compatibilidade
    this.saveConfig(this.config);
  }

  async _letraLivrePara(unidade, evitar) {
    const livres = await freeLetters([...[...this._montadas.values()].map((m) => m.letter), ...this._letrasEmMontagem, ...(evitar || [])]);
    if (!livres.length) throw new Error('Não há letra livre entre D: e Z: para montar outra unidade.');
    const inicial = unidade.nome.replace(/[^A-Za-z]/g, '').charAt(0).toUpperCase();
    if (inicial >= 'D' && livres.includes(inicial)) return inicial;
    return livres[livres.length - 1];
  }

  /** Monta uma unidade (principal ou extra) na letra dela. */
  async montarUnidade(id, letraPedida, { automatico = false } = {}) {
    if (!this.server) throw new Error('Conecte ao Telegram primeiro.');
    this._reconciliarUnidades();
    const unidade = acharUnidade(this.index, this.config, id);
    if (!unidade) throw new Error('Unidade não encontrada.');
    const mounter = this._mounterDe(id);
    if (mounter.letter) return this.state();

    let letra = letraPedida ? validarLetra(letraPedida) : (unidade.letra ? validarLetra(unidade.letra) : '');
    const ocupadaPorOutra = [...this._montadas.entries()].find(([outroId, m]) => outroId !== id && m.letter === letra);
    if (letra && ocupadaPorOutra) throw new Error(`A letra ${letra}: já está sendo usada pela unidade "${ocupadaPorOutra[1].nome}".`);
    if (!letra) letra = await this._letraLivrePara(unidade);
    // Montagens em paralelo (abertura do app): a letra fica reservada desde já
    // para duas unidades não tentarem a mesma letra ao mesmo tempo.
    if (this._letrasEmMontagem.has(letra)) {
      if (!automatico) throw new Error(`A letra ${letra}: já está sendo usada por outra unidade.`);
      letra = await this._letraLivrePara(unidade);
    }
    this._letrasEmMontagem.add(letra);
    try {
      return await this._montarUnidadeReservada(id, unidade, mounter, letra, automatico);
    } finally {
      this._letrasEmMontagem.delete(letra);
    }
  }

  async _montarUnidadeReservada(id, unidade, mounter, letra, automatico) {

    if (!unidade.principal) {
      const node = this.index.get(unidade.caminho);
      if (node && node.type !== 'dir') throw new Error(`Existe um arquivo chamado "${unidade.nome}" na raiz. Renomeie ele primeiro.`);
      if (!node) this.index.mkdir(unidade.caminho);
      // canal privado da unidade (cria na primeira vez, religa se tinha saído)
      try {
        const entrada = await this.pastas.garantirCanal(unidade.caminho);
        if (entrada && entrada.ref) {
          const meta = metaUnidades(this.index).lista.find((x) => x.id === id);
          if (meta && String(meta.canalId || '') !== String(entrada.ref.id)) { meta.canalId = String(entrada.ref.id); this.index.changed(); }
        }
      } catch (e) { this.log(`Canal da unidade "${unidade.nome}":`, e.errorMessage || e.message); }
    }

    let r;
    try {
      r = await mounter.mount({
        letter: letra, port: this.server.port, token: this.token, label: unidade.nome,
        caminho: unidade.caminho, cacheSizeGB: this.config.cacheSizeGB,
        comCache: this._modoEnvio() === 'cache', velocidade: this.config.velocidade,
      });
    } catch (e) {
      // Montagem automática: se a letra guardada foi ocupada por outro
      // programa, usa outra letra livre em vez de ficar sem unidade.
      if (automatico && /já está em uso/.test(e.message)) {
        const outra = await this._letraLivrePara(unidade);
        if (outra !== letra) {
          this.log(`A letra ${letra}: está ocupada; montando "${unidade.nome}" em ${outra}:.`);
          return this.montarUnidade(id, outra, { automatico });
        }
      }
      throw e;
    }
    this._montadas.set(id, { letter: r.letter, mode: r.mode, nome: unidade.nome, caminho: unidade.caminho, mountpoint: r.mountpoint || null });
    this._salvarLetra(id, r.letter);
    this._atualizarStatusMontagem();
    if (id === ID_PRINCIPAL && r.mode === 'rclone' && process.platform === 'win32' && this.config.miniaturas !== false) this.miniaturas.iniciar();
    this._limparDisco(mounter, r.mode === 'rclone' && this._modoEnvio() === 'cache');
    this.log(`Unidade "${unidade.nome}" (${r.letter}:) montada (${r.mode === 'rclone' ? 'modo completo' : 'modo nativo'}).`);
    this._emit();
    this.refreshLetters().catch(() => {});
    return this.state();
  }

  /** Monta todas as unidades: a principal primeiro, as extras em paralelo
   *  (até 4 de cada vez) para o app abrir com tudo montado mais rápido.
   *  Uma que falhar não impede as outras. */
  async montarTodas() {
    if (!this.server) throw new Error('Conecte ao Telegram primeiro.');
    const erros = [];
    const pendentes = listarUnidades(this.index, this.config).filter((u) => !this._montadas.has(u.id));
    const principal = pendentes.find((u) => u.id === ID_PRINCIPAL);
    const extras = pendentes.filter((u) => u.id !== ID_PRINCIPAL);
    if (principal) {
      try { await this.montarUnidade(principal.id, null, { automatico: true }); }
      catch (e) { erros.push(e); this.log(`Não consegui montar a unidade "${principal.nome}":`, e.message); }
    }
    // Letras das extras decididas antes, uma a uma, para o paralelo não
    // disputar a mesma letra; a montagem em si vai em lotes de 4.
    const atribuidas = new Set([...this._montadas.values()].map((m) => m.letter));
    const plano = [];
    for (const u of extras) {
      let letra = '';
      try { letra = u.letra ? validarLetra(u.letra) : ''; } catch { letra = ''; }
      if (!letra || atribuidas.has(letra)) {
        try { letra = await this._letraLivrePara(u, [...atribuidas]); }
        catch (e) { erros.push(e); this.log(`Não consegui montar a unidade "${u.nome}":`, e.message); continue; }
      }
      atribuidas.add(letra);
      plano.push({ u, letra });
    }
    for (let i = 0; i < plano.length; i += 4) {
      const lote = plano.slice(i, i + 4);
      const resultados = await Promise.allSettled(lote.map(({ u, letra }) => this.montarUnidade(u.id, letra, { automatico: true })));
      resultados.forEach((r, j) => {
        if (r.status === 'rejected') { erros.push(r.reason); this.log(`Não consegui montar a unidade "${lote[j].u.nome}":`, r.reason.message); }
      });
    }
    this._emit();
    if (erros.length && !this._montadas.size) throw erros[0];
    return this.state();
  }

  /** Compatibilidade: montar a unidade principal. */
  async mount(letter) { return this.montarUnidade(ID_PRINCIPAL, letter, { automatico: !letter }); }

  async desmontarUnidade(id) {
    const info = this._montadas.get(id);
    const mounter = this.mounters.get(id);
    if (id === ID_PRINCIPAL) this.miniaturas.parar();
    if (mounter) await mounter.unmount();
    this._montadas.delete(id);
    this._atualizarStatusMontagem();
    if (info) this.log(`Unidade "${info.nome}" (${info.letter}:) desmontada.`);
    this._emit();
    this.refreshLetters().catch(() => {});
    return this.state();
  }

  /** Desmonta todas as unidades. */
  async unmount() {
    const ids = [...this._montadas.keys()];
    if (!ids.length && this.mounter.letter) ids.push(ID_PRINCIPAL);
    for (const id of ids) await this.desmontarUnidade(id);
    if (!ids.length) { this._atualizarStatusMontagem(); this._emit(); }
    return this.state();
  }

  async _remontarUnidade(id) {
    const info = this._montadas.get(id);
    if (!info) return;
    await this.desmontarUnidade(id);
    await this.montarUnidade(id, info.letter);
  }

  /**
   * Se uma unidade montada foi renomeada (pelo Explorador, pelo Telegram ou
   * por outro computador), remonta ela para o nome novo valer na letra.
   */
  async _verificarMontagens() {
    if (this._verificandoMontagens) return;
    this._verificandoMontagens = true;
    try {
      this._reconciliarUnidades();
      for (const [id, info] of [...this._montadas.entries()]) {
        const atual = acharUnidade(this.index, this.config, id);
        if (!atual) { await this.desmontarUnidade(id); continue; }
        if (atual.nome !== info.nome || chaveCaminho(atual.caminho) !== chaveCaminho(info.caminho)) {
          this.log(`Unidade renomeada para "${atual.nome}": remontando em ${info.letter}:.`);
          await this._remontarUnidade(id).catch((e) => this.log('Não consegui remontar a unidade renomeada:', e.message));
        }
      }
    } finally { this._verificandoMontagens = false; }
  }

  _aposMoverPasta(from, to, copia) {
    if (copia) return;
    clearTimeout(this._tVerificarMontagens);
    this._tVerificarMontagens = setTimeout(() => {
      this._verificarMontagens().catch((e) => this.log('Unidades:', e.message));
    }, 600);
  }

  /** Cria uma unidade nova (pasta + canal privado + letra). Pasta que já existe é aproveitada. */
  async criarUnidade(nome, letraPedida) {
    if (!this.server) throw new Error('Conecte ao Telegram primeiro.');
    const nomeLimpo = validarNomeUnidade(nome);
    if (nomeEmUso(this.index, this.config, nomeLimpo)) throw new Error(`Já existe uma unidade chamada "${nomeLimpo}".`);
    const caminho = '/' + nomeLimpo;
    const existente = this.index.get(caminho);
    if (existente && existente.type !== 'dir') throw new Error(`Existe um arquivo chamado "${nomeLimpo}" na raiz. Renomeie ele primeiro.`);
    const letra = letraPedida ? validarLetra(letraPedida) : '';
    if (letra && [...this._montadas.values()].some((m) => m.letter === letra)) {
      throw new Error(`A letra ${letra}: já está sendo usada por outra unidade.`);
    }
    const id = novoId();
    metaUnidades(this.index).lista.push({ id, nome: nomeLimpo, caminho, letra: letra || undefined, at: Date.now() });
    if (existente) this.index.changed(); else this.index.mkdir(caminho);
    if (letra) this._salvarLetra(id, letra);
    this.pastas.aoCriarPasta(caminho);
    this.log(existente
      ? `Pasta "${nomeLimpo}" virou uma unidade (os arquivos dela continuam onde estão).`
      : `Unidade "${nomeLimpo}" criada.`);
    try {
      await this.montarUnidade(id, letra || null);
    } catch (e) {
      this._emit();
      throw new Error(`A unidade "${nomeLimpo}" foi criada, mas não montou: ${e.message}`);
    }
    return this.state();
  }

  /**
   * Cria uma unidade para cada letra livre de A: a Z: (o Windows só tem
   * 26 letras; C: e as já usadas ficam de fora). Nome "Unidade X".
   */
  async criarUnidadesTodasLetras() {
    if (!this.server) throw new Error('Conecte ao Telegram primeiro.');
    const usadas = new Set([
      ...[...this._montadas.values()].map((m) => m.letter),
      ...Object.values(this.config.unidadeLetras || {}),
      this.config.letter,
    ].filter(Boolean));
    const livres = (await freeLetters([...usadas])).filter((L) => !usadas.has(L));
    const criadas = [];
    const erros = [];
    for (const letra of livres) {
      const nome = [`Unidade ${letra}`, `TOP-SDD ${letra}`, `Disco ${letra}`]
        .find((n) => !nomeEmUso(this.index, this.config, n));
      if (!nome) { erros.push(`${letra}: nome já usado`); continue; }
      try {
        await this.criarUnidade(nome, letra);
        criadas.push(`${nome} (${letra}:)`);
      } catch (e) {
        erros.push(`${letra}: ${e.message}`);
      }
    }
    this.log(`Unidades de A: a Z:: ${criadas.length} criada(s)${erros.length ? `, ${erros.length} com erro` : ''}.`);
    this._emit();
    return { criadas, erros };
  }

  _renomearFavoritos(de, para) {
    const favoritos = this.index.meta.favoritos;
    if (!favoritos) return;
    for (const [k, f] of Object.entries(favoritos)) {
      if (!f || !f.path) continue;
      if (chaveCaminho(f.path) === chaveCaminho(de) || chaveCaminho(f.path).startsWith(chaveCaminho(de) + '/')) {
        delete favoritos[k];
        f.path = para + f.path.slice(de.length);
        favoritos[chaveCaminho(f.path)] = f;
      }
    }
  }

  /**
   * Renomeia a unidade por completo: nome no Explorador e no app; nas extras,
   * também a pasta na raiz e o canal privado no Telegram.
   */
  async renomearUnidade(id, novoNome) {
    const unidade = acharUnidade(this.index, this.config, id);
    if (!unidade) throw new Error('Unidade não encontrada.');
    const nome = validarNomeUnidade(novoNome, { permitirInterno: unidade.principal });
    if (nome === unidade.nome) return this.state();
    if (nomeEmUso(this.index, this.config, nome, id)) throw new Error(`Já existe uma unidade chamada "${nome}".`);
    const info = this._montadas.get(id);
    const letra = info ? info.letter : null;

    if (unidade.principal) {
      const meta = metaUnidades(this.index);
      meta.principalNome = nome;
      meta.principalAt = Date.now();
      this.index.changed();
      this.log(`Unidade principal renomeada para "${nome}".`);
      if (info) await this._remontarUnidade(id);
      this._emit();
      return this.state();
    }

    const de = unidade.caminho;
    const para = '/' + nome;
    const destino = this.index.get(para);
    if (destino && chaveCaminho(para) !== chaveCaminho(de)) {
      throw new Error(`Já existe ${destino.type === 'dir' ? 'uma pasta' : 'um arquivo'} chamado "${nome}" na raiz.`);
    }
    if (info) await this.desmontarUnidade(id);
    try {
      if (!this.index.get(de)) this.index.mkdir(de);
      this.index.move(de, para, false);
      this.pastas.aoMover(de, para, false); // renomeia o canal privado junto
      const meta = metaUnidades(this.index).lista.find((x) => x.id === id);
      if (meta) { meta.nome = nome; meta.caminho = para; meta.at = Date.now(); }
      this._renomearFavoritos(de, para);
      this.index.changed();
    } catch (e) {
      if (info) await this.montarUnidade(id, letra).catch(() => {});
      throw e;
    }
    this.log(`Unidade renomeada para "${nome}" (pasta e canal do Telegram também).`);
    if (info) await this.montarUnidade(id, letra);
    this._emit();
    return this.state();
  }

  /** Troca a letra da unidade (remonta na hora se estiver montada). */
  async trocarLetraUnidade(id, letraPedida) {
    const unidade = acharUnidade(this.index, this.config, id);
    if (!unidade) throw new Error('Unidade não encontrada.');
    const letra = validarLetra(letraPedida);
    const info = this._montadas.get(id);
    if (info && info.letter === letra) return this.state();
    if ([...this._montadas.entries()].some(([outroId, m]) => outroId !== id && m.letter === letra)) {
      throw new Error(`A letra ${letra}: já está sendo usada por outra unidade.`);
    }
    if (!info) {
      this._salvarLetra(id, letra);
      const meta = metaUnidades(this.index).lista.find((x) => x.id === id);
      if (meta) { meta.letra = letra; this.index.changed(); }
      this.log(`Unidade "${unidade.nome}" vai montar em ${letra}:.`);
      this._emit();
      return this.state();
    }
    const antiga = info.letter;
    await this.desmontarUnidade(id);
    try {
      await this.montarUnidade(id, letra);
    } catch (e) {
      await this.montarUnidade(id, antiga).catch(() => {});
      throw e;
    }
    return this.state();
  }

  /**
   * Exclui a unidade (só a letra/definição). A pasta, o canal e os arquivos
   * continuam guardados e aparecem na unidade principal.
   */
  async excluirUnidade(id) {
    if (id === ID_PRINCIPAL) throw new Error('A unidade principal não pode ser excluída, mas pode ser renomeada.');
    const unidade = acharUnidade(this.index, this.config, id);
    if (!unidade) throw new Error('Unidade não encontrada.');
    if (this._montadas.has(id)) await this.desmontarUnidade(id);
    const meta = metaUnidades(this.index).lista.find((x) => x.id === id);
    if (meta) { meta.apagada = true; meta.at = Date.now(); }
    this._salvarLetra(id, '');
    this.index.changed();
    this.log(`Unidade "${unidade.nome}" excluída. A pasta e os arquivos continuam guardados na unidade principal e no canal do Telegram.`);
    this._emit();
    return this.state();
  }

  /** Letra montada de uma unidade (null se desmontada). */
  letraDaUnidade(id) {
    const info = this._montadas.get(id);
    return info ? info.letter : null;
  }

  /**
   * Para abrir um caminho do índice no Explorador: escolhe a unidade montada
   * mais específica que contém o caminho e devolve letra + caminho relativo.
   */
  destinoNoExplorador(p) {
    const caminho = String(p || '/').replace(/\\/g, '/');
    let melhor = null;
    for (const u of listarUnidades(this.index, this.config)) {
      const info = this._montadas.get(u.id);
      if (!info) continue;
      if (u.principal) { if (!melhor) melhor = { letra: info.letter, rel: caminho, nome: u.nome, mountpoint: info.mountpoint || null }; continue; }
      if (chaveCaminho(caminho) === chaveCaminho(u.caminho) || chaveCaminho(caminho).startsWith(chaveCaminho(u.caminho) + '/')) {
        const rel = caminho.slice(u.caminho.length) || '/';
        if (!melhor || u.caminho.length > (melhor.tam || 0)) melhor = { letra: info.letter, rel, nome: u.nome, tam: u.caminho.length, mountpoint: info.mountpoint || null };
      }
    }
    return melhor;
  }

  /** Libera espaço: caches antigos do rclone e arquivos temporários de versões anteriores. */
  async _limparDisco(mounter, emUso) {
    try {
      // no modo com cache, a pasta da montagem atual é a mais nova: mantém só ela
      let manter = null;
      if (emUso) {
        const d = path.join(mounter.cacheDir, 'vfs');
        const ps = await fs.promises.readdir(d).catch(() => []);
        let maior = 0;
        for (const p of ps) { const st = await fs.promises.stat(path.join(d, p)).catch(() => null); if (st && st.mtimeMs > maior) { maior = st.mtimeMs; manter = p; } }
      }
      const dirs = new Set([path.join(mounter.cacheDir)]);
      if (mounter === this.mounter) dirs.add(path.join(this.dataDir, 'cache'));
      let total = { apagados: 0, bytes: 0, mantidas: 0 };
      for (const d of dirs) { const r = await limparCacheAntigo(d, manter); total.apagados += r.apagados; total.bytes += r.bytes; total.mantidas += r.mantidas; }
      if (total.apagados) this.log(`Espaço liberado no disco: ${(total.bytes / 1073741824).toFixed(1).replace('.', ',')} GB de cache antigo apagados.`);
      if (total.mantidas) this.log(`Há ${total.mantidas} pasta(s) de cache antigo com envios que não terminaram; mantidas no disco.`);
      await fs.promises.rm(path.join(this.dataDir, 'temp'), { recursive: true, force: true }).catch(() => {});
    } catch (e) { this.log('Não consegui limpar o cache antigo:', e.message); }
  }


  async limparPrevias() {
    if (this.tg && this.tg.previas) await this.tg.previas.limpar();
    this.log('Cache de carregamento limpo.');
    this._emit();
  }

  /** Liga/desliga o pré-carregamento de ícones e miniaturas. */
  setMiniaturas(ligado) {
    this.config.miniaturas = !!ligado;
    this.saveConfig(this.config);
    if (!ligado) this.miniaturas.parar();
    else if (this.mounter.mode === 'rclone') this.miniaturas.iniciar(2000);
    this._emit();
  }

  setCacheSize(gb) {
    this.config.cacheSizeGB = Math.max(1, Math.min(100000, Number(gb) || 50));
    this.saveConfig(this.config);
    this._emit();
  }

  /** Tamanho de cada parte enviada ao Telegram: 1,9 GB (padrão) ou 3,9 GB (só Telegram Premium). */
  _parteGB() { return Number(this.config.parteGB) >= 3.9 ? 3.9 : 1.9; }

  // ---------- Biblioteca TOP-SDD ----------
  biblioteca() {
    return {
      ...biblioteca.analisar(this.index),
      stats: this.index.stats(),
      capacidade: CAPACIDADE,
      saude: biblioteca.verificar(this.index),
    };
  }
  buscarBiblioteca(opcoes) { return biblioteca.buscar(this.index, opcoes || {}); }
  alternarFavorito(p) { const r = biblioteca.alternarFavorito(this.index, p); this._emit(); return r; }
  async reconstruirInteligente() {
    const r = biblioteca.reconstruirInteligente(this.index);
    await this.apagarOrfas(r.removidas);
    this.log(`Pastas inteligentes refeitas em ${PASTA_INTELIGENTE} (${r.arquivos} arquivos, sem ocupar espaço extra).`);
    this._emit();
    return { arquivos: r.arquivos };
  }
  /** Esvazia a lixeira ou as versões de vez (apaga do Telegram o que ninguém mais usa). */
  async esvaziarInterna(tipo) {
    const raiz = tipo === 'versoes' ? PASTA_VERSOES : PASTA_LIXEIRA;
    if (!this.index.get(raiz)) return { apagados: 0 };
    const antes = this.index.stats();
    const removidas = this.index.remove(raiz);
    await this.apagarOrfas(removidas);
    const n = tipo === 'versoes' ? antes.versoes.files : antes.lixeira.files;
    this.log(`${tipo === 'versoes' ? 'Versões antigas' : 'Lixeira'} esvaziada (${n} arquivo(s) apagados de vez).`);
    this._emit();
    return { apagados: n };
  }
  catalogo(formato) { return biblioteca.catalogo(this.index, formato); }
  verificar() { return biblioteca.verificar(this.index); }

  /**
   * Opções de cache/envio. Devolve true se a unidade precisa ser remontada para valer.
   * modoEnvio: 'cache' (padrão, cópia rápida, guarda no disco) | 'direto' (nada no disco).
   */
  setOpcoesCache({ modoEnvio, cachePreviasMB, pastaCache, lixeira, versoes, velocidade, parteGB }) {
    let remontar = false;
    if (modoEnvio !== undefined) {
      const m = modoEnvio === 'cache' ? 'cache' : 'direto';
      if (this._modoEnvio() !== m) remontar = true;
      this.config.modoEnvio = m;
    }
    if (pastaCache !== undefined) {
      const nova = pastaCache ? String(pastaCache) : '';
      if ((this.config.pastaCache || '') !== nova) {
        if (nova) fs.mkdirSync(nova, { recursive: true });
        this.config.pastaCache = nova || undefined;
        for (const [uid, m] of this.mounters) m.cacheDir = this._cacheDirUnidade(uid);
        if (this.tg && this.tg.previas) { this.tg.previas.limpar().catch(() => {}); }
        remontar = remontar || this._modoEnvio() === 'cache';
        this._trocarPrevias = true;
      }
    }
    if (cachePreviasMB !== undefined) {
      this.config.cachePreviasMB = Math.max(0, Math.min(10 * 1024 * 1024, Math.round(Number(cachePreviasMB) || 0)));
      this._trocarPrevias = true;
    }
    if (lixeira !== undefined) { this.config.lixeira = !!lixeira; if (this.server) this.server.lixeira = !!lixeira; }
    if (versoes !== undefined) { this.config.versoes = !!versoes; if (this.server) this.server.versoes = !!versoes; }
    if (parteGB !== undefined) {
      this.config.parteGB = Number(parteGB) >= 3.9 ? 3.9 : 1.9;
      if (this.server) this.server.partSize = Math.round(this._parteGB() * 1024 * 1024 * 1024);
    }
    if (velocidade !== undefined) {
      const v = ['turbo', 'maximo'].includes(velocidade) ? velocidade : 'equilibrado';
      if (this.config.velocidade !== v) remontar = true; // transferências do rclone mudam na remontagem
      this.config.velocidade = v;
      if (this.tg) this.tg.setVelocidade(v);
    }
    this.saveConfig(this.config);
    if (this._trocarPrevias && this.tg) {
      this._trocarPrevias = false;
      const { Previas } = require('./previas');
      const lim = this._limitePrevias();
      if (lim <= 0) { if (this.tg.previas) this.tg.previas.limpar().catch(() => {}); this.tg.previas = null; }
      else {
        const dir = path.join(this._pastaCache(), 'previas');
        if (!this.tg.previas || this.tg.previas.dir !== dir) this.tg.previas = new Previas(dir, lim * 1024 * 1024);
        else { this.tg.previas.limite = lim * 1024 * 1024; this.tg.previas.pronto.then(() => this.tg.previas.total > this.tg.previas.limite && this.tg.previas._enxugar()).catch(() => {}); }
      }
    }
    this._emit();
    return remontar && this._montadas.size > 0;
  }

  _scheduleBackup() {
    clearTimeout(this._backupTimer);
    this._backupTimer = setTimeout(() => this.backupNow().catch((e) => this.log('Falha no backup do índice:', e.message)), 30000);
  }

  /** Cópia local do índice em dados/backups (últimas 50), além do backup no canal. */
  _snapshotLocal(json) {
    try {
      const dir = path.join(this.dataDir, 'backups');
      fs.mkdirSync(dir, { recursive: true });
      const nome = `indice-rev${json.rev}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
      fs.writeFileSync(path.join(dir, nome), JSON.stringify(json));
      const antigos = fs.readdirSync(dir).filter((f) => f.startsWith('indice-') && f.endsWith('.json')).sort();
      for (const f of antigos.slice(0, Math.max(0, antigos.length - 50))) fs.rmSync(path.join(dir, f), { force: true });
    } catch {}
  }

  backupNow() {
    if (!this.tg || !this.tg.peer || this._backingUp) return Promise.resolve();
    this._backingUp = true;
    return this._serial(async () => {
      // antes de salvar, junta o que outro computador tenha mudado (para não apagar o trabalho dele)
      try {
        const remoto = await this.tg.findLatestIndex(this.config.lastBackupMsgId);
        if (remoto && !remoto.igual) this._aplicarRemoto(remoto);
      } catch (e) { this.log('Não consegui conferir o índice do canal:', e.message); }
      const old = this.config.lastBackupMsgId;
      const json = this.index.toJSON();
      this._snapshotLocal(json);
      const id = await this.tg.backupIndex(json);
      clearTimeout(this._backupTimer); this._backupTimer = null;
      this.config.lastBackupMsgId = id;
      this.saveConfig(this.config);
      this._gravarBase(json);
      if (old && old !== id) await this.tg.deleteMessages([old]).catch(() => {});
      this.log('Índice salvo no Telegram (rev', this.index.rev + ').');
    }).finally(() => { this._backingUp = false; });
  }

  async logout() {
    await this.shutdown();
    if (this.tg) { await this.tg.connect().catch(() => {}); await this.tg.logout(); await this.tg.disconnect(); }
    this.config.session = ''; this.config.channel = null; this.config.unidadeLetras = this.config.letter ? { [ID_PRINCIPAL]: this.config.letter } : {}; this.config.lastBackupMsgId = null; this.config.chaveCifra = ''; this.config.cifrar = false;
    if (this.tg) this.tg.chave = null;
    this.saveConfig(this.config);
    try { fs.rmSync(path.join(this.dataDir, 'indice.json'), { force: true }); } catch {}
    try { fs.rmSync(path.join(this.dataDir, 'indice.json.bak'), { force: true }); } catch {}
    try { fs.rmSync(path.join(this.dataDir, 'backups'), { recursive: true, force: true }); } catch {}
    try { fs.rmSync(this._arqBase(), { force: true }); } catch {}
    this.index._reset();
    this.user = null; this.status = 'desconectado';
    this._emit();
  }

  async shutdown() {
    this._pararTimers();
    this.miniaturas.parar();
    await this.unmount().catch(() => {});
    if (this.index.rev && this._backupTimer) { clearTimeout(this._backupTimer); this._backupTimer = null; await this.backupNow().catch(() => {}); }
    try { this.index.saveNow(); } catch {}
    if (this.server) { await this.server.close(); this.server = null; }
    this._atualizarStatusMontagem();
  }
}

module.exports = { Engine, normalizaTelefone };
