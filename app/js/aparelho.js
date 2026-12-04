// O que fica guardado no celular: o cofre (token cifrado com o PIN) e a fila de marcações.

const COFRE = 'ponto-cofre';
const ITERACOES = 600000;

const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const deB64 = texto => Uint8Array.from(atob(texto), c => c.charCodeAt(0));

async function chaveDoPin(pin, sal) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: sal, iterations: ITERACOES },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export const temCofre = () => localStorage.getItem(COFRE) !== null;

export async function guardarCofre(pin, dados) {
  const sal = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cifra = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await chaveDoPin(pin, sal),
    new TextEncoder().encode(JSON.stringify(dados)));
  localStorage.setItem(COFRE, JSON.stringify({ sal: b64(sal), iv: b64(iv), cifra: b64(cifra) }));
}

/** Devolve os dados, ou null se o PIN estiver errado. */
export async function abrirCofre(pin) {
  try {
    const c = JSON.parse(localStorage.getItem(COFRE));
    const claro = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: deB64(c.iv) },
      await chaveDoPin(pin, deB64(c.sal)), deB64(c.cifra));
    return JSON.parse(new TextDecoder().decode(claro));
  } catch {
    return null;
  }
}

export const apagarCofre = () => localStorage.removeItem(COFRE);

// ---------- Fila (IndexedDB). A marcação é gravada aqui ANTES de ir para o servidor. ----------

let banco;
function abrirBanco() {
  banco ??= new Promise((ok, falha) => {
    const p = indexedDB.open('ponto', 1);
    p.onupgradeneeded = () => p.result.createObjectStore('fila', { keyPath: 'id' });
    p.onsuccess = () => ok(p.result);
    p.onerror = () => falha(p.error);
  });
  return banco;
}

async function operar(modo, acao) {
  const db = await abrirBanco();
  return new Promise((ok, falha) => {
    const t = db.transaction('fila', modo);
    const p = acao(t.objectStore('fila'));
    t.oncomplete = () => ok(p.result);
    t.onerror = t.onabort = () => falha(t.error);
  });
}

export const enfileirar = item => operar('readwrite', s => s.put(item));
export const retirar = id => operar('readwrite', s => s.delete(id));
export const pendentes = async cpf =>
  (await operar('readonly', s => s.getAll())).filter(i => i.cpf === cpf).sort((a, b) => a.dh - b.dh);
