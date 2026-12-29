import { create } from 'zustand';
import {
  getNeuTTSStatus,
  installNeuTTS,
  type NeuTTSStatus,
  uninstallNeuTTS,
} from '@/services/tts/providers/neutts';

interface OnDeviceVoicesState {
  status: NeuTTSStatus | null;
  // The percentage done, while downloading.
  progress: number | null;
  refresh(): Promise<void>;
  // Rejects when it fails, not when it is cancelled.
  download(): Promise<void>;
  cancelDownload(): void;
  remove(): Promise<void>;
}

let abort: AbortController | null = null;

// A store, so a download goes on while Settings is closed.
export const useOnDeviceVoicesStore = create<OnDeviceVoicesState>((set, get) => ({
  status: null,
  progress: null,

  refresh: async () => set({ status: await getNeuTTSStatus() }),

  download: async () => {
    const { signal } = (abort = new AbortController());
    set({ progress: 0 });
    try {
      await installNeuTTS((progress) => set({ progress }), signal);
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      await get().refresh();
      set({ progress: null });
    }
  },

  cancelDownload: () => abort?.abort(),

  remove: async () => {
    try {
      await uninstallNeuTTS();
    } finally {
      await get().refresh();
    }
  },
}));
