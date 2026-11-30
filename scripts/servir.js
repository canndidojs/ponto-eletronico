// Servidor estático local para ver wireframes e o app no Simple Browser do VS Code ou no celular (mesma rede).
// Uso: node scripts/servir.js [pasta] [porta]   — padrão: wireframes 5173
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join, normalize, extname, resolve, sep } from 'node:path';

const raiz = resolve(process.argv[2] ?? 'wireframes');
const porta = Number(process.argv[3] ?? 5173);
const tipos = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

// Se a pasta tiver um _headers (gerado pelo build para o Cloudflare Pages), aplica os cabeçalhos
// do bloco /* também aqui, para testar a CSP localmente. Sem HSTS e sem upgrade para https,
// que não fazem sentido em http://localhost.
function cabecalhosDoSite() {
  try {
    const linhas = readFileSync(join(raiz, '_headers'), 'utf8').split(/\r?\n/);
    const h = {};
    let dentro = false;
    for (const l of linhas) {
      if (/^\S/.test(l)) { dentro = l.trim() === '/*'; continue; }
      const m = dentro && l.match(/^\s+([\w-]+):\s*(.+)$/);
      if (m) h[m[1]] = m[2];
    }
    delete h['Strict-Transport-Security'];
    if (h['Content-Security-Policy']) h['Content-Security-Policy'] = h['Content-Security-Policy'].replace(/;\s*upgrade-insecure-requests/, '');
    return h;
  } catch {
    return {};
  }
}

createServer(async (req, res) => {
  try {
    let caminho = normalize(join(raiz, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
    // Só dentro da pasta servida ("wireframes-x" não pode passar por "wireframes").
    if (caminho !== raiz && !caminho.startsWith(raiz + sep)) { res.writeHead(403).end(); return; }
    if (caminho.split(sep).some(p => p.startsWith('.'))) { res.writeHead(404).end(); return; }
    if ((await stat(caminho)).isDirectory()) caminho = join(caminho, 'index.html');
    const corpo = await readFile(caminho);
    res.writeHead(200, { 'Content-Type': tipos[extname(caminho)] ?? 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', ...cabecalhosDoSite() }).end(corpo);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Não encontrado');
  }
}).listen(porta, '0.0.0.0', () => {
  console.log(`Servindo ${raiz}`);
  console.log(`  VS Code / este PC: http://localhost:${porta}/`);
  for (const lista of Object.values(networkInterfaces()))
    for (const r of lista ?? []) if (r.family === 'IPv4' && !r.internal) console.log(`  Celular (mesma rede): http://${r.address}:${porta}/`);
});
