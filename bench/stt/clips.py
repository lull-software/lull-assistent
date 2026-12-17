# Synthesizes the corpus with several Piper voices into 16 kHz mono WAVs with 0.3 s silence pads.
# The work folder <S> holds models/piper (Piper voices), bench/corpus.json and audio/clips. See docs/benchmarks.md.
# Usage: clips.py <S> [corpus.json]. A corpus file may name its voices: {"voices": {...}, "items": [...]}.
import json, sys, wave, os
import numpy as np
try:
    from piper_tts import PiperVoice
except ImportError:
    from piper import PiperVoice
S = sys.argv[1]
data = json.load(open(sys.argv[2] if len(sys.argv) > 2 else os.path.join(S, "bench/corpus.json")))
corpus = data["items"] if isinstance(data, dict) else data
voices = data["voices"] if isinstance(data, dict) else {"en": ["en_US-kristin-medium", "en_GB-alan-medium", "en_US-ryan-high", "en_GB-northern_english_male-medium"], "nl": ["nl_BE-rdh-medium"]}
def spoken(u):
    # Dutch voices read "Sail" by Dutch spelling rules. "Seel" is how a Dutch speaker says it.
    return u["text"].replace("Sail", "Seel") if u["lang"] == "nl" else u["text"]
out_dir = os.path.join(S, "audio/clips"); os.makedirs(out_dir, exist_ok=True)
manifest = []
for lang, names in voices.items():
    for name in names:
        voice = PiperVoice.load(os.path.join(S, "models/piper", name + ".onnx"))
        sr = voice.config.sample_rate
        for u in [c for c in corpus if c["lang"] == lang]:
            chunks = [np.frombuffer(c.audio_int16_bytes, dtype=np.int16) for c in voice.synthesize(spoken(u))]
            pcm = np.concatenate(chunks).astype(np.float32) / 32768.0
            n = int(len(pcm) * 16000 / sr)
            pcm16k = np.interp(np.linspace(0, len(pcm) - 1, n), np.arange(len(pcm)), pcm)
            pad = np.zeros(4800, dtype=np.float32)
            allpcm = np.concatenate([pad, pcm16k, pad])
            f = os.path.join(out_dir, f"{u['id']}__{name}.wav")
            with wave.open(f, "wb") as w:
                w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)
                w.writeframes((np.clip(allpcm, -1, 1) * 32767).astype(np.int16).tobytes())
            manifest.append({**u, "voice": name, "file": f, "seconds": len(allpcm) / 16000})
        print("voice done", name, flush=True)
json.dump(manifest, open(os.path.join(S, "audio/manifest.json"), "w"), indent=1)
print("clips", len(manifest), "seconds", round(sum(m["seconds"] for m in manifest), 1))
