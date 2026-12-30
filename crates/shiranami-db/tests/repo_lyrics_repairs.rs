//! Lyrics repairs: one row per track, gone with the track.

#[path = "support/library.rs"]
mod support;

use shiranami_core::models::lyrics::LyricsChoice;
use shiranami_db::repo::{lyrics_repairs, tracks};

use support::{add_track, fresh};

#[tokio::test]
async fn a_pick_is_stored_and_resets_the_offset() {
    let mut library = fresh().await;
    let id = add_track(library.conn(), "/music/a.mp3", "A").await;

    lyrics_repairs::set_offset(library.conn(), &id, 700)
        .await
        .expect("offset");
    lyrics_repairs::set_content(
        library.conn(),
        &id,
        LyricsChoice::Picked,
        Some("[00:01.00]Hi"),
        Some("Hi"),
    )
    .await
    .expect("pick");

    let row = lyrics_repairs::get(library.conn(), &id)
        .await
        .expect("read")
        .expect("a row");
    assert_eq!(row.choice, LyricsChoice::Picked);
    assert_eq!(row.synced_lrc.as_deref(), Some("[00:01.00]Hi"));
    assert_eq!(row.offset_ms, 0);
}

#[tokio::test]
async fn an_automatic_row_without_an_offset_is_not_kept() {
    let mut library = fresh().await;
    let id = add_track(library.conn(), "/music/a.mp3", "A").await;

    lyrics_repairs::set_offset(library.conn(), &id, -250)
        .await
        .expect("offset");
    assert!(
        lyrics_repairs::chosen_track_ids(library.conn())
            .await
            .expect("ids")
            .is_empty(),
        "an offset alone leaves the lyrics automatic"
    );
    lyrics_repairs::set_offset(library.conn(), &id, 0)
        .await
        .expect("reset");
    assert_eq!(
        lyrics_repairs::get(library.conn(), &id)
            .await
            .expect("read"),
        None
    );

    lyrics_repairs::set_content(library.conn(), &id, LyricsChoice::None, Some("x"), None)
        .await
        .expect("none");
    let row = lyrics_repairs::get(library.conn(), &id)
        .await
        .expect("read")
        .expect("a row");
    assert_eq!(row.synced_lrc, None, "only a pick keeps text");

    lyrics_repairs::set_content(library.conn(), &id, LyricsChoice::Auto, None, None)
        .await
        .expect("auto");
    assert_eq!(
        lyrics_repairs::get(library.conn(), &id)
            .await
            .expect("read"),
        None
    );
}

#[tokio::test]
async fn a_repair_is_removed_with_its_track_and_needs_one() {
    let mut library = fresh().await;
    let id = add_track(library.conn(), "/music/a.mp3", "A").await;
    lyrics_repairs::set_content(library.conn(), &id, LyricsChoice::None, None, None)
        .await
        .expect("none");

    tracks::remove(library.conn(), &id).await.expect("remove");

    assert_eq!(
        lyrics_repairs::get(library.conn(), &id)
            .await
            .expect("read"),
        None
    );
    assert!(
        lyrics_repairs::set_offset(library.conn(), "missing", 100)
            .await
            .is_err()
    );
}
