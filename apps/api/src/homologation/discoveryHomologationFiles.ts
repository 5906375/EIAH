/** Utilitários locais de homologação. Nenhum acesso a arquivos durante o import. */
import fs from "node:fs";
import path from "node:path";

function insideGitRepository(start: string) {
  let current = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(current, ".git"))) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/** Valida um arquivo explícito. Nunca consulta o ambiente nem registra o valor. */
export function loadPrivateCredential(file: string, allowedKey: string, knownKeys: readonly string[]): string {
  if (!path.isAbsolute(file)) throw new Error("credencial: caminho deve ser absoluto");
  if (!knownKeys.includes(allowedKey)) throw new Error("credencial: provider não autorizado");
  const dir = path.dirname(file);
  const parent = fs.lstatSync(dir);
  const uid = process.getuid?.();
  if (!parent.isDirectory() || (parent.mode & 0o777) !== 0o700 || (uid !== undefined && parent.uid !== uid)) {
    throw new Error("credencial: diretório privado deve ser 0700");
  }
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) {
    throw new Error("credencial: esperado arquivo regular sem link simbólico");
  }
  if (insideGitRepository(dir)) throw new Error("credencial: arquivo dentro de repositório Git");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  let content: string;
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || (uid !== undefined && st.uid !== uid) || (st.mode & 0o777) !== 0o600) {
      throw new Error("credencial: esperado arquivo privado 0600 do usuário");
    }
    content = fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
  let value: string | null = null;
  for (const raw of content.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) throw new Error("credencial: formato esperado CHAVE=VALOR");
    const key = line.slice(0, eq).trim();
    if (key === allowedKey) {
      if (value !== null) throw new Error("credencial: chave duplicada");
      value = line.slice(eq + 1).trim();
    } else if (knownKeys.includes(key)) {
      throw new Error("credencial: arquivo contém credencial de provider não autorizado (privilégio mínimo)");
    } else {
      throw new Error("credencial: chave inesperada no arquivo");
    }
  }
  if (!value) throw new Error("credencial: chave do provider autorizado ausente ou vazia");
  return value;
}

/** Trava em diretório privado. Uma trava órfã exige revisão do proprietário. */
export function acquireLedgerLock(ledgerPath: string) {
  const lockPath = ledgerPath + ".lock";
  let fd: number;
  try {
    fd = fs.openSync(lockPath, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw new Error("ledger: trava existente");
  }
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      try {
        const own = fs.fstatSync(fd);
        const current = fs.lstatSync(lockPath, { throwIfNoEntry: false });
        if (current && current.dev === own.dev && current.ino === own.ino) fs.unlinkSync(lockPath);
      } finally {
        fs.closeSync(fd);
      }
    },
  };
}

export async function withLedgerLock<T>(ledgerPath: string, work: () => Promise<T>): Promise<T> {
  const lock = acquireLedgerLock(ledgerPath);
  try {
    return await work();
  } finally {
    lock.release();
  }
}
