/**
 * A user-configured OpenAI-compatible speech service (`POST {baseUrl}/audio/speech`).
 * Its voices join the Read Aloud voice picker as one group; synced as the
 * `custom_tts` replica kind with `apiKey` and `customHeaders` encrypted.
 */
export interface CustomTTSService {
  id: string;
  name: string;
  /** e.g. https://api.openai.com/v1 */
  baseUrl: string;
  apiKey?: string;
  model: string;
  /** Style instructions for models that take them (e.g. gpt-4o-mini-tts). */
  instructions?: string;
  /** Audio format to request; unset means MP3. 'none' sends no format, for
   * services that only produce their own default (often WAV). */
  responseFormat?: 'mp3' | 'wav' | 'none';
  /** How much text a request carries; unset means a sentence. */
  requestText?: 'sentence' | 'paragraph';
  /** Pause between paragraphs in milliseconds (at 1.0x rate); unset uses the default. */
  paragraphPauseMs?: number;
  /** Comma-separated voice names, used instead of asking the service, for
   * services that can't list their voices (e.g. Gemini behind a gateway). */
  voices?: string;
  /** Sent with each request to the service. */
  customHeaders?: Record<string, string>;
  /** JSON object put over the request body (see withExtraBody), for services
   * that differ from OpenAI's; `{{voice}}` is the selected voice. */
  extraBody?: string;
  disabled?: boolean;
  addedAt: number;
  updatedAt: number;
  deletedAt?: number;
  reincarnation?: string;
  lastSeenCipher?: Record<string, string>;
}
