//! Which parts of the audio each song keeps.
//!
//! Chapter times and the parts to leave out are both measured on the untouched
//! video, and the audio is downloaded untouched, so subtracting one from the
//! other here never shifts a song's start.

use shiranami_core::models::DownloadChapter;

/// A stretch of the source, in milliseconds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Range {
    /// Where it starts.
    pub start: u32,
    /// Where it ends.
    pub end: u32,
}

/// Shorter than this is the edge of a cut, not music.
const SHORTEST_MS: u32 = 1_000;

/// A song in more pieces than this is not being cleaned, it is being shredded.
/// Each piece opens the source once more, so this also bounds the command.
const MAX_PIECES: usize = 40;

/// What each chapter keeps once `talk` is left out.
///
/// An empty list means the whole chapter was talk and no song comes of it. When
/// that would leave no song at all, the times are not believed and every
/// chapter is kept whole: the user asked for these songs.
pub fn keep(chapters: &[DownloadChapter], talk: &[Range]) -> Vec<Vec<Range>> {
    let kept: Vec<Vec<Range>> = chapters
        .iter()
        .map(|chapter| subtract(whole(chapter), talk))
        .collect();

    if kept.iter().all(Vec::is_empty) {
        return chapters
            .iter()
            .map(|chapter| vec![whole(chapter)])
            .collect();
    }
    kept
}

fn whole(chapter: &DownloadChapter) -> Range {
    Range {
        start: chapter.start_ms,
        end: chapter.end_ms,
    }
}

fn subtract(song: Range, talk: &[Range]) -> Vec<Range> {
    let mut talk: Vec<Range> = talk
        .iter()
        .filter(|part| part.end > part.start && part.start < song.end && part.end > song.start)
        .copied()
        .collect();
    if talk.is_empty() {
        return vec![song];
    }
    talk.sort_by_key(|part| part.start);

    let mut pieces = Vec::new();
    let mut from = song.start;
    for part in talk {
        pieces.push(Range {
            start: from,
            end: part.start.max(from),
        });
        from = from.max(part.end);
    }
    pieces.push(Range {
        start: from,
        end: song.end.max(from),
    });

    pieces.retain(|piece| piece.end - piece.start >= SHORTEST_MS);
    if pieces.len() > MAX_PIECES {
        return vec![song];
    }
    pieces
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chapter(start_ms: u32, end_ms: u32) -> DownloadChapter {
        DownloadChapter {
            start_ms,
            end_ms,
            ..DownloadChapter::default()
        }
    }

    fn range(start: u32, end: u32) -> Range {
        Range { start, end }
    }

    #[test]
    fn nothing_to_leave_out_keeps_every_chapter_whole() {
        assert_eq!(
            keep(&[chapter(0, 500), chapter(500, 90_000)], &[]),
            vec![vec![range(0, 500)], vec![range(500, 90_000)]]
        );
    }

    #[test]
    fn talk_is_taken_out_of_the_middle_the_edges_and_across_a_boundary() {
        let chapters = [chapter(0, 60_000), chapter(60_000, 120_000)];
        assert_eq!(
            keep(&chapters, &[range(20_000, 30_000)])[0],
            vec![range(0, 20_000), range(30_000, 60_000)]
        );
        assert_eq!(
            keep(&chapters, &[range(50_000, 70_000)]),
            vec![vec![range(0, 50_000)], vec![range(70_000, 120_000)]]
        );
    }

    #[test]
    fn overlapping_and_unsorted_parts_are_merged() {
        assert_eq!(
            keep(
                &[chapter(0, 60_000)],
                &[
                    range(30_000, 40_000),
                    range(10_000, 35_000),
                    range(12_000, 13_000)
                ]
            )[0],
            vec![range(0, 10_000), range(40_000, 60_000)]
        );
    }

    #[test]
    fn a_chapter_that_is_all_talk_gives_no_song() {
        let kept = keep(
            &[chapter(0, 60_000), chapter(60_000, 90_000)],
            &[range(0, 59_500)],
        );
        assert_eq!(kept, vec![vec![], vec![range(60_000, 90_000)]]);
    }

    #[test]
    fn times_that_would_leave_no_song_are_ignored() {
        assert_eq!(
            keep(&[chapter(0, 60_000)], &[range(0, 600_000)]),
            vec![vec![range(0, 60_000)]]
        );
    }

    #[test]
    fn a_song_in_too_many_pieces_is_kept_whole() {
        let talk: Vec<Range> = (0..200)
            .map(|index| range(index * 4_000, index * 4_000 + 1_000))
            .collect();
        assert_eq!(
            keep(&[chapter(0, 800_000)], &talk),
            vec![vec![range(0, 800_000)]]
        );
    }
}
