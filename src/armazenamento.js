'use strict';
// Armazenamento padrão do Windows: aponta as pastas conhecidas do usuário
// (Documentos, Downloads, Músicas, Imagens e Vídeos) para dentro da unidade
// principal do TOP-SDD, igual à tela "Alterar onde o novo conteúdo é salvo"
// das Configurações do Windows. Aquela tela só lista discos locais, então a
// unidade montada nunca aparece nela; aqui o apontamento é feito direto no
// registro do usuário (User Shell Folders + Shell Folders), sem admin.
// Aplicativos novos e mapas offline o Windows não deixa tirar do disco
// local, por isso eles ficam de fora.

const CHAVE_USER = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders';
const CHAVE_SHELL = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders';

// chave do registro -> pasta criada na unidade -> valor padrão do Windows
const PASTAS = [
  { chave: 'Personal', pasta: 'Documentos', padrao: '%USERPROFILE%\\Documents' },
  { chave: '{374DE290-123F-4565-9164-39C4925E467B}', pasta: 'Downloads', padrao: '%USERPROFILE%\\Downloads' },
  { chave: 'My Music', pasta: 'Músicas', padrao: '%USERPROFILE%\\Music' },
  { chave: 'My Pictures', pasta: 'Imagens', padrao: '%USERPROFILE%\\Pictures' },
  { chave: 'My Video', pasta: 'Vídeos', padrao: '%USERPROFILE%\\Videos' },
];

const letraOk = (letra) => /^[A-Za-z]$/.test(String(letra || ''));

/** Pastas que serão criadas na raiz da unidade (ex.: T:\Documentos). */
function pastasNaUnidade(letra) {
  if (!letraOk(letra)) throw new Error('Letra de unidade inválida.');
  const L = String(letra).toUpperCase();
  return PASTAS.map((p) => `${L}:\\${p.pasta}`);
}

/** Comandos `reg add` para colocar a unidade como armazenamento padrão. */
function comandosAtivar(letra) {
  if (!letraOk(letra)) throw new Error('Letra de unidade inválida.');
  const L = String(letra).toUpperCase();
  const cmds = [];
  for (const p of PASTAS) {
    const destino = `${L}:\\${p.pasta}`;
    cmds.push(['add', CHAVE_USER, '/v', p.chave, '/t', 'REG_EXPAND_SZ', '/d', destino, '/f']);
    cmds.push(['add', CHAVE_SHELL, '/v', p.chave, '/t', 'REG_SZ', '/d', destino, '/f']);
  }
  return cmds;
}

/** Comandos `reg add` para voltar as pastas ao padrão do Windows (disco C:). */
function comandosDesfazer() {
  const cmds = [];
  for (const p of PASTAS) {
    cmds.push(['add', CHAVE_USER, '/v', p.chave, '/t', 'REG_EXPAND_SZ', '/d', p.padrao, '/f']);
    cmds.push(['add', CHAVE_SHELL, '/v', p.chave, '/t', 'REG_SZ', '/d', p.padrao, '/f']);
  }
  return cmds;
}

module.exports = { PASTAS, pastasNaUnidade, comandosAtivar, comandosDesfazer };
