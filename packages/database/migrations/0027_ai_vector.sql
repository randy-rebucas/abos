-- Milestone 8a: pgvector for knowledge embeddings (ADR-032). Creating an extension needs a privileged
-- role; managed PostgreSQL services allow pgvector for their admin role.
CREATE EXTENSION IF NOT EXISTS vector;
