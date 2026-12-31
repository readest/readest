// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => fetchMock }));

const store = vi.hoisted(() => ({
  updateService: vi.fn(),
  addService: vi.fn(),
  saveCustomTTSServices: vi.fn(),
}));
vi.mock('@/store/customTTSStore', () => ({
  useCustomTTSStore: { getState: () => store },
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));

import CustomTTSServiceEditor from '@/components/settings/CustomTTSServiceEditor';
import type { CustomTTSService } from '@/types/customTTS';

const service: CustomTTSService = {
  id: 's1',
  name: 'OpenAI',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'sk-old',
  model: 'tts-1',
  addedAt: 1,
  updatedAt: 1,
};

afterEach(cleanup);

describe('CustomTTSServiceEditor', () => {
  it('saves a cleared API key as empty, so other devices drop it too', () => {
    render(<CustomTTSServiceEditor service={service} onBack={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: '' } });
    fireEvent.click(screen.getByText('Save'));
    expect(store.updateService).toHaveBeenCalledWith('s1', expect.objectContaining({ apiKey: '' }));
  });

  it('saves MP3 and cleared voices explicitly, so other devices change too', () => {
    render(
      <CustomTTSServiceEditor
        service={{ ...service, responseFormat: 'wav', voices: 'Kore' }}
        onBack={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText('Format'), { target: { value: 'mp3' } });
    fireEvent.change(screen.getByLabelText('Voices'), { target: { value: '' } });
    fireEvent.click(screen.getByText('Save'));
    expect(store.updateService).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ responseFormat: 'mp3', voices: '' }),
    );
  });

  it('sends a sentence per request, or a paragraph when chosen', () => {
    render(<CustomTTSServiceEditor service={service} onBack={vi.fn()} />);
    const select = screen.getByLabelText('Text per Request') as HTMLSelectElement;
    expect(select.value).toBe('sentence');
    expect(screen.queryByText('Highlights by paragraph')).toBeNull();

    fireEvent.change(select, { target: { value: 'paragraph' } });
    expect(screen.getByText('Highlights by paragraph')).toBeTruthy();
    fireEvent.click(screen.getByText('Save'));
    expect(store.updateService).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ requestText: 'paragraph' }),
    );
  });

  it('warns of no coarser highlight for ElevenLabs, which times its words', () => {
    const eleven = {
      ...service,
      baseUrl: 'https://api.elevenlabs.io/v1',
      requestText: 'paragraph',
    };
    render(<CustomTTSServiceEditor service={eleven as CustomTTSService} onBack={vi.fn()} />);
    expect((screen.getByLabelText('Text per Request') as HTMLSelectElement).value).toBe(
      'paragraph',
    );
    expect(screen.queryByText('Highlights by paragraph')).toBeNull();
  });

  it('saves custom, zero, and cleared paragraph pauses via slider or manual input', () => {
    render(<CustomTTSServiceEditor service={service} onBack={vi.fn()} />);
    const slider = screen.getByRole('slider', { name: 'Paragraph Pause (ms)' }) as HTMLInputElement;
    const input = screen.getByRole('textbox', { name: 'Paragraph Pause (ms)' }) as HTMLInputElement;
    expect(slider.value).toBe('300');
    expect(slider.max).toBe('1000');
    expect(input.type).toBe('text');
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('300');

    fireEvent.change(slider, { target: { value: '650' } });
    expect(input.value).toBe('650');

    fireEvent.change(input, { target: { value: '850' } });
    expect(slider.value).toBe('850');
    fireEvent.click(screen.getByText('Save'));
    expect(store.updateService).toHaveBeenLastCalledWith(
      's1',
      expect.objectContaining({ paragraphPauseMs: 850 }),
    );

    cleanup();
    render(
      <CustomTTSServiceEditor service={{ ...service, paragraphPauseMs: 0 }} onBack={vi.fn()} />,
    );
    const zeroSlider = screen.getByRole('slider', {
      name: 'Paragraph Pause (ms)',
    }) as HTMLInputElement;
    const zeroInput = screen.getByRole('textbox', {
      name: 'Paragraph Pause (ms)',
    }) as HTMLInputElement;
    expect(zeroSlider.value).toBe('0');
    expect(zeroInput.value).toBe('0');
    fireEvent.click(screen.getByText('Save'));
    expect(store.updateService).toHaveBeenLastCalledWith(
      's1',
      expect.objectContaining({ paragraphPauseMs: 0 }),
    );

    fireEvent.change(zeroInput, { target: { value: '' } });
    expect(zeroSlider.value).toBe('300');
    fireEvent.click(screen.getByText('Save'));
    expect(store.updateService).toHaveBeenLastCalledWith(
      's1',
      expect.objectContaining({ paragraphPauseMs: undefined }),
    );
  });

  it('rejects out-of-range paragraph pauses instead of saving', () => {
    store.updateService.mockClear();
    render(<CustomTTSServiceEditor service={service} onBack={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: 'Paragraph Pause (ms)' }) as HTMLInputElement;

    fireEvent.change(input, { target: { value: '-50' } });
    fireEvent.click(screen.getByText('Save'));
    expect(screen.getByText('Paragraph pause must be between 0 and {{max}} ms')).toBeTruthy();
    expect(store.updateService).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '1500' } });
    fireEvent.click(screen.getByText('Save'));
    expect(screen.getByText('Paragraph pause must be between 0 and {{max}} ms')).toBeTruthy();
    expect(store.updateService).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '600' } });
    fireEvent.click(screen.getByText('Save'));
    expect(screen.queryByText('Paragraph pause must be between 0 and {{max}} ms')).toBeNull();
    expect(store.updateService).toHaveBeenLastCalledWith(
      's1',
      expect.objectContaining({ paragraphPauseMs: 600 }),
    );
  });

  it('offers no format for MiMo, which always answers in MP3', () => {
    const mimo = { ...service, baseUrl: 'https://api.xiaomimimo.com', model: 'mimo-v2.5-tts' };
    render(<CustomTTSServiceEditor service={mimo} onBack={vi.fn()} />);
    expect(screen.queryByLabelText('Format')).toBeNull();
  });

  it('offers no format or instructions for Fish Audio, which takes neither', () => {
    const fish = { ...service, baseUrl: 'https://api.fish.audio/compat/v1', model: 's2.1-pro' };
    render(<CustomTTSServiceEditor service={fish} onBack={vi.fn()} />);
    expect(screen.queryByLabelText('Format')).toBeNull();
    expect(screen.queryByLabelText('Instructions')).toBeNull();
  });

  it('offers no format or instructions for ElevenLabs, which takes neither', () => {
    const eleven = {
      ...service,
      baseUrl: 'https://api.elevenlabs.io/v1',
      model: 'eleven_multilingual_v2',
    };
    render(<CustomTTSServiceEditor service={eleven} onBack={vi.fn()} />);
    expect(screen.queryByLabelText('Format')).toBeNull();
    expect(screen.queryByLabelText('Instructions')).toBeNull();
  });

  it('names the URL it tried when the test fails', async () => {
    fetchMock.mockImplementation(async () => new Response('Not found', { status: 404 }));
    render(<CustomTTSServiceEditor service={service} onBack={vi.fn()} />);
    fireEvent.click(screen.getByText('Test'));
    expect((await screen.findByText(/HTTP 404/)).textContent).toContain(
      'https://api.openai.com/v1/audio/speech',
    );
  });

  it('names the MiMo chat completions URL when its test fails', async () => {
    fetchMock.mockImplementation(async () => new Response('Not found', { status: 404 }));
    const mimo = { ...service, baseUrl: 'https://api.xiaomimimo.com', model: 'mimo-v2.5-tts' };
    render(<CustomTTSServiceEditor service={mimo} onBack={vi.fn()} />);
    fireEvent.click(screen.getByText('Test'));
    expect((await screen.findByText(/HTTP 404/)).textContent).toContain(
      'https://api.xiaomimimo.com/v1/chat/completions',
    );
  });

  it('names the Fish Audio timestamped URL when its test fails', async () => {
    fetchMock.mockImplementation(async () => new Response('Not found', { status: 404 }));
    const fish = { ...service, baseUrl: 'https://api.fish.audio/compat/v1', model: 's2.1-pro' };
    render(<CustomTTSServiceEditor service={fish} onBack={vi.fn()} />);
    fireEvent.click(screen.getByText('Test'));
    expect((await screen.findByText(/HTTP 404/)).textContent).toContain(
      'https://api.fish.audio/v1/tts/stream/with-timestamp',
    );
  });

  it('names the ElevenLabs timestamped URL when its test fails', async () => {
    fetchMock.mockImplementation(async () => new Response('Not found', { status: 404 }));
    const eleven = {
      ...service,
      baseUrl: 'https://api.elevenlabs.io/v1',
      model: 'eleven_multilingual_v2',
    };
    render(<CustomTTSServiceEditor service={eleven} onBack={vi.fn()} />);
    fireEvent.click(screen.getByText('Test'));
    expect((await screen.findByText(/HTTP 404/)).textContent).toContain(
      'https://api.elevenlabs.io/v1/text-to-speech/{voice_id}/with-timestamps',
    );
  });

  it('tests and saves the custom headers and extra request fields', async () => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => new Response('', { status: 500 }));
    render(<CustomTTSServiceEditor service={{ ...service, voices: 'v-1' }} onBack={vi.fn()} />);
    const extraBody = '{"voice": null, "voice_id": "{{voice}}"}';
    fireEvent.change(screen.getByLabelText('Custom Headers (optional)'), {
      target: { value: 'X-Tenant: books' },
    });
    fireEvent.change(screen.getByLabelText('Extra Request Fields (optional)'), {
      target: { value: ` ${extraBody}\n` },
    });
    fireEvent.click(screen.getByText('Test'));
    await screen.findByText(/HTTP 500/);
    const [, init] = fetchMock.mock.calls[0]!;
    expect(new Headers(init.headers).get('x-tenant')).toBe('books');
    expect(JSON.parse(init.body)).toMatchObject({ voice_id: 'v-1' });
    fireEvent.click(screen.getByText('Save'));
    expect(store.updateService).toHaveBeenLastCalledWith(
      's1',
      expect.objectContaining({ customHeaders: { 'X-Tenant': 'books' }, extraBody }),
    );
  });

  it('saves cleared headers as empty, so other devices drop them too', () => {
    const customHeaders = { 'X-Tenant': 'books' };
    render(
      <CustomTTSServiceEditor
        service={{ ...service, customHeaders, extraBody: '{"seed": 1}' }}
        onBack={vi.fn()}
      />,
    );
    for (const label of ['Custom Headers (optional)', 'Extra Request Fields (optional)']) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: '' } });
    }
    fireEvent.click(screen.getByText('Save'));
    expect(store.updateService).toHaveBeenLastCalledWith(
      's1',
      expect.objectContaining({ customHeaders: {}, extraBody: undefined }),
    );
  });

  it('says what is wrong with the advanced fields instead of saving', () => {
    store.updateService.mockClear();
    render(<CustomTTSServiceEditor service={service} onBack={vi.fn()} />);
    const body = screen.getByLabelText('Extra Request Fields (optional)');
    fireEvent.change(body, { target: { value: '{"seed": 1' } });
    fireEvent.click(screen.getByText('Save'));
    expect(screen.getByText('Extra request fields must be a JSON object')).toBeTruthy();
    fireEvent.change(body, { target: { value: '{"seed": 1}' } });
    fireEvent.change(screen.getByLabelText('Custom Headers (optional)'), {
      target: { value: 'My Header: x' },
    });
    fireEvent.click(screen.getByText('Save'));
    expect(screen.queryByText('Extra request fields must be a JSON object')).toBeNull();
    expect(screen.getByText(/invalid header name/)).toBeTruthy();
    expect(store.updateService).not.toHaveBeenCalled();
  });
});
