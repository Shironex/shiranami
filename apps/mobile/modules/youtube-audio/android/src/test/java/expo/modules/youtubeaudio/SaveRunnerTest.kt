package expo.modules.youtubeaudio

import java.io.File
import java.io.IOException
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SaveRunnerTest {
  @get:Rule
  val folder = TemporaryFolder()

  private val a = "aaaaaaaaaaa"
  private val b = "bbbbbbbbbbb"
  private val c = "ccccccccccc"
  private val hosts = mutableMapOf<String, FakeHost>()
  private lateinit var tracks: File
  private lateinit var listFile: File
  private lateinit var list: SaveList
  private lateinit var runner: SaveRunner

  private val phone = object : SavePhone {
    var online: () -> Boolean = { true }
    var free = 1L shl 40
    var resolveFailure: Failure? = null
    var coverWorks = true
    val sources = mutableListOf<Save>()

    override fun source(save: Save): AudioSource {
      sources += save
      val host = host(save.id)
      return AudioSource(
        { itag, solve -> resolveFailure?.let { throw it }; host.resolve(itag, solve) },
        host::open, save.itag, save.total, retryMs = 1
      )
    }

    override fun saveCover(videoId: String, target: File) =
      if (coverWorks) target.writeText("jpg") else throw IOException("404")

    override fun online() = online.invoke()
    override fun freeBytes() = free
    override fun cancelRequests() = Unit
  }

  private fun host(id: String) = hosts.getOrPut(id) { FakeHost(bytes(200_000 + id[0].code)) }

  private fun add(vararg ids: String) = ids.forEach { list.add(Save(it, "Song $it", "Band", 60.0)) }

  private fun files() = tracks.list().orEmpty().sorted()

  private fun states() = list.all().map { it.state }

  /** What the app sees after its process was ended and started again. */
  private fun restart() {
    list = SaveList(listFile)
    runner = SaveRunner(list, tracks, File(folder.root, "art"), phone, offlineLimitMs = 60, offlinePollMs = 20, progressEveryMs = 0)
  }

  @Before
  fun setUp() {
    tracks = File(folder.root, "tracks")
    listFile = File(folder.root, "saves.json")
    restart()
  }

  @Test
  fun savesTheLineInOrder() {
    add(a, b)
    assertTrue(runner.run(Stop()))
    assertEquals(listOf(a, b), phone.sources.map { it.id })
    assertEquals(listOf("yt-$a.m4a", "yt-$b.m4a"), files())
    assertArrayEquals(host(a).data, File(tracks, "yt-$a.m4a").readBytes())
    val saved = list.find(a)!!
    assertEquals(SaveState.SAVED, saved.state)
    assertEquals(host(a).data.size.toLong(), saved.total)
    assertEquals(File(tracks, "yt-$a.m4a").path, saved.file)
    assertEquals(File(folder.root, "art/yt-$a.jpg").path, saved.cover)
  }

  @Test
  fun aFinishedSongWaitsForTheLibraryAcrossARestart() {
    add(a)
    runner.run(Stop())
    restart()
    assertEquals(listOf(SaveState.SAVED), states())
    assertTrue(runner.run(Stop()))
    assertEquals(1, phone.sources.size)
  }

  @Test
  fun aMissingCoverDoesNotFailTheSong() {
    phone.coverWorks = false
    add(a)
    runner.run(Stop())
    assertEquals(SaveState.SAVED, list.find(a)!!.state)
    assertNull(list.find(a)!!.cover)
  }

  @Test
  fun aStoppedRunContinuesTheSameFileAfterARestart() {
    add(a)
    val stop = Stop()
    host(a).beforeRead = { if (File(tracks, "yt-$a.part").length() >= 65_536) runner.stop(stop) }
    assertFalse(runner.run(stop))
    assertEquals(listOf("yt-$a.part"), files())
    val kept = File(tracks, "yt-$a.part").length()

    restart()
    host(a).beforeRead = {}
    host(a).requests.clear()
    assertEquals(listOf(SaveState.QUEUED), states())
    assertTrue(runner.run(Stop()))
    assertEquals(kept, host(a).requests.first().first)
    assertArrayEquals(host(a).data, File(tracks, "yt-$a.m4a").readBytes())
  }

  @Test
  fun aRunStoppedBecauseTheNetworkWentSaysSo() {
    add(a)
    val stop = Stop()
    host(a).beforeRead = { phone.online = { false }; runner.stop(stop) }
    assertFalse(runner.run(stop))
    assertEquals(listOf(SaveState.OFFLINE), states())
    restart()
    assertEquals(listOf(SaveState.OFFLINE), states())
    phone.online = { true }
    host(a).beforeRead = {}
    assertTrue(runner.run(Stop()))
    assertEquals(listOf(SaveState.SAVED), states())
  }

  @Test
  fun startsOverWhenTheFileChangedMeanwhile() {
    add(a)
    val stop = Stop()
    host(a).beforeRead = { if (File(tracks, "yt-$a.part").length() > 0) runner.stop(stop) }
    runner.run(stop)
    host(a).beforeRead = {}
    host(a).data = bytes(150_000)
    assertTrue(runner.run(Stop()))
    assertArrayEquals(host(a).data, File(tracks, "yt-$a.m4a").readBytes())
  }

  @Test
  fun cancellingTheRunningSongRemovesItAndGoesOn() {
    add(a, b)
    host(a).beforeRead = { if (File(tracks, "yt-$a.part").length() > 0) runner.cancel(a) }
    assertTrue(runner.run(Stop()))
    assertEquals(listOf("yt-$b.m4a"), files())
    assertEquals(listOf(b), list.all().map { it.id })
  }

  @Test
  fun cancelAllLeavesNothingBehindButFinishedSongs() {
    add(a, b, c)
    host(b).beforeRead = { if (File(tracks, "yt-$b.part").length() > 0) runner.cancelAll() }
    assertTrue(runner.run(Stop()))
    assertEquals(listOf("yt-$a.m4a"), files())
    assertEquals(listOf(a), list.all().map { it.id })
  }

  @Test
  fun aSongThatCannotBeSavedDoesNotStopTheRest() {
    add(a, b)
    host(a).trouble.addAll(listOf(403, 403, 403))
    assertTrue(runner.run(Stop()))
    assertEquals(listOf(SaveState.FAILED, SaveState.SAVED), states())
    assertEquals("failed", list.find(a)!!.error)
    assertEquals(listOf("yt-$b.m4a"), files())
  }

  @Test
  fun aFailedSongCanBeTriedAgainAndGoesToTheEnd() {
    add(a, b)
    host(a).trouble += 429
    runner.run(Stop())
    assertEquals(listOf(SaveState.FAILED, SaveState.FAILED), states())
    add(a)
    assertEquals(listOf(b, a), list.all().map { it.id })
    runner.run(Stop())
    assertEquals(SaveState.SAVED, list.find(a)!!.state)
  }

  @Test
  fun aBotCheckEndsTheWholeLineInsteadOfAskingForEachSong() {
    phone.resolveFailure = Failure("bot_check", "")
    add(a, b, c)
    assertTrue(runner.run(Stop()))
    assertEquals(1, phone.sources.size)
    assertEquals(listOf("bot_check", "bot_check", "bot_check"), list.all().map { it.error })
  }

  @Test
  fun aFullPhoneIsNoticedBeforeAndDuringTheDownload() {
    add(a)
    phone.free = 1000
    runner.run(Stop())
    assertEquals("no_space", list.find(a)!!.error)
    assertEquals(0, phone.sources.size)

    // Room for the reserve, not for the song on top of it.
    phone.free = SaveRunner.SPARE_BYTES + 1000
    add(a)
    runner.run(Stop())
    assertEquals("no_space", list.find(a)!!.error)
    assertEquals(emptyList<String>(), files())
  }

  @Test
  fun waitsForTheNetworkAndThenGoesOn() {
    var asked = 0
    phone.online = { ++asked > 2 }
    add(a)
    val seen = mutableSetOf<SaveState>()
    list.onChange = { seen += states() }
    assertTrue(runner.run(Stop()))
    assertTrue(SaveState.OFFLINE in seen)
    assertEquals(listOf(SaveState.SAVED), states())
  }

  @Test
  fun givesUpForNowWhenOfflineForLongAndKeepsTheHalf() {
    add(a)
    phone.online = { host(a).requests.isEmpty() }
    host(a).cutAt += 65_536
    host(a).beforeRead = { if (File(tracks, "yt-$a.part").length() > 0) host(a).trouble.addAll(List(9) { IOException("gone") }) }
    assertFalse(runner.run(Stop()))
    assertEquals(listOf(SaveState.OFFLINE), states())
    assertEquals(65_536, File(tracks, "yt-$a.part").length())
  }

  @Test
  fun removesPartsNobodyWaitsForAndNothingElse() {
    tracks.mkdirs()
    listOf("yt-$a.part", "yt-$b.m4a", "deadbeef.mp3.part", "yt-short.part").forEach { File(tracks, it).writeText("x") }
    assertTrue(runner.run(Stop()))
    assertEquals(listOf("deadbeef.mp3.part", "yt-$b.m4a", "yt-short.part"), files())
  }

  @Test
  fun aDamagedListCountsAsEmpty() {
    for (text in listOf("", "{", "[{}]", """[{"id":"$a","state":"NO"}]""")) {
      listFile.writeText(text)
      restart()
      assertEquals(emptyList<Save>(), list.all())
    }
  }

  @Test
  fun aSongAlreadyInLineIsNotAddedTwice() {
    add(a, a)
    assertEquals(1, list.all().size)
  }
}
