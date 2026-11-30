-- User activity overview (SKILLY_SPEC.md §76.10): the per-user lookups the overview's counts and
-- lists run on every open. Each index covers a "by this person" read that had none, so a long
-- history costs index scans, not table scans. No table and no column is added.

-- Comments and thread messages a person wrote, newest first (§76.4 "Comments and messages"), and
-- the sent/received counts of their direct chats.
CREATE INDEX IF NOT EXISTS idx_messages_author_created ON messages (author_id, created_at DESC);

-- The conversations a person takes part in: the primary key leads with conversation_id, so the
-- "direct chats of this user" read (§76.4 "Direct chats") had no index to start from.
CREATE INDEX IF NOT EXISTS idx_conversation_participants_user ON conversation_participants (user_id);

-- Versions a person published (§76.4 "Skills").
CREATE INDEX IF NOT EXISTS idx_skill_versions_created_by ON skill_versions (created_by, created_at DESC)
  WHERE created_by IS NOT NULL;

-- AI calls a person made, grouped per feature (§76.4 "Integrations").
CREATE INDEX IF NOT EXISTS idx_ai_usage_user ON ai_usage (user_id) WHERE user_id IS NOT NULL;

-- Bundles a person downloaded: the primary key leads with skill_id (§76.4 "Installs").
CREATE INDEX IF NOT EXISTS idx_skill_downloads_user ON skill_downloads (user_id);

-- Audit rows ABOUT an account (§76.4 "Audit trail", "Events about their account"): provisioning,
-- deactivation, erasure, and the overview's own viewed/exported rows. Partial, so it stays small
-- next to the high-volume proposal and agent-key rows.
CREATE INDEX IF NOT EXISTS idx_audit_user_target ON audit_log (target_id, created_at DESC)
  WHERE target_type = 'user';
