//! What a song cut from a mix is called.
//!
//! A chapter title is usually `Song` or `Artist - Song`, sometimes with a track
//! number in front, and nothing says which. A wrong artist is worse than the
//! channel's name, so the split is taken only when the left half can be one.

use std::sync::LazyLock;

use regex::Regex;
use shiranami_core::models::{DownloadChapter, split_artist_title};
use shiranami_metadata::lookup::is_non_artist_prefix;

use crate::split::names::printable;

/// The tags of one song.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SongTags {
    /// The song's name.
    pub title: String,
    /// The artist in the chapter title, or the channel.
    pub artist: String,
    /// The mix's name.
    pub album: String,
    /// The channel, which is what keeps the mix one album in the library.
    pub album_artist: String,
    /// The chapter's place in the video.
    pub track: u32,
    /// `YYYY`, when the upload date is known.
    pub year: Option<String>,
}

/// What the songs of one mix share.
#[derive(Debug, Clone, Default)]
pub struct Mix {
    /// The video's title.
    pub title: String,
    /// The channel's name.
    pub channel: String,
    /// `YYYY`, when known.
    pub year: Option<String>,
}

/// `3. `, `03) `, `3.Title` or `3 - ` in front of a title.
static NUMBER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^#?0*([0-9]{1,3})(?:\s*[.)]\s+|\s+[-\x{2013}]\s+|[.)])(.+)$")
        .expect("a valid pattern")
});

/// Left halves that name a part of the mix.
static PART: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:(?:track|part|pt|chapter|side|disc|disk|cd|vol|volume|song|intro|outro|interlude|bonus)\b[\s.#]*[a-z0-9]?[0-9]*|[0-9\W]+)$")
        .expect("a valid pattern")
});

/// The tags for `chapter`.
pub fn song(chapter: &DownloadChapter, mix: &Mix) -> SongTags {
    let raw = printable(&chapter.title);
    let named = without_number(&raw, chapter.index);

    let (artist, title) = match split_artist_title(named) {
        (Some(artist), Some(title))
            if !is_non_artist_prefix(&artist) && !PART.is_match(&artist) =>
        {
            (artist, title)
        }
        _ => (printable(&mix.channel), named.to_owned()),
    };

    SongTags {
        title: if title.is_empty() {
            unnamed(&mix.title, chapter.index)
        } else {
            title
        },
        artist,
        album: printable(&mix.title),
        album_artist: printable(&mix.channel),
        track: chapter.index,
        year: mix.year.clone(),
    }
}

/// Drop a leading track number, but only this chapter's own: `99 - Problems`
/// as chapter 4 keeps its name, and so does `3.5 Hours` as chapter 3.
fn without_number(title: &str, index: u32) -> &str {
    let Some(captures) = NUMBER.captures(title) else {
        return title;
    };
    let (Some(number), Some(rest)) = (captures.get(1), captures.get(2)) else {
        return title;
    };
    let is_decimal = !title[..rest.start()].ends_with(char::is_whitespace)
        && rest
            .as_str()
            .starts_with(|next: char| next.is_ascii_digit());
    if is_decimal || number.as_str().parse() != Ok(index) {
        return title;
    }
    rest.as_str()
}

/// A chapter with no title is named after its mix, which needs no translation.
fn unnamed(mix: &str, index: u32) -> String {
    format!("{} ({index})", printable(mix)).trim().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tags(index: u32, title: &str) -> (String, String) {
        let mix = Mix {
            title: "Night Mix".to_owned(),
            channel: "Some Channel".to_owned(),
            year: None,
        };
        let chapter = DownloadChapter {
            index,
            title: title.to_owned(),
            ..DownloadChapter::default()
        };
        let tags = song(&chapter, &mix);
        assert_eq!(tags.album, "Night Mix");
        assert_eq!(tags.album_artist, "Some Channel");
        assert_eq!(tags.track, index);
        (tags.artist, tags.title)
    }

    #[track_caller]
    fn check(index: u32, title: &str, artist: &str, name: &str) {
        assert_eq!(tags(index, title), (artist.to_owned(), name.to_owned()));
    }

    #[test]
    fn a_plain_title_belongs_to_the_channel() {
        check(1, "Rainy Window", "Some Channel", "Rainy Window");
        check(1, "Jay-Z", "Some Channel", "Jay-Z");
    }

    #[test]
    fn an_artist_in_front_is_taken() {
        check(2, "Nujabes - Feather", "Nujabes", "Feather");
        check(2, "Jay-Z - Encore - Live", "Jay-Z", "Encore - Live");
    }

    #[test]
    fn this_chapters_own_number_is_dropped() {
        for title in [
            "3. Nujabes - Feather",
            "03) Nujabes - Feather",
            "3.Nujabes - Feather",
            "#3 - Nujabes - Feather",
        ] {
            check(3, title, "Nujabes", "Feather");
        }
        check(4, "99 - Problems", "Some Channel", "99 - Problems");
        check(3, "3.5 Hours", "Some Channel", "3.5 Hours");
        check(3, "3. 99 Problems", "Some Channel", "99 Problems");
        check(1, "1:20 AM", "Some Channel", "1:20 AM");
        check(4, "7 Years", "Some Channel", "7 Years");
    }

    #[test]
    fn a_left_half_that_names_no_artist_is_not_believed() {
        for title in [
            "Nightcore - Sorry",
            "Part 2 - Rain",
            "Intro - Rain",
            "Side B - Rain",
            "1:20 - Rain",
        ] {
            check(9, title, "Some Channel", title);
        }
        check(9, "Discovery - Rain", "Discovery", "Rain");
    }

    #[test]
    fn an_empty_title_is_named_after_the_mix() {
        check(5, "", "Some Channel", "Night Mix (5)");
        check(5, " \u{0}\u{202e} ", "Some Channel", "Night Mix (5)");
    }

    #[test]
    fn line_breaks_and_control_characters_never_reach_a_tag() {
        check(5, "a\nb\u{7}", "Some Channel", "a b");
    }
}
