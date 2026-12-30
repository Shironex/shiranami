-- Lyrics repair: what a user corrected about one track's lyrics.
--
-- Additive, like every post-baseline migration: one new table, nothing
-- altered, so the `user_version` floor stays 8 and a rolled-back build simply
-- never reads it.
--
-- One row per repaired track, removed with the track. `choice` is which lyrics
-- the track shows: `auto` (the normal source ladder), `picked` (the text stored
-- here, which needs no network and wins over every file and cache) or `none`
-- (the user said this song has no lyrics). `offset_ms` shifts the timed lines
-- the track shows, positive meaning later. A row that would say `auto` with no
-- offset is deleted instead of stored.
--
-- Repairs never write lyric files or tags. `VACUUM INTO` backups carry the
-- table with the rest of the library.

CREATE TABLE IF NOT EXISTS `lyrics_repairs` (
	`track_id` text PRIMARY KEY REFERENCES `tracks`(`id`) ON DELETE CASCADE,
	`choice` text NOT NULL CHECK (`choice` IN ('auto', 'picked', 'none')),
	`synced_lrc` text,
	`plain` text,
	`offset_ms` integer NOT NULL DEFAULT 0,
	`updated_at` text NOT NULL
);
