// Só para os wireframes: tema claro/escuro guardado no navegador e igual nas três páginas.
// Carregado no <head> para aplicar antes de pintar (sem piscar).
(() => {
  const r = document.documentElement;
  const salvo = localStorage.getItem('ponto-tema');
  if (salvo === 'light' || salvo === 'dark') r.dataset.theme = salvo;
  addEventListener('DOMContentLoaded', () => {
    const b = document.getElementById('tema');
    if (!b) return;
    const rotulo = () => {
      const escuro = r.dataset.theme ? r.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
      b.querySelector('span') && (b.querySelector('span').textContent = escuro ? 'Tema claro' : 'Tema escuro');
      return escuro;
    };
    rotulo();
    b.onclick = e => {
      e.preventDefault();
      r.dataset.theme = rotulo() ? 'light' : 'dark';
      localStorage.setItem('ponto-tema', r.dataset.theme);
      rotulo();
    };
  });
})();
