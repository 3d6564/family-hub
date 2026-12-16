ALTER TABLE users ADD COLUMN pin_hash TEXT;
ALTER TABLE households ADD COLUMN pin_failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK(pin_failed_attempts >= 0);
ALTER TABLE households ADD COLUMN pin_locked_until TEXT;
