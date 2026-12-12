# Builds a test recording: a room with background talk, and a user who asks Lull three things.
# Speech comes from Piper voices, so no real person's voice is recorded.
#
#   uv run --with piper-tts --with numpy python -I bench/session.py <piper-voices-dir> <out.wav>
#
# Writes <out.wav> (16 kHz mono) and <out.json> with what each part should do.
import json, os, sys, wave
import numpy as np
try:
    from piper_tts import PiperVoice
except ImportError:
    from piper import PiperVoice

VOICES = {
    "user": "en_US-ryan-high",
    "other": "en_US-kristin-medium",
    "tv": "en_GB-alan-medium",
}

# (who, text, what Lull should do) or (None, seconds of quiet).
SESSION = [
    ("tv", "The weather has been so weird this week", "ignore"),
    (None, 1.5),
    ("other", "We should get pizza tonight", "ignore"),
    (None, 1.2),
    ("tv", "He said he had a great idea for the party", "ignore"),
    (None, 2.5),
    ("user", "Hey, I got an idea", "idea opener"),
    (None, 0.9),
    ("user", "a lamp that dims the lights when the kids fall asleep", "idea content"),
    (None, 12),
    ("user", "Hey Lull, what is the capital of Australia", "ask"),
    (None, 2.5),
    ("user", "And what about New Zealand", "follow-up"),
    (None, 12),
    ("other", "What do you want for dinner", "ignore"),
    (None, 1.5),
    ("tv", "Remember that time we got lost in Paris", "ignore"),
    (None, 2.5),
    ("user", "Note to self, the spare key is under the blue pot", "idea"),
    (None, 12),
    ("other", "I'm going to grab a coffee", "ignore"),
    (None, 3),
]

RATE = 16000


def main(voices_dir, out):
    loaded = {who: PiperVoice.load(os.path.join(voices_dir, name + ".onnx")) for who, name in VOICES.items()}
    rng = np.random.default_rng(7)
    parts, plan, at = [], [], 0.0
    for item in SESSION:
        if item[0] is None:
            pcm = np.zeros(int(item[1] * RATE), dtype=np.float32)
        else:
            who, text, expect = item
            voice = loaded[who]
            chunks = [np.frombuffer(c.audio_int16_bytes, dtype=np.int16) for c in voice.synthesize(text)]
            raw = np.concatenate(chunks).astype(np.float32) / 32768.0
            n = int(len(raw) * RATE / voice.config.sample_rate)
            pcm = np.interp(np.linspace(0, len(raw) - 1, n), np.arange(len(raw)), raw).astype(np.float32)
            # Background talk is quieter than the user, as from across the room or a TV.
            if who != "user":
                pcm *= 0.5
            plan.append({"at": round(at, 2), "who": who, "text": text, "expect": expect})
        parts.append(pcm)
        at += len(pcm) / RATE
    audio = np.concatenate(parts)
    # A little room noise, about -60 dBFS, so the loudness gate has a floor to learn.
    audio += rng.normal(0, 0.001, len(audio)).astype(np.float32)
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes((np.clip(audio, -1, 1) * 32767).astype(np.int16).tobytes())
    json.dump({"seconds": round(at, 2), "parts": plan}, open(out.rsplit(".", 1)[0] + ".json", "w"), indent=1)
    print(f"{out}: {at:.1f} s, {len(plan)} utterances")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
