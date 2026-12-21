'use strict';
// Várias unidades (letras no Explorador), cada uma com nome próprio.
//
// Modelo:
//  - A unidade principal é a raiz "/" do índice. Renomear ela troca o nome
//    mostrado no Explorador e no app; o canal principal continua se chamando
//    TOP-SDD por dentro, porque é assim que o app o encontra em outro PC.
//  - Cada unidade extra é uma pasta da raiz ("/Jogos", "/Filmes"...), que já
//    vira um canal privado com o mesmo nome (ver pastas.js). Montar a unidade
//    é montar essa pasta numa letra; renomear renomeia pasta + canal + letra.
//  - Os nomes/caminhos ficam no índice (meta.unidades) e vão para os outros
//    computadores. A letra de cada unidade é deste PC (config.unidadeLetras),
//    porque cada computador tem letras livres diferentes.
const crypto = require('crypto');
const { keyOf, norm, baseOf, PASTAS_INTERNAS } = require('./index-store');

const ID_PRINCIPAL = 'principal';
const NOME_PADRAO = 'TOP-SDD';
// O Windows mostra no máximo 32 caracteres no nome de uma unidade. Limitando
// aqui, o nome aparece por completo no Explorador, sem corte.
const NOME_MAX = 32;
const RESERVADOS = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** Confere e devolve o nome limpo da unidade, ou lança erro explicando o problema. */
function validarNomeUnidade(nome, { permitirInterno = false } = {}) {
  const n = String(nome || '').replace(/\s+/g, ' ').trim();
  if (!n) throw new Error('Digite um nome para a unidade.');
  if (n.length > NOME_MAX) throw new Error(`O nome da unidade pode ter no máximo ${NOME_MAX} caracteres para aparecer por completo no Explorador.`);
  if (/[<>:"/\\|?*\x00-\x1f]/.test(n)) throw new Error('O nome da unidade não pode ter estes símbolos: < > : " / \\ | ? *');
  if (/[. ]$/.test(n)) throw new Error('O nome da unidade não pode terminar com ponto ou espaço.');
  if (RESERVADOS.test(n)) throw new Error(`"${n}" é um nome reservado do Windows. Escolha outro nome para a unidade.`);
  if (!permitirInterno) {
    if (keyOf('/' + n) === keyOf('/Telegram')) throw new Error('"Telegram" já é usado pela pasta das conversas sincronizadas. Escolha outro nome.');
    for (const p of PASTAS_INTERNAS) {
      if (keyOf('/' + n) === keyOf(p)) throw new Error(`"${n}" já é usado por uma pasta interna do TOP-SDD. Escolha outro nome.`);
    }
  }
  return n;
}

function validarLetra(letra) {
  const l = String(letra || '').replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 1);
  if (!l || l < 'A' || l > 'Z') throw new Error('Escolha uma letra de unidade entre A: e Z:.');
  return l;
}

/** Garante o formato de meta.unidades e devolve ele. */
function metaUnidades(index) {
  const m = index.meta;
  if (!m.unidades || typeof m.unidades !== 'object') m.unidades = {};
  const u = m.unidades;
  if (typeof u.principalNome !== 'string' || !u.principalNome.trim()) u.principalNome = NOME_PADRAO;
  if (!Array.isArray(u.lista)) u.lista = [];
  u.lista = u.lista.filter((x) => x && x.id && x.id !== ID_PRINCIPAL && typeof x.nome === 'string' && typeof x.caminho === 'string');
  return u;
}

/**
 * Lista completa das unidades (principal primeiro), já com a letra deste PC.
 * config.letter é a letra antiga da principal; config.unidadeLetras guarda
 * a letra de cada unidade neste computador.
 */
function listarUnidades(index, config = {}) {
  const u = metaUnidades(index);
  const letras = (config && config.unidadeLetras) || {};
  const principal = {
    id: ID_PRINCIPAL,
    nome: u.principalNome,
    caminho: '/',
    principal: true,
    letra: letras[ID_PRINCIPAL] || config.letter || 'T',
    at: u.principalAt || 0,
  };
  const extras = u.lista.filter((x) => !x.apagada).map((x) => ({
    id: x.id,
    nome: x.nome,
    caminho: norm(x.caminho),
    principal: false,
    letra: letras[x.id] || x.letra || '',
    canalId: x.canalId || null,
    at: x.at || 0,
  }));
  return [principal, ...extras];
}

function acharUnidade(index, config, id) {
  return listarUnidades(index, config).find((x) => x.id === id) || null;
}

/** Nome já usado por outra unidade? (sem diferenciar maiúsculas) */
function nomeEmUso(index, config, nome, ignorarId) {
  const k = keyOf('/' + nome);
  return listarUnidades(index, config).some((x) => x.id !== ignorarId && keyOf('/' + x.nome) === k);
}

function novoId() {
  return 'u' + crypto.randomBytes(8).toString('hex');
}

/**
 * Junta meta.unidades de dois computadores: vale a mudança mais recente de
 * cada unidade (inclusive a exclusão, que fica como marca "apagada").
 */
function mesclarUnidades(base, local, remoto) {
  const lados = [base, remoto, local].filter((x) => x && typeof x === 'object');
  if (!lados.length) return undefined;
  let principalNome = NOME_PADRAO, principalAt = 0;
  for (const lado of lados) {
    const at = Number(lado.principalAt) || 0;
    if (typeof lado.principalNome === 'string' && lado.principalNome.trim() && at >= principalAt) {
      principalNome = lado.principalNome;
      principalAt = at;
    }
  }
  const porId = new Map();
  for (const lado of lados) {
    for (const x of Array.isArray(lado.lista) ? lado.lista : []) {
      if (!x || !x.id || x.id === ID_PRINCIPAL) continue;
      const atual = porId.get(x.id);
      if (!atual || (Number(x.at) || 0) >= (Number(atual.at) || 0)) porId.set(x.id, { ...x });
    }
  }
  return { principalNome, principalAt, lista: [...porId.values()] };
}

module.exports = {
  ID_PRINCIPAL, NOME_PADRAO, NOME_MAX,
  validarNomeUnidade, validarLetra, metaUnidades, listarUnidades, acharUnidade,
  nomeEmUso, novoId, mesclarUnidades,
  caminhoDaUnidade: (nome) => '/' + nome,
  nomeDoCaminho: (caminho) => baseOf(caminho),
};
