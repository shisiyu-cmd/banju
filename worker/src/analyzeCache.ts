// Cache only reusable judgments. Neither chat text, prompts nor credentials are stored in plaintext.
const TTL_MS = 20 * 60 * 1000;
const schema = "CREATE TABLE IF NOT EXISTS analyze_cache (key TEXT PRIMARY KEY, expires INTEGER NOT NULL, value BLOB NOT NULL)";
const ready = new WeakSet<D1Database>();

async function ensure(db: D1Database) {
  if (ready.has(db)) return;
  await db.prepare(schema).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS analyze_expiry ON analyze_cache(expires)").run();
  ready.add(db);
}

export async function pruneAnalyzeCache(db: D1Database, now: number) {
  await ensure(db);
  await db.prepare("DELETE FROM analyze_cache WHERE expires <= ?").bind(now).run();
}

const encoder = new TextEncoder();
export async function analyzeCache(db: D1Database, scope: unknown, input: unknown) {
  // Split digest: D1's lookup key alone cannot decrypt its payload.
  const digest = await crypto.subtle.digest("SHA-512", encoder.encode(JSON.stringify(["judge-v2", scope, input])));
  const id = Array.from(new Uint8Array(digest, 0, 32), v => v.toString(16).padStart(2, "0")).join("");
  const key = await crypto.subtle.importKey("raw", digest.slice(32), "AES-GCM", false, ["encrypt", "decrypt"]);
  await ensure(db);
  return {
    async get() {
      const row = await db.prepare("SELECT value FROM analyze_cache WHERE key = ? AND expires > ?")
        .bind(id, Date.now()).first<{ value: ArrayBuffer | number[] }>();
      if (!row) return null;
      const blob = new Uint8Array(row.value);
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: blob.slice(0, 12) }, key, blob.slice(12));
      return JSON.parse(new TextDecoder().decode(plain)) as Record<string, unknown>;
    },
    async put(result: Record<string, unknown>) {
      const data = encoder.encode(JSON.stringify(result));
      if (data.length > 192 * 1024) return;
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data);
      const blob = new Uint8Array(12 + encrypted.byteLength);
      blob.set(iv);
      blob.set(new Uint8Array(encrypted), 12);
      await db.prepare("INSERT OR REPLACE INTO analyze_cache (key, expires, value) VALUES (?, ?, ?)")
        .bind(id, Date.now() + TTL_MS, blob).run();
    },
  };
}
