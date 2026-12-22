package expo.modules.youtubeaudio

import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.URL
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class StreamServerTest {
  private val id = "abc-_FGHijk"
  private val host = FakeHost(bytes(3_000_000))
  private val asked = mutableListOf<String>()
  private val server = StreamServer { asked += it; host.source() }

  private fun get(url: String, range: String? = null) =
    (URL(url).openConnection() as HttpURLConnection).apply { range?.let { setRequestProperty("Range", it) } }

  @Test
  fun playsTheWholeFile() {
    val answer = get(server.open(id))
    assertEquals(200, answer.responseCode)
    assertEquals("audio/mp4", answer.contentType)
    assertEquals(3_000_000, answer.contentLength)
    assertArrayEquals(host.data, answer.inputStream.readBytes())
  }

  @Test
  fun answersASeek() {
    val answer = get(server.open(id), "bytes=2000000-")
    assertEquals(206, answer.responseCode)
    assertEquals("bytes 2000000-2999999/3000000", answer.getHeaderField("Content-Range"))
    assertArrayEquals(host.data.copyOfRange(2_000_000, 3_000_000), answer.inputStream.readBytes())
  }

  @Test
  fun answersARangeInsideTheStart() {
    val answer = get(server.open(id), "bytes=10-19")
    assertArrayEquals(host.data.copyOfRange(10, 20), answer.inputStream.readBytes())
  }

  @Test
  fun refusesAPlacePastTheEnd() {
    val answer = get(server.open(id), "bytes=3000000-")
    assertEquals(416, answer.responseCode)
    assertEquals("bytes */3000000", answer.getHeaderField("Content-Range"))
  }

  @Test
  fun theUrlOutlivesARefusedLink() {
    val url = server.open(id)
    host.trouble += 403
    assertArrayEquals(host.data, get(url).inputStream.readBytes())
    assertEquals(2, host.resolves.size)
  }

  @Test
  fun aVideoThatCannotPlaySaysSoBeforePlayback() {
    val server = StreamServer { AudioSource({ _, _ -> throw Failure("live", "") }, host::open) }
    assertEquals("live", assertThrows(Failure::class.java) { server.open(id) }.code)
  }

  @Test
  fun onlyTheRightSecretAndAVideoIdGetAnything() {
    val url = URL(server.open(id))
    assertTrue(InetAddress.getByName(url.host).isLoopbackAddress)
    val secret = url.path.split('/')[1]
    asked.clear()
    val wrong = listOf("/", "/$id", "/${"0".repeat(32)}/$id", "/$secret/..", "/$secret/../$id", "/$secret/abc", "/$secret/$id/x")
    for (path in wrong) assertEquals(path, 404, get("http://127.0.0.1:${url.port}$path").responseCode)
    assertEquals(emptyList<String>(), asked)
  }
}
