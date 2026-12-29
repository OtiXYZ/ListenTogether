-- Keep the existing plain-text fallback and receipt IDs for older clients.
ALTER TABLE site_notices ADD COLUMN document_json TEXT;
