//! Arguments for long videos: finding chapters, leaving talk out, cutting songs.
//!
//! Kept apart from [`crate::spawn::args`], whose ordinary download must stay
//! exactly as it is: nothing in that module can name SponsorBlock, so an
//! ordinary download cannot contact it.

use std::path::Path;

use crate::error::Result;
use crate::spawn::FfmpegAvailability;
use crate::spawn::args::{IGNORE_CONFIG, append_url_arg, owned};
use crate::split::ranges::Range;
use crate::split::tags::SongTags;

/// What counts as "not music" when talk is left out.
///
/// - `music_offtopic`: the parts of a music video that are not the music. The
///   category made for this.
/// - `sponsor`, `selfpromo`, `interaction`: ads, merch, "please subscribe".
/// - `intro`, `outro`: title cards and end screens.
///
/// Left alone on purpose: `preview` (in a mix this is often the first song's
/// own teaser), `filler` (the site itself calls it aggressive) and `hook`,
/// which marks an opening that is usually music.
pub const NOT_MUSIC: &str = "music_offtopic,sponsor,selfpromo,interaction,intro,outro";

/// What a run that asks SponsorBlock gets on top, to give up on it sooner.
///
/// yt-dlp waits this many seconds for an answer, 20 by default, and tries four
/// times. It has no setting for SponsorBlock alone. This one holds for the whole
/// run, so it is still long enough for a slow link, and the number of tries,
/// which reading the video needs too, stays as it is.
const GIVE_UP_SOONER: [&str; 2] = ["--socket-timeout", "8"];

/// The fields a lookup reads, one JSON object per video.
const LOOKUP_FIELDS: &str = "%(.{id,duration,chapters})j";

/// The fields a finished source download reports, once every step has run.
const SOURCE_FIELDS: &str =
    "after_move:%(.{filepath,uploader,channel,upload_date,sponsorblock_chapters})j";

/// Ask for a video's chapters without downloading anything.
///
/// # Errors
///
/// When `url` is not `http(s)`.
pub fn chapters(url: &str) -> Result<Vec<String>> {
    append_url_arg(
        &owned(&[
            IGNORE_CONFIG,
            "--no-playlist",
            "--skip-download",
            "--no-warnings",
            "--ignore-no-formats-error",
            "--print",
            LOOKUP_FIELDS,
        ]),
        url,
    )
}

/// One file, like [`crate::spawn::args::download`], with talk cut out of it.
///
/// yt-dlp shifts the chapter times it embeds by what it removed.
///
/// # Errors
///
/// When `url` is not `http(s)`.
pub fn download_without_talk(
    url: &str,
    output_template: &Path,
    print_to: &Path,
    ffmpeg: &FfmpegAvailability,
) -> Result<Vec<String>> {
    let mut argv = crate::spawn::args::download(url, output_template, print_to, ffmpeg)?;
    // Before the `--` that guards the URL.
    let at = argv.len().saturating_sub(2);
    let mut added = owned(&["--no-playlist", "--sponsorblock-remove", NOT_MUSIC]);
    added.extend(owned(&GIVE_UP_SOONER));
    argv.splice(at..at, added);
    Ok(argv)
}

/// The untouched audio of a video, to cut songs from.
///
/// With `mark_talk` the parts that are not music are looked up and reported,
/// never cut: cutting here would move every chapter after the cut.
///
/// # Errors
///
/// When `url` is not `http(s)`.
pub fn source(
    url: &str,
    output_template: &Path,
    print_to: &Path,
    ffmpeg: &FfmpegAvailability,
    mark_talk: bool,
) -> Result<Vec<String>> {
    let mut argv = owned(&[IGNORE_CONFIG]);
    if let FfmpegAvailability::Managed(directory) = ffmpeg {
        argv.push("--ffmpeg-location".to_owned());
        argv.push(directory.to_string_lossy().into_owned());
    }
    argv.extend(owned(&[
        "--no-playlist",
        "-f",
        "bestaudio/best",
        "--write-thumbnail",
        "--no-embed-metadata",
        "--no-embed-chapters",
        "--no-warnings",
        "--newline",
    ]));
    if mark_talk {
        argv.extend(owned(&["--sponsorblock-mark", NOT_MUSIC]));
        argv.extend(owned(&GIVE_UP_SOONER));
    }
    argv.extend(owned(&["--print-to-file", SOURCE_FIELDS]));
    argv.push(print_to.to_string_lossy().into_owned());
    argv.push("-o".to_owned());
    argv.push(output_template.to_string_lossy().into_owned());

    append_url_arg(&argv, url)
}

/// `ffmpeg` arguments every run here starts with. It never asks a question and
/// never replaces a file.
fn quiet() -> Vec<String> {
    owned(&["-hide_banner", "-nostdin", "-loglevel", "error", "-n"])
}

/// Turn whatever image the site serves into a JPEG every player can show.
pub fn cover(image: &Path, jpeg: &Path) -> Vec<String> {
    let mut argv = quiet();
    argv.push("-i".to_owned());
    argv.push(image.to_string_lossy().into_owned());
    argv.extend(owned(&[
        "-frames:v",
        "1",
        "-vf",
        "scale=w='min(1280,iw)':h=-2",
        "-q:v",
        "3",
    ]));
    argv.push(jpeg.to_string_lossy().into_owned());
    argv
}

/// Cut one song out of `source` into a tagged MP3 at `output`.
///
/// The source is opened once per range and each opening seeks to its start, so
/// the last song of a ten-hour mix costs no more than the first.
///
/// Titles go in as `key=value` in a single argument, so no title can become an
/// option, and there is no shell to escape from.
pub fn song(
    source: &Path,
    ranges: &[Range],
    cover: Option<&Path>,
    tags: &SongTags,
    output: &Path,
) -> Vec<String> {
    let mut argv = quiet();
    for range in ranges {
        argv.extend([
            "-ss".to_owned(),
            seconds(range.start),
            "-t".to_owned(),
            seconds(range.end - range.start),
            "-i".to_owned(),
            source.to_string_lossy().into_owned(),
        ]);
    }
    if let Some(cover) = cover {
        argv.push("-i".to_owned());
        argv.push(cover.to_string_lossy().into_owned());
    }

    if ranges.len() > 1 {
        let inputs: String = (0..ranges.len())
            .map(|index| format!("[{index}:a:0]"))
            .collect();
        argv.push("-filter_complex".to_owned());
        argv.push(format!("{inputs}concat=n={}:v=0:a=1[song]", ranges.len()));
        argv.extend(owned(&["-map", "[song]"]));
    } else {
        argv.extend(owned(&["-map", "0:a:0"]));
    }
    if cover.is_some() {
        argv.push("-map".to_owned());
        argv.push(format!("{}:v:0", ranges.len()));
        argv.extend(owned(&["-c:v", "copy", "-disposition:v:0", "attached_pic"]));
    }

    argv.extend(owned(&[
        // The source's own tags describe the whole mix.
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-c:a",
        "libmp3lame",
        "-q:a",
        "0",
        "-id3v2_version",
        "3",
    ]));

    let mut tag = |name: &str, value: &str| {
        if !value.is_empty() {
            argv.push("-metadata".to_owned());
            argv.push(format!("{name}={value}"));
        }
    };
    tag("title", &tags.title);
    tag("artist", &tags.artist);
    tag("album", &tags.album);
    tag("album_artist", &tags.album_artist);
    tag("track", &tags.track.to_string());
    tag("date", tags.year.as_deref().unwrap_or_default());

    argv.push(output.to_string_lossy().into_owned());
    argv
}

/// Milliseconds as the decimal seconds ffmpeg reads.
fn seconds(ms: u32) -> String {
    format!("{}.{:03}", ms / 1_000, ms % 1_000)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    const URL: &str = "https://youtu.be/abc";

    fn managed() -> FfmpegAvailability {
        FfmpegAvailability::Managed(PathBuf::from("/bin-dir"))
    }

    #[test]
    fn only_a_run_that_was_asked_to_names_sponsorblock() {
        let out = Path::new("/s/x");
        let names = |argv: &[String]| argv.iter().any(|arg| arg.contains("sponsorblock-"));

        assert!(!names(&chapters(URL).expect("accepted")));
        assert!(!names(
            &source(URL, out, out, &managed(), false).expect("accepted")
        ));
        assert!(names(
            &source(URL, out, out, &managed(), true).expect("accepted")
        ));
        assert!(names(
            &download_without_talk(URL, out, out, &managed()).expect("accepted")
        ));
    }

    #[test]
    fn cutting_talk_adds_to_the_ordinary_download_and_keeps_the_url_guarded() {
        let out = Path::new("/s/x");
        let plain = crate::spawn::args::download(URL, out, out, &managed()).expect("accepted");
        let cut = download_without_talk(URL, out, out, &managed()).expect("accepted");

        assert_eq!(cut[..plain.len() - 2], plain[..plain.len() - 2]);
        assert_eq!(
            cut[plain.len() - 2..],
            [
                "--no-playlist",
                "--sponsorblock-remove",
                NOT_MUSIC,
                "--socket-timeout",
                "8",
                "--",
                URL
            ]
        );
    }

    #[test]
    fn an_option_shaped_url_is_refused_everywhere() {
        let out = Path::new("/s/x");
        for url in ["--exec=calc.exe", "file:///etc/passwd"] {
            assert!(chapters(url).is_err());
            assert!(source(url, out, out, &managed(), true).is_err());
            assert!(download_without_talk(url, out, out, &managed()).is_err());
        }
    }

    fn tags(title: &str) -> SongTags {
        SongTags {
            title: title.to_owned(),
            artist: String::new(),
            album: "Mix".to_owned(),
            album_artist: "Channel".to_owned(),
            track: 2,
            year: Some("2024".to_owned()),
        }
    }

    #[test]
    fn a_whole_chapter_is_one_input_and_a_hostile_title_stays_a_value() {
        let argv = song(
            Path::new("/s/source.webm"),
            &[Range {
                start: 61_005,
                end: 90_000,
            }],
            None,
            &tags("-i /etc/passwd"),
            Path::new("/s/02.mp3"),
        );

        assert_eq!(
            argv[5..11],
            ["-ss", "61.005", "-t", "28.995", "-i", "/s/source.webm"]
        );
        assert!(argv.contains(&"title=-i /etc/passwd".to_owned()));
        assert!(!argv.iter().any(|arg| arg.starts_with("artist=")));
        assert_eq!(argv.last().map(String::as_str), Some("/s/02.mp3"));
    }

    #[test]
    fn a_song_in_pieces_is_joined_and_the_cover_is_the_input_after_them() {
        let range = Range {
            start: 0,
            end: 5_000,
        };
        let argv = song(
            Path::new("/s/a"),
            &[range, range],
            Some(Path::new("/s/cover.jpg")),
            &tags("Song"),
            Path::new("/s/02.mp3"),
        );

        assert!(argv.contains(&"[0:a:0][1:a:0]concat=n=2:v=0:a=1[song]".to_owned()));
        assert!(argv.contains(&"2:v:0".to_owned()));
    }
}
