-- Splitting a long download into songs by its chapters.
--
-- Additive, like every post-baseline migration: one nullable column and one
-- table, nothing altered, so the `user_version` floor stays 8. An older build
-- ignores both; a queued split it finds downloads as one file.
--
-- `download_queue.chapters` is a JSON array of the chapters to cut (index,
-- title, times, and the written file once the item is done). It is what lets a
-- split resume, or finish importing, after a restart.
--
-- `chapter_tracks` says which library track came from which part of which
-- video. It is not a second `youtube_mappings`: that table answers "which video
-- plays this track", and a share link built from it for song 7 of a mix would
-- open the whole mix. Rows go with their track, so a song removed from the
-- library can be downloaded again.

ALTER TABLE `download_queue` ADD `chapters` text;

CREATE TABLE IF NOT EXISTS `chapter_tracks` (
	`track_id` text PRIMARY KEY,
	`youtube_id` text NOT NULL,
	`start_ms` integer NOT NULL,
	`end_ms` integer NOT NULL,
	CONSTRAINT `fk_chapter_tracks_track_id_tracks_id_fk` FOREIGN KEY (`track_id`) REFERENCES `tracks`(`id`) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS `idx_chapter_tracks_youtube_id` ON `chapter_tracks`(`youtube_id`);
