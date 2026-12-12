# Benchmarks

Every number here comes from a script in `bench/` that you can run again. They were measured on one machine: a Ryzen 7 5800X (8 cores, 16 threads), 31 GB of memory, a Radeon RX 9070 XT through Vulkan, Arch Linux with Omarchy, and Node 25.9. Desktop apps were open during every run.

The test speech is synthetic: Piper voices reading invented sentences. That keeps real people's voices out of the repository, but synthetic speech is cleaner than a room. Expect more recognition errors, and so more missed requests, with a real microphone.

## Speech to text

`bench/stt/clips.py` speaks 46 phrases (22 background sentences, 20 requests, 4 Dutch) with four English voices and one Dutch voice: 172 clips. `bench/stt/run-stt-suite.sh` runs each engine over every clip, after one clip of warm-up, timing wall time and CPU time per clip and counting word errors. The suite ran the main candidates twice, alternating, and the two rounds agreed within about 2 ms.

| Engine                                          | Runs on | Threads | Wall per clip (median) | CPU per clip (median) | Word errors, English | Word errors, Dutch |
| ----------------------------------------------- | ------- | ------- | ---------------------- | --------------------- | -------------------- | ------------------ |
| Moonshine tiny                                  | CPU     | 1       | 42 ms                  | 42 ms                 | 8.8%                 |                    |
| Moonshine tiny                                  | CPU     | 2       | 31 ms                  | 92 ms                 |                      |                    |
| Moonshine base                                  | CPU     | 1       | 86 ms                  | 85 ms                 | 8.1%                 |                    |
| Whisper tiny.en, sherpa-onnx                    | CPU     | 2       | 148 ms                 | 327 ms                | 8.8%                 |                    |
| Whisper base.en, sherpa-onnx                    | CPU     | 2       | 300 ms                 | 625 ms                | 6.6%                 |                    |
| Whisper tiny.en, whisper.cpp                    | CPU     | 4       | 286 ms                 | about 1150 ms         | 7.6%                 |                    |
| Whisper base.en, whisper.cpp                    | CPU     | 4       | 641 ms                 | 2585 ms               | 6.1%                 |                    |
| Whisper base.en, whisper.cpp, audio context 512 | CPU     | 4       | 208 ms                 | 834 ms                | 6.8%                 |                    |
| Parakeet TDT 0.6B v3                            | CPU     | 2       | 206 ms                 | 464 ms                | 5.2%                 | 6.5%               |
| Parakeet TDT 0.6B v3                            | CPU     | 4       | 135 ms                 | 723 ms                |                      |                    |
| Whisper base.en, whisper.cpp                    | GPU     | 4       | 42 ms                  | 26 ms                 | 6.2%                 |                    |
| Whisper base, whisper.cpp                       | GPU     | 4       | 43 ms                  | 26 ms                 | 5.6%                 | 29%                |
| Whisper small, whisper.cpp                      | GPU     | 4       | 59 ms                  | 39 ms                 | 4.7%                 | 12.9%              |
| Whisper large-v3-turbo q5_0, whisper.cpp        | GPU     | 4       | 103 ms                 | 38 ms                 | 4.7%                 | 6.5%               |

What decided it:

- **Listening: Moonshine tiny on one thread.** It runs on every stretch of speech all day, so CPU per clip is what counts, and it needs no GPU. A second thread saves 11 ms but more than doubles the CPU, because ONNX Runtime's threads spin while they wait. It holds about 105 MB; Parakeet holds about 1 GB.
- **Requests: Whisper large-v3-turbo on the GPU, if whisper.cpp is installed.** It runs once per request, so 103 ms is fine, and it has the fewest errors in both languages. It is off by default because it needs `whisper-server` built for your GPU.

## The gate

`bench/gate.ts` runs the gate over what each speech model wrote for the 168 English clips (172 with Dutch for Parakeet). A false trigger is a background sentence the gate sent on. A miss is a request it dropped.

| Transcripts from     | False triggers | Missed requests | Local model calls | Model time per call (median) |
| -------------------- | -------------- | --------------- | ----------------- | ---------------------------- |
| Moonshine tiny       | 0 of 88        | 12 of 80        | 41                | 234 ms                       |
| Whisper base.en, GPU | 0 of 88        | 15 of 80        | 38                | 235 ms                       |
| Parakeet v3          | 0 of 90        | 13 of 82        | 32                | 232 ms                       |

The local model is llama3.2:1b in Ollama on the GPU. For comparison, on the Moonshine transcripts:

- The rules alone missed 27 of 80 requests, with no false triggers.
- The model alone, on every utterance, missed 42 of 80 with 168 calls.
- qwen2.5:0.5b in the same cascade missed fewer requests but sent 8 to 9 background sentences on.

About 137 ms of each model call is Ollama's fixed overhead, whatever the prompt.

What this does not show: the corpus is small and was written by the same person who tuned the prompt, and one extra example in the prompt cut recall by about 8 points. Most misses are requests where the speech model wrote "Lull" as an everyday word. The numbers are optimistic for a real room.

## Names

`bench/corpus-names.json` holds 12 sentences for a user who added a name of their own. 8 are requests that call the assistant "mister AI" or "Jarvis" (6 English, 2 Dutch). 4 are background sentences with "mister" or "A.I." in them. `bench/stt/clips.py <S> bench/corpus-names.json` speaks the English ones with the four English voices and the Dutch ones with four Dutch voices, 48 clips in all. `node bench/gate.ts llama3.2:1b <stt-results.json> --corpus bench/corpus-names.json` judges each item with its name next to "lull".

| Transcripts from              | Background sent on | Requests missed before | Requests missed now | Local model calls |
| ----------------------------- | ------------------ | ---------------------- | ------------------- | ----------------- |
| Moonshine tiny, English clips | 0 of 16            | 18 of 24               | 1 of 24             | 8                 |
| Parakeet v3, 2 threads        | 0 of 16            | 21 of 32               | 1 of 32             | 4                 |

"Before" is the same transcripts judged by the previous version, which only matched a name of one word. One run each, with the local model at temperature 0. Moonshine wrote "mister A.I." as "Mr. AI", "Mr. Aye", "Mystery, I" or "Mr. Air", and "Jarvis" as "Javis" or "Jorvis". Parakeet wrote "Mr. AI" in most clips. The rules count "Mr." as "mister" and letters spoken one by one as one word, so "Mr. A. I." is "mister AI". A spelling close to a name, where one vowel may stand for another, goes to the local model instead of counting at once. The rules alone missed 8 of 24 on Moonshine and 5 of 32 on Parakeet.

These are 12 sentences in synthetic voices, and the person who wrote the matching also picked the names. A short or common name fires on everyday talk. With the name "AI", the rules take "AI is changing everything" as a request.

## End to end

`bench/session.py` builds a 75-second recording: seven background sentences from two other voices at half volume, an idea in two parts ("Hey, I got an idea" and then the idea), a question with a follow-up, and a note to self, over quiet noise at about -60 dBFS.

```sh
lull-assistent daemon --audio-file session.wav --fake-provider --exit-when-done --no-socket
```

- **With a fake provider, 3 runs:** identical every time. 11 utterances, 4 requests (the idea, the question, its follow-up, the note), 3 local model calls, and none of the 7 background sentences sent on. 1.04 to 1.07 s of CPU for the 75 seconds of audio, model loading included, in 1.76 to 1.81 s.
- **With Claude (Sonnet), 1 run:** the same 4 requests in 13 s. The idea came back as a note titled "Lamp that dims when kids sleep", the question as "Canberra", the follow-up "and what about New Zealand" as "Wellington" in the same session, and the note to self with a question whether "blue pie" was meant to be "blue pot".

Answer time through the Claude adapter, one run each: 2.1 s for a new question, 1.3 s for a follow-up.

## Idle

Five runs of 60 seconds on the real microphone, after 10 seconds of warm-up, in a quiet room: no utterance was heard in any run. CPU time comes from `/proc/<pid>/stat`.

|                               | Median | Range         |
| ----------------------------- | ------ | ------------- |
| Daemon CPU, share of one core | 0.22%  | 0.15 to 0.33% |
| pw-record CPU                 | 0.05%  | 0.05 to 0.07% |
| Daemon memory                 | 213 MB | 211 to 214 MB |

The cost follows how much audio the loudness gate lets through to voice detection, which depends on the room: 11.6 to 39.2 seconds of the 70 per run. That works out at about 44 ms of CPU a minute for reading and framing the audio, plus about 4 ms for every second of audio that reaches Silero VAD.

## Not measured yet

- A real room, with other people, music and television at different distances from the microphone.
- Codex and Antigravity answering a request. Both test accounts were out of quota, so only their error paths ran.
- Power on a laptop battery.
- Memory has not been tuned. Most of the 213 MB is ONNX Runtime and the two models.
