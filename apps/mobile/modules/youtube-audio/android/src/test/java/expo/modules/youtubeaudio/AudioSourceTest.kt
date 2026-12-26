package expo.modules.youtubeaudio

import java.io.IOException
import kotlin.concurrent.thread
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioSourceTest {
  private val host = FakeHost(bytes(300_000))
  private val source = host.source()

  private fun failure(job: () -> Unit) = assertThrows(Failure::class.java) { job() }.code

  @Test
  fun readsAPieceAndThenTheRest() {
    assertArrayEquals(host.data.copyOf(100_000), source.all(limit = 100_000))
    assertEquals(300_000, source.total)
    assertArrayEquals(host.data.copyOfRange(100_000, 300_000), source.all(from = 100_000))
    assertEquals(listOf(0L..99_999L, 100_000L..299_999L), host.requests)
    assertEquals(1, host.resolves.size)
  }

  @Test
  fun readsNothingPastTheEnd() {
    source.all()
    assertEquals(0, source.all(from = 300_000).size)
    assertEquals(1, host.requests.size)
  }

  @Test
  fun aRefusedLinkIsReplacedThroughQuickJsInTheSameFormat() {
    source.all(limit = 1000)
    host.trouble += 403
    assertArrayEquals(host.data.copyOfRange(1000, 300_000), source.all(from = 1000))
    assertEquals(listOf(null to false, "140" to true), host.resolves)
  }

  @Test
  fun givesUpWhenEveryLinkIsRefused() {
    host.trouble.addAll(listOf(403, 403, 403))
    assertEquals("failed", failure { source.all() })
    assertEquals(3, host.requests.size)
  }

  @Test
  fun aLinkAboutToExpireIsReplacedBeforeItFails() {
    var now = 1000L
    host.expiresAt = 5000
    val source = host.source(now = { now })
    source.all(limit = 1000)
    now = 4950
    host.expiresAt = 9000
    assertArrayEquals(host.data.copyOfRange(1000, 2000), source.all(from = 1000, limit = 1000))
    assertEquals(listOf(null to false, "140" to false), host.resolves)
  }

  @Test
  fun aBrokenConnectionGoesOnFromWhereItWas() {
    host.cutAt += 70_000
    assertArrayEquals(host.data, source.all())
    assertEquals(listOf(0L, 70_000L), host.requests.map { it.first })
  }

  @Test
  fun aServerErrorIsTriedAgain() {
    host.trouble += 503
    assertArrayEquals(host.data, source.all())
  }

  @Test
  fun tooManyRequestsEndsAtOnce() {
    host.trouble += 429
    assertEquals("rate_limited", failure { source.all() })
    assertEquals(1, host.requests.size)
  }

  @Test
  fun anAnswerThatIgnoresTheRangeIsNotUsed() {
    host.trouble += 200
    assertEquals("failed", failure { source.all() })
  }

  @Test
  fun aFileThatChangedIsNotMixedWithTheOldOne() {
    assertEquals(AudioSource.CHANGED, failure { host.source("140", 299_999).all(from = 1000) })
    host.itag = "251"
    assertEquals(AudioSource.CHANGED, failure { host.source("140", 300_000).all(from = 1000) })
  }

  @Test
  fun waitsOnceUntilTheLinkOpens() {
    // The clock stands still, as on a phone that runs behind.
    host.availableAt = 1001
    val began = System.nanoTime()
    source.all(limit = 1000)
    source.all(from = 1000, limit = 1000)
    val took = (System.nanoTime() - began) / 1_000_000
    assertTrue("took $took ms", took in 900..1900)
  }

  @Test
  fun aStopCutsAWaitShort() {
    host.trouble += IOException("no route")
    val stop = Stop()
    val stopper = thread { Thread.sleep(50); stop.request() }
    val began = System.nanoTime()
    assertThrows(Stopped::class.java) { source.all(stop = stop) }
    assertTrue(System.nanoTime() - began < 900_000_000)
    stopper.join()
  }

  @Test
  fun aStopWhileALinkIsNotOpenYetKeepsItForTheNextReader() {
    host.availableAt = 1001
    val stop = Stop()
    val stopper = thread { Thread.sleep(50); stop.request() }
    assertThrows(Stopped::class.java) { source.all(stop = stop) }
    stopper.join()
    assertArrayEquals(host.data, source.all())
    assertEquals(1, host.resolves.size)
  }

  @Test
  fun aFailureOfTheReceiverIsNotTakenForABrokenConnection() {
    assertEquals("no_space", failure { source.read(0, 10, Stop()) { _, _ -> throw Failure("no_space", "") } })
    assertEquals(1, host.requests.size)
  }

  @Test
  fun hostsAndVersions() {
    assertTrue(isAudioHost("rr1---sn-x.googlevideo.com"))
    for (host in listOf("googlevideo.com", "googlevideo.com.evil.example", "evilgooglevideo.com")) {
      assertTrue(host, !isAudioHost(host))
    }
    assertTrue(isNewer("2027.01.05", "2026.12.12"))
    assertTrue(isNewer("2026.12.12.1", "2026.12.12"))
    for (version in listOf("2026.12.12", "2026.9.30", "", "../2027.01.01", "2027")) {
      assertTrue(version, !isNewer(version, "2026.12.12"))
    }
  }
}
