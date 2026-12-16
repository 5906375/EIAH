-- Aplicar no eiah-news-editorial. Não altera tabelas editoriais existentes.
CREATE TABLE IF NOT EXISTS news_import_receipts (
 radar_id TEXT NOT NULL,
 external_id TEXT NOT NULL,
 payload_hash TEXT NOT NULL,
 item_hash TEXT NOT NULL,
 edition_id TEXT,
 received_at TEXT NOT NULL,
 PRIMARY KEY(radar_id,external_id),
 UNIQUE(radar_id,item_hash)
);
CREATE TABLE IF NOT EXISTS news_import_limits (
 radar_id TEXT PRIMARY KEY,
 attempts INTEGER NOT NULL,
 reset_at INTEGER NOT NULL
);
