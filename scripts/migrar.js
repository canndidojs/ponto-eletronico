// Aplica as migrations de db/migrations no banco apontado por DATABASE_URL.
// Cada arquivo roda uma única vez, em ordem, dentro de uma transação.
// Um arquivo já aplicado não pode mudar: o checksum é conferido a cada execução.
import pg from 'pg';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const pasta = join(import.meta.dirname, '..', 'db', 'migrations');
const { DATABASE_URL, AMBIENTE, DATABASE_CA, SUPABASE_URL } = process.env;
const confirmado = process.argv.includes('--confirmar');

if (!DATABASE_URL || !AMBIENTE) {
  console.error('Defina DATABASE_URL e AMBIENTE (use npm run migrar:homolog ou migrar:prod).');
  process.exit(1);
}
if (AMBIENTE === 'producao' && !confirmado) {
  console.error('Produção exige --confirmar. Rode antes em homologação.');
  process.exit(1);
}

const arquivos = readdirSync(pasta).filter(a => a.endsWith('.sql')).sort();
const sha = texto => createHash('sha256').update(texto).digest('hex');

// Conexão sempre com TLS e certificado conferido contra o CA do Supabase
// (Project Settings > Database > SSL Configuration > Download certificate).
if (!DATABASE_CA) {
  console.error('Defina DATABASE_CA com o caminho do certificado do Supabase (prod-ca-2021.crt).');
  process.exit(1);
}
const url = new URL(DATABASE_URL);
url.searchParams.delete('sslmode');

// Trava contra misturar projetos: o banco precisa ser do mesmo projeto da SUPABASE_URL do .env.
// O código do projeto aparece no usuário do pooler (postgres.<ref>) ou no host direto (db.<ref>.supabase.co).
const refDoBanco = decodeURIComponent(url.username).match(/^postgres\.([a-z0-9]+)$/)?.[1]
  ?? url.hostname.match(/^db\.([a-z0-9]+)\.supabase\.co$/)?.[1];
const refDoApp = SUPABASE_URL ? new URL(SUPABASE_URL).hostname.split('.')[0] : null;
if (!refDoBanco || !refDoApp || refDoBanco !== refDoApp) {
  console.error(`DATABASE_URL (projeto ${refDoBanco ?? '?'}) e SUPABASE_URL (projeto ${refDoApp ?? '?'}) não são do mesmo projeto.`);
  process.exit(1);
}
console.log(`Ambiente: ${AMBIENTE} · projeto Supabase: ${refDoBanco}`);
const cliente = new pg.Client({
  connectionString: url.toString(),
  ssl: { ca: readFileSync(DATABASE_CA, 'utf8'), rejectUnauthorized: true },
});
await cliente.connect();

try {
  // Impede duas execuções simultâneas no mesmo banco.
  await cliente.query("select pg_advisory_lock(hashtext('ponto_migracoes'))");
  await cliente.query(`
    create table if not exists _migracoes (
      arquivo text primary key,
      checksum text not null,
      aplicada_em timestamptz not null default now()
    )`);

  const aplicadas = new Map(
    (await cliente.query('select arquivo, checksum from _migracoes')).rows.map(r => [r.arquivo, r.checksum])
  );

  for (const arquivo of aplicadas.keys()) {
    if (!arquivos.includes(arquivo)) throw new Error(`${arquivo} foi aplicada no banco mas não existe mais no repositório.`);
  }

  let novas = 0;
  for (const arquivo of arquivos) {
    const sql = readFileSync(join(pasta, arquivo), 'utf8');
    const soma = sha(sql);

    if (aplicadas.has(arquivo)) {
      if (aplicadas.get(arquivo) !== soma) {
        throw new Error(`${arquivo} foi alterada depois de aplicada. Crie uma nova migration em vez de editar.`);
      }
      continue;
    }

    process.stdout.write(`[${AMBIENTE}] aplicando ${arquivo}... `);
    await cliente.query('begin');
    try {
      await cliente.query(sql);
      await cliente.query('insert into _migracoes (arquivo, checksum) values ($1, $2)', [arquivo, soma]);
      await cliente.query('commit');
    } catch (e) {
      await cliente.query('rollback');
      throw e;
    }
    console.log('ok');
    novas++;
  }

  console.log(novas ? `${novas} migration(s) aplicada(s) em ${AMBIENTE}.` : `${AMBIENTE} já está atualizado.`);
} catch (e) {
  console.error(`\nErro: ${e.message}`);
  process.exitCode = 1;
} finally {
  await cliente.end();
}
