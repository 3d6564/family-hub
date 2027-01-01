CREATE TABLE anylist_capabilities (
  household_id INTEGER PRIMARY KEY REFERENCES households(id) ON DELETE CASCADE,
  provider_enabled INTEGER NOT NULL DEFAULT 1 CHECK(provider_enabled IN (0,1)),
  meal_feed_id INTEGER REFERENCES calendar_feeds(id) ON DELETE SET NULL,
  meal_enabled INTEGER NOT NULL DEFAULT 0 CHECK(meal_enabled IN (0,1))
);
