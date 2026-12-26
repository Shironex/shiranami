const RATE = 8000;
/** Long enough that the song does not end while a flow is still looking at it. */
const SECONDS = 600;
/** A slow four note figure, so a person listening can tell it is the test file. */
const NOTES = [220, 277.18, 329.63, 277.18];

/** A mono 16-bit PCM WAV of soft sine notes. */
export function toneWav() {
  const samples = RATE * SECONDS;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const note = NOTES[Math.floor(i / RATE) % NOTES.length];
    const fade = Math.sin(Math.PI * ((i % RATE) / RATE));
    wav.writeInt16LE(
      Math.round(Math.sin((2 * Math.PI * note * i) / RATE) * fade * 8000),
      44 + i * 2
    );
  }
  return wav;
}
