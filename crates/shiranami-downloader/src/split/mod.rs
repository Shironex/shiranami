//! Turning one long video into separate songs, by its chapters.
//!
//! The audio is downloaded once, untouched, into a private work folder, and
//! each song is cut from it by ffmpeg straight to a tagged MP3. yt-dlp can split
//! by itself, but it names the pieces from untrusted titles, writes every
//! chapter including the unwanted ones, leaves the full mix behind, and would
//! encode everything twice.
//!
//! [`names`] makes paths out of titles, [`ranges`] decides which parts of the
//! audio a song keeps, [`tags`] what it is called, [`staging`] is the
//! work folder, and [`publish`] moves the finished set into the downloads
//! folder, all or none.

pub mod names;
pub mod publish;
pub mod ranges;
pub mod staging;
pub mod tags;

mod run;

pub(crate) use run::{split, to_ms};
