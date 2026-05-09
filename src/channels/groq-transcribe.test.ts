import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../log.js', () => ({
  log: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const { transcribeAudioBuffer } = await import('./groq-transcribe.js');

describe('transcribeAudioBuffer', () => {
  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('throws on empty buffer without calling Groq', async () => {
    await expect(transcribeAudioBuffer(new ArrayBuffer(0), 'k', 'audio/opus')).rejects.toThrow(
      'Empty audio buffer — download may have failed',
    );
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('submits audio.ogg with audio/ogg content-type for audio/opus input', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ text: 'hello world' }),
    });
    const buf = new ArrayBuffer(8);
    new Uint8Array(buf).fill(1);

    const result = await transcribeAudioBuffer(buf, 'test-key', 'audio/opus');
    expect(result).toBe('hello world');

    const [, init] = mockFetch.mock.calls[0];
    const form = init.body as FormData;
    const file = form.get('file') as File | Blob;
    // Blob in Node 22 exposes `type`; File additionally exposes `name`.
    expect((file as { type?: string }).type).toBe('audio/ogg');
    const name = (file as { name?: string }).name;
    if (name !== undefined) {
      expect(name).toBe('audio.ogg');
    }
    expect(form.get('model')).toBe('whisper-large-v3-turbo');
    expect(init.headers.Authorization).toBe('Bearer test-key');
  });

  it('submits audio.mp3 with audio/mpeg for audio/mpeg input', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ text: 'transcript' }),
    });
    const buf = new ArrayBuffer(8);
    new Uint8Array(buf).fill(1);

    await transcribeAudioBuffer(buf, 'test-key', 'audio/mpeg');

    const [, init] = mockFetch.mock.calls[0];
    const form = init.body as FormData;
    const file = form.get('file') as Blob;
    expect(file.type).toBe('audio/mpeg');
  });

  it('throws on Groq API error response', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      text: async () => '{"error":{"message":"invalid format"}}',
    });
    const buf = new ArrayBuffer(8);
    new Uint8Array(buf).fill(1);

    await expect(transcribeAudioBuffer(buf, 'test-key', 'audio/opus')).rejects.toThrow('Groq transcription error');
  });
});
