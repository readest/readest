import { invoke } from '@tauri-apps/api/core';
import { addPluginListener, PluginListener } from '@tauri-apps/api/core';
import { getOSPlatform, getUserLocale } from '@/utils/misc';
import { isSameLang } from '@/utils/lang';
import { parseSSMLMarks } from '@/utils/ssml';
import { stubTranslation as _ } from '@/utils/misc';
import { TTSCapabilities, TTSClient, TTSMessageEvent } from './TTSClient';
import { TTSGranularity, TTSMark, TTSVoice, TTSVoicesGroup } from './types';
import { getSpokenText } from './spokenText';
import { TTSUtils } from './TTSUtils';
import { TTSController } from './TTSController';

type TTSEventPayload = {
  utteranceId: string;
} & TTSMessageEvent;

const ANDROID_INIT_TIMEOUT_MS = 8_000;

const TTSEngines = {
  default: 'System TTS',
  msctts: 'Msc TTS',
  mstrans: 'MSTrans TTS',
  microsoft: 'Microsoft TTS',
  bytedance: 'ByteDance TTS',
  peiyinya: 'PeiYinYa TTS',
  huoshan: 'HuoShan TTS',
  sougou: 'Sougou TTS',
  xiaomi: 'XiaoMi TTS',
  bdetts: 'BDeTTS',
  bdotts: 'BDoTTS',
  vcstts: 'VcsTTS',
  isstts: 'IssTTS',
  xfpeiyin: 'XFPeiYin',
  azure: 'Azure TTS',
  edgetts: 'Edge TTS',
  google: 'Google TTS',
  gemini: 'Gemini TTS',
  weread: 'WeRead TTS',
  aispeech: 'Aispeech',
} as Record<string, string>;

export class NativeTTSClient implements TTSClient {
  name = 'native-tts';
  initialized = false;
  controller?: TTSController;

  #voices: TTSVoice[] = [];
  #primaryLang = 'en';
  #speakingLang = '';
  #currentVoiceId = '';
  #rate = 1.0;
  #pitch = 1.0;

  #eventListener: PluginListener | null = null;
  // A local engine can finish a short sentence before invoke returns its ID.
  #pendingSpeakEvents = new Set<TTSEventPayload[]>();
  #activeUtterances = new Map<
    string,
    {
      eventQueue: TTSMessageEvent[];
      resolver: ((value: IteratorResult<TTSMessageEvent>) => void) | null;
      finished: boolean;
    }
  >();

  constructor(controller?: TTSController) {
    this.controller = controller;
  }

  private async setupEventListener(): Promise<void> {
    try {
      if (this.#eventListener) return;
      this.#eventListener = await addPluginListener<TTSEventPayload>(
        'native-tts',
        'tts_events',
        (event) => {
          const { utteranceId, code, message, mark } = event;

          const utteranceData = this.#activeUtterances.get(utteranceId);
          if (!utteranceData) {
            for (const pending of this.#pendingSpeakEvents) pending.push(event);
            return;
          }

          const ttsEvent: TTSMessageEvent = { code, message, mark };
          utteranceData.eventQueue.push(ttsEvent);
          if (code === 'end' || code === 'error') {
            utteranceData.finished = true;
            if (utteranceData.resolver) {
              utteranceData.resolver({ value: undefined, done: true });
            }
          } else if (utteranceData.resolver) {
            utteranceData.resolver({ value: ttsEvent, done: false });
            utteranceData.resolver = null;
          }
        },
      );
    } catch (error) {
      console.error('Failed to setup TTS event listener:', error);
    }
  }

  async init(): Promise<boolean> {
    const isAndroid = this.controller?.appService?.isAndroidApp ?? getOSPlatform() === 'android';
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const request = invoke<{ success: boolean }>('plugin:native-tts|init');
    const result = await (isAndroid
      ? Promise.race([
          request,
          new Promise<{ success: boolean }>((resolve) => {
            timeout = setTimeout(() => resolve({ success: false }), ANDROID_INIT_TIMEOUT_MS);
          }),
        ]).finally(() => clearTimeout(timeout))
      : request);
    this.initialized = result.success;
    if (this.initialized) {
      await this.setupEventListener();
    }
    return this.initialized;
  }

  // `previewVoice`: speak with this voice for a preview, leaving the voice the
  // session reads with as it is.
  async *speakMark(mark: TTSMark, preload: boolean, signal: AbortSignal, previewVoice?: string) {
    if (preload) {
      yield { code: 'end', message: 'Dummy preload finished' } as TTSMessageEvent;
      return;
    }
    const { language: voiceLang } = mark;
    if (previewVoice) {
      await invoke('plugin:native-tts|set_voice', { payload: { voice: previewVoice } });
    } else {
      const voiceId = await this.resolveMarkVoice(mark, voiceLang);
      this.#currentVoiceId = voiceId;
      this.#speakingLang = voiceLang;
      await this.setVoice(voiceId);
    }
    if (signal.aborted) return;
    const pendingEvents: TTSEventPayload[] = [];
    this.#pendingSpeakEvents.add(pendingEvents);
    try {
      const result = await invoke<{ utteranceId: string }>('plugin:native-tts|speak', {
        payload: { text: getSpokenText(mark.text, voiceLang)?.text ?? mark.text, preload },
      });

      const utteranceId = result.utteranceId;
      const earlyEvents = pendingEvents.filter((ev) => ev.utteranceId === utteranceId);
      this.#pendingSpeakEvents.delete(pendingEvents);
      this.#activeUtterances.set(utteranceId, {
        eventQueue: earlyEvents,
        resolver: null,
        finished: earlyEvents.some((ev) => ev.code === 'end' || ev.code === 'error'),
      });

      const abortHandler = () => {
        const utteranceData = this.#activeUtterances.get(utteranceId);
        if (utteranceData && utteranceData.resolver) {
          const error = { code: 'error', message: 'Aborted' } as TTSMessageEvent;
          utteranceData.resolver({ value: error, done: true });
          utteranceData.resolver = null;
        }
        // A delayed reply from canceled speech must not stop its replacement.
        if (this.controller?.appService?.isLinuxApp) {
          void invoke('plugin:native-tts|stop', { payload: { utteranceId } }).catch((error) =>
            console.warn('Native TTS cancellation failed:', error),
          );
        } else {
          void this.stop();
        }
      };

      signal.addEventListener('abort', abortHandler);

      try {
        if (signal.aborted) {
          abortHandler();
          return;
        }
        while (true) {
          const utteranceData = this.#activeUtterances.get(utteranceId);
          if (!utteranceData) break;

          if (utteranceData.eventQueue.length > 0) {
            const event = utteranceData.eventQueue.shift()!;
            event.mark = mark.name;
            yield event;

            if (event.code === 'end' || event.code === 'error') {
              break;
            }
          } else if (utteranceData.finished) {
            break;
          } else {
            const eventPromise = new Promise<TTSMessageEvent | void>((resolve) => {
              const utteranceData = this.#activeUtterances.get(utteranceId);
              if (!utteranceData) return resolve();
              utteranceData.resolver = (res) =>
                resolve(res.value?.code === 'error' ? res.value : undefined);
            });
            const timeoutPromise = new Promise<null>((resolve) =>
              setTimeout(() => resolve(null), 100),
            );
            const result = await Promise.race([eventPromise, timeoutPromise]);
            if (result) yield result;
          }

          if (signal.aborted) {
            break;
          }
        }
      } finally {
        signal.removeEventListener('abort', abortHandler);
        this.#activeUtterances.delete(utteranceId);
      }
    } catch (error) {
      console.error('Failed to speak:', error);
      throw error;
    } finally {
      this.#pendingSpeakEvents.delete(pendingEvents);
    }
  }

  // Speaks `text` with `voiceId` at `rate` until it ends or `signal` aborts.
  async preview(voiceId: string, text: string, lang: string, rate: number, signal: AbortSignal) {
    if (!this.initialized && !(await this.init())) throw new Error('System TTS unavailable');
    await this.setRate(rate);
    const mark: TTSMark = { offset: 0, name: 'preview', text, language: lang };
    for await (const event of this.speakMark(mark, false, signal, voiceId)) {
      if (event.code === 'error' && !signal.aborted) throw new Error(event.message);
    }
  }

  async *speak(ssml: string, signal: AbortSignal, preload: boolean = false) {
    const { marks } = parseSSMLMarks(ssml, this.#primaryLang);

    for (const mark of marks) {
      if (!preload) this.controller?.dispatchSpeakMark(mark);
      for await (const ev of this.speakMark(mark, preload, signal)) {
        if (signal.aborted) {
          yield { code: 'error', message: 'Aborted' } as TTSMessageEvent;
          return;
        }
        yield ev;
      }
    }
  }

  async getVoiceIdFromLang(lang: string) {
    const preferredVoiceId = TTSUtils.getPreferredVoice(this.name, lang);
    const preferredVoice = this.#voices.find((v) => v.id === preferredVoiceId);
    const defaultVoice = preferredVoice
      ? preferredVoice
      : (await this.getVoices(lang))[0]?.voices[0] || null;
    return defaultVoice?.id || '';
  }

  // A voice the speaker was assigned wins, provided this engine lists it — an
  // unknown voice makes native set_voice fail for the rest of the paragraph.
  private async resolveMarkVoice(mark: TTSMark, lang: string): Promise<string> {
    if (mark.voice) {
      const known =
        this.#voices.length === 0 || this.#voices.some((v) => v.id === mark.voice && !v.disabled);
      if (known) return mark.voice;
    }
    return this.getVoiceIdFromLang(lang);
  }

  async pause() {
    await invoke('plugin:native-tts|pause');
    return false;
  }

  async resume() {
    // No-op for Android TextToSpeech
    await invoke('plugin:native-tts|resume');
    return false;
  }

  async stop() {
    // Bound the native stop so teardown (controller.stop / shutdown, and thus
    // the TTS icon turning off) can never hang if the native side is slow to
    // resolve — e.g. iOS AVSpeechSynthesizer / audio-session teardown. See #4676.
    try {
      await Promise.race([
        invoke('plugin:native-tts|stop'),
        new Promise<void>((resolve) => setTimeout(resolve, 1500)),
      ]);
    } catch (error) {
      console.warn('Native TTS stop failed:', error);
    }
    this.#activeUtterances.clear();
  }

  async setRate(rate: number) {
    // Mobile APIs need the exponent; speech-dispatcher uses a relative rate.
    // A preview's client may have no controller to ask.
    const isLinux = this.controller?.appService?.isLinuxApp ?? getOSPlatform() === 'linux';
    this.#rate = isLinux ? rate : parseFloat(Math.pow(rate, 2.5).toFixed(2));
    await invoke('plugin:native-tts|set_rate', { payload: { rate: this.#rate } });
  }

  async setPitch(pitch: number) {
    this.#pitch = pitch;
    await invoke('plugin:native-tts|set_pitch', { payload: { pitch: this.#pitch } });
  }

  async setVoice(voice: string) {
    this.#currentVoiceId = voice;
    await invoke('plugin:native-tts|set_voice', { payload: { voice } });
  }

  async getAllVoices() {
    if (this.#voices.length > 0) {
      return this.#voices;
    }
    try {
      const result = await invoke<{ voices: TTSVoice[] }>('plugin:native-tts|get_all_voices');
      // Match Web Speech's Apple voice-family exclusions. iOS also exposes
      // novelty and legacy Eloquence voices through the native API.
      this.#voices = result.voices
        .filter(
          (voice) =>
            !voice.id.startsWith('com.apple.eloquence.') &&
            !voice.id.startsWith('com.apple.speech.synthesis.voice.'),
        )
        .map((voice) => ({ ...voice, lang: TTSUtils.normalizeVoiceLang(voice.lang) }));
      return this.#voices;
    } catch (error) {
      console.error('Failed to get all voices:', error);
      return [];
    }
  }

  async getVoices(lang: string) {
    const locale = lang === 'en' ? getUserLocale(lang) || lang : lang;
    const voices = await this.getAllVoices();
    // Match by primary language so the voice set stays the same across a book
    // whose sections mix region variants (e.g. en-US front matter and en-GB
    // body text); the requested locale's voices sort first. See #4033.
    const filteredVoices = voices.filter((v) => isSameLang(v.lang, lang));
    const voiceGroups = new Map<string, TTSVoice[]>();
    filteredVoices.forEach((voice) => {
      const { name, lang } = voice;
      let groupId = voice.id.split('_')[0]!;
      if (groupId in TTSEngines) {
        voice.name = name
          .replace(`${groupId}_`, '')
          .replace(`${lang}-`, '')
          .replace('Neural', '')
          .trim();
      } else {
        groupId = 'default';
      }
      voice.name = voice.name.replace('NOT_SET', _('Default'));
      if (!voiceGroups.has(groupId)) {
        voiceGroups.set(groupId, []);
      }
      voiceGroups.get(groupId)!.push(voice);
    });

    return Array.from(voiceGroups.entries())
      .map(
        ([groupId, voices]) =>
          ({
            id: groupId,
            name: TTSEngines[groupId] || groupId,
            engine: this.name,
            voices: voices.sort(TTSUtils.sortVoicesPreferLocaleFunc(locale)),
            disabled: !this.initialized || voices.length === 0,
          }) as TTSVoicesGroup,
      )
      .sort((a, b) => {
        if (a.id === 'default') return -1;
        if (b.id === 'default') return 1;
        return a.id.localeCompare(b.id);
      });
  }

  setPrimaryLang(lang: string) {
    this.#primaryLang = lang;
  }

  getCapabilities(): TTSCapabilities {
    // Direct-speak engine: the OS renders the audio, so there is no media
    // clock, no word boundaries, and no gap or live-rate control.
    return { wordBoundaries: false, mediaClock: false, gapControl: false, liveRateChange: false };
  }

  getGranularities(): TTSGranularity[] {
    return ['sentence'];
  }

  getVoiceId() {
    return this.#currentVoiceId;
  }

  getSpeakingLang() {
    return this.#speakingLang;
  }

  async shutdown() {
    if (this.#eventListener) {
      this.#eventListener.unregister();
      this.#eventListener = null;
    }
    await this.stop();
  }
}
