/**
 * Transcribe an audio buffer via Groq's Whisper endpoint.
 *
 * Tuned for messaging-platform voice notes, which arrive as OGG containers
 * with `audio/opus` MIME type. Groq identifies the format by filename
 * extension, not by Content-Type, so an OGG-wrapped Opus stream must be
 * submitted as `audio.ogg` — `audio.opus` (raw Opus, no container) is
 * rejected with "invalid file format".
 *
 * Uses Node 18+'s built-in FormData / Blob so we don't pull in the
 * `form-data` npm dep.
 */
import { log } from '../log.js';

const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';

export async function transcribeAudioBuffer(
  audioBuffer: ArrayBuffer,
  groqApiKey: string,
  mimeType = 'audio/opus',
): Promise<string> {
  if (audioBuffer.byteLength === 0) {
    throw new Error('Empty audio buffer — download may have failed');
  }

  // Groq identifies format by extension. audio/opus → audio.ogg (OGG
  // container holding Opus); audio/mpeg → audio.mp3; anything else
  // defaults to .ogg with its original content-type.
  const ext = mimeType === 'audio/mpeg' ? 'mp3' : 'ogg';
  const submittedContentType = mimeType === 'audio/opus' ? 'audio/ogg' : mimeType;

  const blob = new Blob([audioBuffer], { type: submittedContentType });
  const form = new FormData();
  form.append('file', blob, `audio.${ext}`);
  form.append('model', 'whisper-large-v3-turbo');

  log.info('Sending to Groq for transcription', {
    mimeType,
    submittedContentType,
    size: audioBuffer.byteLength,
    filename: `audio.${ext}`,
  });

  const res = await fetch(GROQ_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${groqApiKey}` },
    body: form,
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Groq transcription error: ${err}`);
  }

  const result = (await res.json()) as { text: string };
  return result.text;
}
