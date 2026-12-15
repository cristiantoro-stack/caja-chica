/* Dictado en el teléfono (1.19.0): Whisper (multilingüe, q8) con transformers.js, todo local.
   El iPhone no tiene dictado web en apps instaladas en la pantalla de inicio (WebKit bug 225298, abierto desde 2021):
   la app graba la voz y aquí se convierte en texto sin que el audio salga del teléfono.
   Mensajes: {tipo:'cargar'} → progreso…/listo · {tipo:'transcribir', audio: Float32Array 16 kHz} → {tipo:'texto', texto} */
import { pipeline, env } from './vendor/transformers/transformers.min.js';

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = new URL('../modelos/', import.meta.url).href;
env.useBrowserCache = false; // el service worker guarda el modelo en la caché «modelos-voz» (una sola copia)
env.backends.onnx.wasm.wasmPaths = new URL('./vendor/transformers/', import.meta.url).href;
env.backends.onnx.wasm.numThreads = 1; // GitHub Pages no permite memoria compartida entre hilos
env.backends.onnx.wasm.proxy = false;

// tiny (~41 MB): probado contra base (~77 MB) el 15-12 con la misma voz de prueba; base no entendió mejor y tardó 50 % más
const MODELO = 'onnx-community/whisper-tiny';
let asr = null;
const avance = {};
function cargar() {
  if (!asr) {
    asr = pipeline('automatic-speech-recognition', MODELO, {
      device: 'wasm',
      dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' },
      progress_callback: p => {
        if (p.status !== 'progress' || !p.total) return;
        avance[p.file] = [p.loaded, p.total];
        const v = Object.values(avance), total = v.reduce((s, x) => s + x[1], 0), hecho = v.reduce((s, x) => s + x[0], 0);
        if (total > 5e6) postMessage({ tipo: 'progreso', pct: Math.min(99, Math.round(hecho / total * 100)) });
      }
    }).catch(e => { asr = null; throw e; });
  }
  return asr;
}

self.onmessage = async e => {
  const m = e.data || {};
  try {
    if (m.tipo === 'cargar') { await cargar(); postMessage({ tipo: 'listo' }); }
    if (m.tipo === 'transcribir') {
      const a = await cargar();
      const r = await a(m.audio, { language: 'spanish', task: 'transcribe', chunk_length_s: 30 });
      postMessage({ tipo: 'texto', texto: (r && r.text) || '' });
    }
  } catch (err) {
    postMessage({ tipo: 'error', error: String((err && err.message) || err) });
  }
};
