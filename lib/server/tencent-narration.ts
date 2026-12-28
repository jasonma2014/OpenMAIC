import { randomUUID } from 'node:crypto';
import { tts } from 'tencentcloud-sdk-nodejs-tts';
import { TTSRateLimitError, type TTSGenerationResult } from '@/lib/audio/tts-providers';

// 智瑜, the same premium voice tested in the console. Do not accept a voice,
// endpoint or model from a lesson: other voices use different resource packs.
export const TENCENT_PREMIUM_VOICE = 101001;

export class NarrationUnavailable extends Error {
  constructor(readonly reason: 'quota' | 'unavailable') {
    super('Tencent TTS: ' + reason);
  }
}

const packageErrors = new Set([
  'UnsupportedOperation.NoFreeAccount',
  'UnsupportedOperation.PkgExhausted',
  'UnsupportedOperation.AccountArrears',
]);

export function createTencentNarrator() {
  const secretId = process.env.TTS_TENCENT_SECRET_ID?.trim();
  const secretKey = process.env.TTS_TENCENT_SECRET_KEY?.trim();
  if (!secretId || !secretKey) throw new NarrationUnavailable('unavailable');
  const client = new tts.v20190823.Client({
    credential: { secretId, secretKey },
    region: '',
    profile: {
      signMethod: 'TC3-HMAC-SHA256',
      httpProfile: { endpoint: 'tts.tencentcloudapi.com', reqTimeout: 30 },
    },
  });

  return async (text: string, signal?: AbortSignal): Promise<TTSGenerationResult> => {
    signal?.throwIfAborted();
    const session = randomUUID();
    const result = await client
      .TextToVoice({
        Text: text,
        SessionId: session,
        VoiceType: TENCENT_PREMIUM_VOICE,
        SampleRate: 16000,
        Codec: 'mp3',
      })
      .catch((error: unknown) => {
        signal?.throwIfAborted();
        // Never put SDK request data (including the lecture text) in a job error.
        const code =
          error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
        if (code === 'LimitExceeded.AccessLimit' || code === 'RequestLimitExceeded') {
          throw new TTSRateLimitError('tencent-tts', 'Tencent TTS rate limit');
        }
        throw new NarrationUnavailable(packageErrors.has(code) ? 'quota' : 'unavailable');
      });
    signal?.throwIfAborted();
    const audio = Buffer.from(result.Audio ?? '', 'base64');
    if (
      (result.SessionId && result.SessionId !== session) ||
      audio.length < 4 ||
      !(
        audio.toString('ascii', 0, 3) === 'ID3' ||
        (audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0)
      )
    ) {
      throw new NarrationUnavailable('unavailable');
    }
    return { audio, format: 'mp3' };
  };
}
