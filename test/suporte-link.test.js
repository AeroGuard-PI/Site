const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const publicDir = path.join(__dirname, '..', 'public');

function ler(relativo) {
  return fs.readFileSync(path.join(publicDir, relativo), 'utf8');
}

const telasPosLogin = [
  'dashboard.html',
  'visao-geral.html',
  'maquinas.html',
  'cpu.html',
  'disco.html',
  'memoria.html',
  'redes.html',
  'analise-preditiva.html',
  'cadastro-funcionarios.html'
];

const telasPreLogin = ['index.html', 'login.html', 'cadastro.html'];

test('telas pós-login carregam auth.js, dashboard.css e contêm sidebar__bottom', () => {
  for (const tela of telasPosLogin) {
    const html = ler(tela);
    assert.ok(html.includes('js/auth.js'), tela + ' sem js/auth.js');
    assert.ok(html.includes('css/dashboard.css'), tela + ' sem css/dashboard.css');
    assert.ok(html.includes('sidebar__bottom'), tela + ' sem sidebar__bottom');
  }
});

test('telas pré-login não contêm sidebar__bottom', () => {
  for (const tela of telasPreLogin) {
    const html = ler(tela);
    assert.ok(!html.includes('sidebar__bottom'), tela + ' contém sidebar__bottom');
  }
});

test('auth.js tem URL do portal Jira, target, rel e classe .btn-suporte', () => {
  const js = ler(path.join('js', 'auth.js'));
  assert.ok(
    js.includes('https://aeroguard-sptech.atlassian.net/servicedesk/customer/portal/1'),
    'URL do portal ausente em auth.js'
  );
  assert.ok(js.includes('target = "_blank"'), 'target = "_blank" ausente em auth.js');
  assert.ok(js.includes('rel = "noopener noreferrer"'), 'rel = "noopener noreferrer" ausente em auth.js');
  assert.ok(js.includes('.btn-suporte'), '.btn-suporte ausente em auth.js');
});

test('dashboard.css estiliza .sidebar__bottom .btn-suporte', () => {
  const css = ler(path.join('css', 'dashboard.css'));
  assert.ok(css.includes('.sidebar__bottom .btn-suporte'), '.sidebar__bottom .btn-suporte ausente em dashboard.css');
});
