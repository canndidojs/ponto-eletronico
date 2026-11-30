// Tema claro/escuro. Carregado no <head> (sem module/defer) para aplicar antes de pintar a tela.
// Sem escolha salva, segue o sistema. Botões com [data-tema] alternam e guardam a escolha.
(() => {
  const CHAVE = 'ponto-tema';
  const r = document.documentElement;
  let salvo = null;
  try { salvo = localStorage.getItem(CHAVE); } catch { /* navegador sem storage */ }
  if (salvo === 'light' || salvo === 'dark') r.dataset.theme = salvo;

  const escuro = () => (r.dataset.theme ? r.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches);

  function atualizar() {
    const e = escuro();
    for (const b of document.querySelectorAll('[data-tema]')) {
      const rotulo = e ? 'Usar tema claro' : 'Usar tema escuro';
      b.setAttribute('aria-label', rotulo);
      b.title = rotulo;
      const t = b.querySelector('[data-tema-texto]');
      if (t) t.textContent = e ? 'Tema claro' : 'Tema escuro';
      const u = b.querySelector('use');
      if (u) u.setAttribute('href', e ? '#i-sol' : '#i-lua');
    }
  }

  addEventListener('DOMContentLoaded', () => {
    atualizar();
    for (const b of document.querySelectorAll('[data-tema]')) {
      b.addEventListener('click', () => {
        r.dataset.theme = escuro() ? 'light' : 'dark';
        try { localStorage.setItem(CHAVE, r.dataset.theme); } catch { /* ignora */ }
        atualizar();
      });
    }
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', atualizar);
  });
})();
