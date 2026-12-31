//! File and folder names for the songs of a split download.
//!
//! Every name here starts as text an uploader typed. [`safe`] is the only way
//! it reaches a path: whatever goes in, what comes out is one path component
//! that both Windows and macOS accept, never a separator, a `..` or an option.

use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};
use unicode_normalization::UnicodeNormalization;

/// Longest name, in characters. Folder plus file stays under the 260-character
/// path limit Windows still applies, with room for the downloads folder.
const MAX_CHARS: usize = 80;

/// Longest name, in UTF-8 bytes. File systems cap a component at 255 bytes, and
/// 80 characters of Japanese alone are 240.
const MAX_BYTES: usize = 160;

/// Characters Windows refuses in a name. macOS refuses only `/` and `:`.
const REFUSED: &str = "<>:\"/\\|?*";

/// Names Windows keeps for devices, with or without an extension.
const DEVICES: [&str; 4] = ["CON", "PRN", "AUX", "NUL"];

/// Turn untrusted text into part of a file name. Empty when nothing is left.
pub fn safe(raw: &str) -> String {
    let mut spaced = String::with_capacity(raw.len());
    for character in raw.nfc() {
        if is_invisible(character) {
            continue;
        }
        if character.is_whitespace() || REFUSED.contains(character) {
            if !spaced.ends_with(' ') {
                spaced.push(' ');
            }
        } else {
            spaced.push(character);
        }
    }

    let mut name = String::new();
    let trimmed = spaced.trim_start_matches(|character| is_edge(character) || character == '-');
    for character in trimmed.chars().take(MAX_CHARS) {
        if name.len() + character.len_utf8() > MAX_BYTES {
            break;
        }
        name.push(character);
    }
    name.truncate(name.trim_end_matches(is_edge).len());
    name
}

/// Text with its control and invisible characters removed, for a tag.
pub fn printable(raw: &str) -> String {
    raw.chars()
        .map(|character| {
            if character.is_whitespace() {
                ' '
            } else {
                character
            }
        })
        .filter(|character| !is_invisible(*character))
        .collect::<String>()
        .trim()
        .to_owned()
}

/// Windows drops trailing dots and spaces, and a leading dot hides the file.
fn is_edge(character: char) -> bool {
    character == '.' || character.is_whitespace()
}

/// Control characters, and the marks that reorder or hide the text around them.
fn is_invisible(character: char) -> bool {
    (character.is_control() && !character.is_whitespace())
        || matches!(
            character,
            '\u{200b}'
                | '\u{200e}'
                | '\u{200f}'
                | '\u{202a}'..='\u{202e}'
                | '\u{2066}'..='\u{2069}'
                | '\u{feff}'
        )
}

/// The folder the songs of one video go to, inside the downloads folder.
///
/// It carries the video's id, so two videos with the same title never share a
/// folder and splitting the same video again finds the same one.
pub fn folder(download_dir: &Path, title: &str, youtube_id: Option<&str>, url: &str) -> PathBuf {
    let id = youtube_id
        .filter(|id| is_video_id(id))
        .map_or_else(|| hashed(url), str::to_owned);

    let title = safe(title);
    let name = if title.is_empty() {
        format!("[{id}]")
    } else if is_device(&title) {
        format!("_{title} [{id}]")
    } else {
        format!("{title} [{id}]")
    };
    download_dir.join(name)
}

/// `03 Title.mp3`. The number makes repeated titles distinct and keeps the
/// songs in order in a file manager.
pub fn song(index: u32, total: u32, title: &str) -> String {
    let width = total.max(index).to_string().len().max(2);
    let title = safe(title);
    if title.is_empty() {
        format!("{index:0width$}.mp3")
    } else {
        format!("{index:0width$} {title}.mp3")
    }
}

/// The characters a video id is made of, and a length no id reaches.
fn is_video_id(id: &str) -> bool {
    (1..=32).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// A short stable stand-in for a video that has no usable id.
fn hashed(url: &str) -> String {
    Sha256::digest(url.as_bytes())
        .iter()
        .take(6)
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Whether Windows reads `name` as a device, which it decides on the part
/// before the first dot.
fn is_device(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_uppercase();
    let numbered = |prefix: &str| {
        stem.strip_prefix(prefix)
            .is_some_and(|rest| rest.len() == 1 && rest.bytes().all(|byte| byte.is_ascii_digit()))
    };
    DEVICES.contains(&stem.as_str()) || numbered("COM") || numbered("LPT")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Component;

    const URL: &str = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

    #[test]
    fn hostile_titles_stay_one_component_inside_the_folder() {
        for title in [
            "../../etc/passwd",
            "..",
            ".",
            "/etc/passwd",
            "C:\\Windows\\System32\\evil",
            "\\\\server\\share",
            "--exec=calc.exe",
            "-o",
            "a\0b",
            "line\nbreak",
            "\u{202e}3pm.exe",
            "CON",
            "nul.txt",
            "",
            "   ",
            "...",
            "?*<>|\":",
        ] {
            let root = Path::new("/downloads");
            let folder = folder(root, title, Some("dQw4w9WgXcQ"), URL);
            let path = folder.join(song(7, 12, title));

            let inside = path.strip_prefix(root).expect("stays inside");
            let parts: Vec<_> = inside.components().collect();
            assert_eq!(parts.len(), 2, "{title:?} gave {inside:?}");
            assert!(
                parts
                    .iter()
                    .all(|part| matches!(part, Component::Normal(_)))
            );

            // By component, not by `/`: Windows joins them with `\`, which is
            // also a character no name may hold.
            for part in &parts {
                let part = part.as_os_str().to_string_lossy();
                assert!(!part.contains(|c: char| REFUSED.contains(c) || c.is_control()));
                assert!(!part.starts_with(['-', '.', ' ']));
                assert!(!part.ends_with(['.', ' ']));
            }
            assert!(song(7, 12, title).starts_with("07"));
        }
    }

    #[test]
    fn a_very_long_title_is_cut_on_a_character_boundary() {
        for title in ["a".repeat(5_000), "夜".repeat(5_000), "🎵".repeat(5_000)] {
            let name = song(100, 100, &title);
            assert!(name.len() < 200, "{} bytes", name.len());
            assert!(name.chars().count() < 90);
        }
    }

    #[test]
    fn repeated_and_empty_titles_get_distinct_names() {
        let names: std::collections::BTreeSet<_> =
            (1..=100).map(|index| song(index, 100, "Intro")).collect();
        assert_eq!(names.len(), 100);
        assert!(names.contains("001 Intro.mp3"));
        assert_eq!(song(3, 9, ""), "03.mp3");
    }

    #[test]
    fn a_device_name_is_not_used_as_is() {
        let root = Path::new("/d");
        let of = |title: &str| {
            folder(root, title, Some("abc"), URL)
                .file_name()
                .expect("a name")
                .to_string_lossy()
                .into_owned()
        };
        assert_eq!(of("con.mix"), "_con.mix [abc]");
        assert_eq!(of("LPT1"), "_LPT1 [abc]");
        assert_eq!(of("Contact"), "Contact [abc]");
    }

    #[test]
    fn an_id_that_is_not_an_id_never_reaches_the_path() {
        let folder = folder(Path::new("/d"), "Mix", Some("../../x"), URL);
        let name = folder.file_name().expect("a name").to_string_lossy();
        assert!(name.starts_with("Mix [") && !name.contains('.'));
        assert_eq!(folder.parent(), Some(Path::new("/d")));
    }

    #[test]
    fn composed_and_decomposed_spellings_give_the_same_name() {
        assert_eq!(safe("Caf\u{e9}"), safe("Cafe\u{301}"));
    }
}
