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

`bench/gate.ts` runs the gate over what each speech model wrote for the 256 English clips: 64 sentences in four voices, 38 of them background talk. A false trigger is a background sentence the gate sent on. A miss is a request it dropped.

| Transcripts from | False triggers | Missed requests | Missed with the rules alone | Local model calls | Model time per call (median) |
| ---------------- | -------------- | --------------- | --------------------------- | ----------------- | ---------------------------- |
| Moonshine tiny   | 0 of 152       | 11 of 104       | 13 of 104                   | 21                | 242 ms                       |
| Parakeet v3      | 0 of 152       | 8 of 104        | 8 of 104                    | 19                | 243 ms                       |

One run each, with llama3.2:1b in Ollama on the GPU at temperature 0.

The name "Sail" sounds like "sale", and the speech models mostly write "Sale", or "sell", "cell", "syle" and "sailed". So none of these counts by itself. "Sail" and "sale" count after a greeting ("Hey sale, ..."), and all of them count in front of a word that starts a request ("Sale, how far is ..."). "Sale ends on Friday" and "So, sale prices ..." are dropped. The local model is not asked about these words: it took "Sale ends on Friday" and "Sales were up a lot" for requests in every voice.

8 background sentences with such words were there while the rule was written. 14 sentences came after it, 6 requests and 8 background ones. On those, the rule as it was first let 3 of 32 background clips through, all "Okay, sell it if you want to", and missed 3 of 24 requests on Moonshine and 1 of 24 on Parakeet. 14 Dutch ones gave 3 of 32, all "Oké, sell out noemen ze dat", and 3 of 24. The rule was then changed for "sell", so the table has no false triggers.

About 137 ms of each model call is Ollama's fixed overhead, whatever the prompt.

What this does not show: the corpus is small and was written by the same person who tuned the rules and the prompt, and one extra example in the prompt once cut recall by about 8 points. The numbers are optimistic for a real room.

## Names

`bench/corpus-names.json` holds 12 sentences for a user who added a name of their own. 8 are requests that call the assistant "mister AI" or "Jarvis" (6 English, 2 Dutch). 4 are background sentences with "mister" or "A.I." in them. `bench/stt/clips.py <S> bench/corpus-names.json` speaks the English ones with the four English voices and the Dutch ones with four Dutch voices, 48 clips in all. `node bench/gate.ts llama3.2:1b <stt-results.json> --corpus bench/corpus-names.json` judges each item with its name next to "lull".

| Transcripts from              | Background sent on | Requests missed before | Requests missed now | Local model calls |
| ----------------------------- | ------------------ | ---------------------- | ------------------- | ----------------- |
| Moonshine tiny, English clips | 0 of 16            | 18 of 24               | 1 of 24             | 8                 |
| Parakeet v3, 2 threads        | 0 of 16            | 21 of 32               | 1 of 32             | 4                 |

"Before" is the same transcripts judged by the version before that, which only matched a name of one word. One run each, with the local model at temperature 0. With the assistant renamed to Sail the prompt changed. On newly spoken clips of the same sentences, 0 of 16 background clips got through either way, Moonshine missed 4 of 24 requests where the prompt before missed 2, and Parakeet missed 2 of 32 both times. Moonshine wrote "mister A.I." as "Mr. AI", "Mr. Aye", "Mystery, I" or "Mr. Air", and "Jarvis" as "Javis" or "Jorvis". Parakeet wrote "Mr. AI" in most clips. The rules count "Mr." as "mister" and letters spoken one by one as one word, so "Mr. A. I." is "mister AI". A spelling close to a name, where one vowel may stand for another, goes to the local model instead of counting at once. The rules alone missed 8 of 24 on Moonshine and 5 of 32 on Parakeet.

These are 12 sentences in synthetic voices, and the person who wrote the matching also picked the names. A short or common name fires on everyday talk. With the name "AI", the rules take "AI is changing everything" as a request.

## Dutch

With "English and Dutch" chosen, Parakeet v3 listens instead of Moonshine tiny, and the gate knows Dutch phrases. `bench/corpus-nl.json` holds 44 Dutch sentences (12 questions, 8 ideas, 24 background) and 7 short replies such as "Ja, doe maar". `bench/stt/clips.py <S> bench/corpus-nl.json` speaks them with four Dutch voices, 204 clips in all.

| Speech model, threads | Clips                 | Wall per clip (median) | CPU per clip (median) | Memory loaded | Word errors |
| --------------------- | --------------------- | ---------------------- | --------------------- | ------------- | ----------- |
| Moonshine tiny, 1     | 168 English           | 40 ms                  | 40 ms                 | 105 MB        | 8.8%        |
| Parakeet v3, 1        | 172 English and Dutch | 343 ms                 | 342 ms                | 1001 MB       | 5.2%        |
| Parakeet v3, 1        | 204 Dutch             | 369 ms                 | 368 ms                | 1018 MB       | 9.9%        |
| Parakeet v3, 2        | 204 Dutch             | 215 ms                 | 486 ms                | 986 MB        | 9.9%        |

One run each. A second thread saves about 150 ms per sentence for a third more CPU, and both write the same words, so Sail gives Parakeet two threads. The model only runs on what the voice detector passes, so the extra CPU comes only while someone talks. In `bench/first-word.ts` (below, `--threads 1` and `--threads 2`, 4 alternating rounds of 3 questions per side) Sail heard the question a median of 0.80 s after it ended instead of 0.92 s, and the first sound of each of the three answers came 117 to 137 ms sooner. The medians over all 12 questions are close, 2607 and 2615 ms, because 2 of the 12 questions on one thread got their first sound about 280 ms earlier than the same answer did the other times. The gate then judged what Parakeet wrote (`node bench/gate.ts llama3.2:1b <stt-results.json> --corpus bench/corpus-nl.json --dutch`), with 14 sentences more than in the table above, 232 clips.

| Background sent on | Requests missed | Missed with the rules alone | Short replies read right | Local model calls |
| ------------------ | --------------- | --------------------------- | ------------------------ | ----------------- |
| 0 of 128           | 5 of 104        | 9 of 104                    | 28 of 28                 | 24                |

One run. Dutch voices read "Sail" by Dutch spelling rules, so `clips.py` gives them "Seel", which is how a Dutch speaker says it. Parakeet wrote most of those as "Hey sale", and glued some to the greeting, as "Heesel". "Sale" is a Dutch word too, and "Sale begint morgen" and "Hé, sale is pas volgende week hoor" are dropped, like "Hé, zal ik je even helpen?". The local model gets Dutch rules and five Dutch examples only with Dutch on.

## The voice

`bench/voice.ts` reads the 13 answers in `bench/corpus-spoken.json` (7 English, 6 Dutch, with prices, times and large numbers) as the daemon does: plain sentences, numbers rewritten, Supertonic 3 with 5 steps, the F1 voice, the model already loaded. It times each sentence and checks whether the next one is ready before the one before it has finished playing. Then Parakeet v3 writes down what the voice said, and that is compared with the answer. A number counts as the same in digits or in words. Nothing is played.

```sh
node bench/voice.ts --threads 2 --runs 3
```

| Threads | First words, median | First words, slowest | Real-time factor, median | CPU per second of speech | Word errors, English | Word errors, Dutch |
| ------- | ------------------- | -------------------- | ------------------------ | ------------------------ | -------------------- | ------------------ |
| 1       | 1085 ms             | 1866 ms              | 0.28                     | 0.29 s                   | 5.3%                 | 0.7%               |
| 2       | 636 ms              | 1074 ms              | 0.17                     | 0.36 s                   | 2.8%                 | 1.1%               |
| 4       | 544 ms              | 873 ms               | 0.15                     | 0.61 s                   | 3.9%                 | 2.8%               |

3 runs of the 13 answers per row, 357 English and 282 Dutch words. "First words" is the time to make the first sentence once the answer is in. Loading the model took 430 to 470 ms and added 188 MB of memory. Sail loads it when a spoken request starts, while the provider thinks, and drops it after ten idle minutes.

Sail uses two threads. They bring the first words 450 ms sooner than one thread, for a quarter more CPU. Four threads save another 90 ms for 70% more.

The thread count does not change the voice, but every take is new, so the word errors move from row to row. A second set of 3 runs on two threads gave 606 ms to the first words, 0.35 s of CPU per second, and 2.5% and 2.1% word errors. Most of what is left is "crews" heard as "cruise", "3 PM" written as "3 p.m." and "9:20" as "920".

Up to two sentences per run started late. With `--verbose`, all of them came after the one-word sentence "Canberra.", where the next sentence takes longer to make than "Canberra." takes to say. The pause there grew by at most 478 ms with two threads and 1073 ms with one.

With `--as-written`, numbers stay as the answer wrote them. Two threads, 3 runs: 6.7% word errors in English and 10.3% in Dutch, against 2.8% and 1.1% with the rewrite. The voice read "384.400" as "38400", "1250" as "twenty fifty", and "€12,50" and "1.250" as "1250" and "1 jam 52".

`--speed` sets how fast the voice talks. Each speed ran in two sets of 3 runs of the 13 answers, on two threads, the second set in reverse order. 0.7 ran after the others. Both sets are given:

| Speed | Time to say the 13 answers | First words, median | Word errors, English | Word errors, Dutch |
| ----- | -------------------------- | ------------------- | -------------------- | ------------------ |
| 0.7   | 117.9 and 118.1 s          | 828 and 816 ms      | 6.7% and 7.6%        | 11.0% and 11.3%    |
| 0.85  | 94.6 and 94.6 s            | 649 and 643 ms      | 3.9% and 3.6%        | 2.1% and 2.1%      |
| 1     | 79.6 and 79.5 s            | 607 and 599 ms      | 5.0% and 2.8%        | 2.5% and 2.1%      |
| 1.15  | 69.3 and 70.0 s            | 521 and 522 ms      | 3.1% and 2.5%        | 1.1% and 3.2%      |
| 1.3   | 63.7 and 63.2 s            | 487 and 485 ms      | 3.6% and 5.3%        | 3.2% and 6.4%      |
| 1.5   | 56.2 and 55.3 s            | 419 and 418 ms      | 20.4% and 21.0%      | 12.8% and 12.1%    |
| 1.7   | 44.4 and 43.0 s            | 386 and 378 ms      | 51.5% and 62.5%      | 42.6% and 55.3%    |

The time to say the answers includes the 0.6 s between sentences, which stays the same at every speed. From 0.85 to 1.15 the words come back as well as at 1. At 1.3 a few short words go missing, such as "you", "het" and once the one-word sentence "Canberra". At 1.5 two sentences a run came out without sound, and Parakeet missed a fifth of the English words. Slower is not clearer: at 0.7 Dutch had 11% word errors. So Sail takes 0.85 to 1.3, and Settings offers 0.85, 1, 1.15 and 1.3.

A faster voice makes its first sentence sooner, because there is less sound to make. CPU per second of speech stays between 0.30 and 0.36 s from 0.7 to 1.3, so a faster answer also costs less CPU.

What this does not show: the answers are short and were written for the bench, and Parakeet is not a person listening. Nothing here rates how the voice sounds, only whether its words come back. Sail hearing itself through speakers is not measured either.

## End to end

`bench/session.py` builds a 75-second recording: seven background sentences from two other voices at half volume, an idea in two parts ("Hey, I got an idea" and then the idea), a question with a follow-up, and a note to self, over quiet noise at about -60 dBFS.

```sh
lull-sail daemon --audio-file session.wav --fake-provider --exit-when-done --no-socket
```

- **With a fake provider, 3 runs:** identical every time. 11 utterances, 4 requests (the idea, the question, its follow-up, the note), 3 local model calls, and none of the 7 background sentences sent on. 1.04 to 1.07 s of CPU for the 75 seconds of audio, model loading included, in 1.76 to 1.81 s.
- **With Claude (Sonnet), 1 run:** the same 4 requests in 13 s. The idea came back as a note titled "Lamp that dims when kids sleep", the question as "Canberra", the follow-up "and what about New Zealand" as "Wellington" in the same session, and the note to self with a question whether "blue pie" was meant to be "blue pot".

Answer time through the Claude adapter, one run each: 2.1 s for a new question, 1.3 s for a follow-up.

## From question to first word

`bench/answer.ts` asks Claude five short questions the way the daemon does, with the MCP servers from the config: of a Claude Code started for the question, of one that started four seconds earlier, and then a follow-up of that one. It saves each answer's events with their times. `bench/first-word.ts` runs the daemon live with three stand-ins: a microphone that plays "Hey Sail, what is the capital of Australia" from the end-to-end recording, a Claude that replays the saved answers with their timing, and a player that notes when the first sound arrives and plays nothing. Parakeet v3 (two threads, or `--threads`), Silero VAD, the local gate model and the voice are real. The tables below were measured with one thread.

```sh
node bench/answer.ts --rounds 5 --record answers
node bench/first-word.ts --session session.wav --recordings answers --questions 3 [--cold]
```

Claude (Sonnet), in milliseconds after the question was sent. 5 answers per side, 0 errors:

|                      | Started for the question | Range        | Already running | Range        | Follow-up, same process | Range       |
| -------------------- | ------------------------ | ------------ | --------------- | ------------ | ----------------------- | ----------- |
| First words          | 1058                     | 1029 to 1208 | 462             | 383 to 521   | 449                     | 322 to 887  |
| First whole sentence | 1507                     | 1378 to 1562 | 777             | 765 to 870   | 727                     | 665 to 1215 |
| The answer is in     | 2071                     | 1883 to 2266 | 1377            | 1140 to 1569 | 1080                    | 991 to 1514 |

The MCP servers were Sail's own, with the T3 Code tools, and a Thunderbird mail server started with `uv`. Claude Code waits for them before it asks the model, so one that is already running answers 0.7 s sooner. Waiting, it holds 126 to 127 MB and uses 0.08 to 0.13% of a core, measured with `node bench/answer.ts --idle 60` (3 runs, PSS of Claude Code and its MCP servers over 60 s).

From the end of the question to the first sound, 5 rounds of 2 questions per side, in alternating order, with the same five recorded answers on both sides. Every question was answered and read:

|                                                  | Median  | Range           |
| ------------------------------------------------ | ------- | --------------- |
| Reading once Claude exited, an earlier version   | 6524 ms | 5890 to 6817 ms |
| Reading from the first whole sentence (`--cold`) | 5099 ms | 4926 to 5279 ms |
| The same, with a Claude Code that was already up | 4338 ms | 4242 to 4722 ms |

The first row comes from an earlier version of the bench, 6 rounds. The bench also prints when Sail heard the request, asked Claude and began to read. Over 20 more questions with Claude already up, the medians were 0.88 s to hear the request (voice detection and the transcript), 1.40 s of waiting in case it goes on (`timing.endSilenceMs`), 0.74 s to Claude's first whole sentence and 1.30 s from there to the first sound. The voice starts loading when Claude is asked, and the bench starts a new daemon for each question, so the first sentence comes from a model that has just loaded.

5 of about 300 questions run while the bench was being written got their first sound about 1.1 s sooner than the rest. All 5 had Claude already up, as most of the runs did. In those, both Claude's first sentence and the voice came early, and 108 runs with more logging did not show it again. Why is not known.

### Asking at the first pause

Sail now sends a question to Claude as soon as it is heard, and keeps the answer until the user has been quiet for 1.4 s. The whole sentences that come in meanwhile are made by the voice then. Three answers were recorded again for this, from a Claude Code that was already running (`bench/answer.ts`, three questions). Their first whole sentence came 829 to 1071 ms after the question. From the end of the question to the first sound, 4 rounds of 3 questions per side, in alternating order, every question answered and read:

|                              | Median  | Range           |
| ---------------------------- | ------- | --------------- |
| Asking once the user is done | 4041 ms | 3312 to 4479 ms |
| Asking at the first pause    | 2741 ms | 2485 to 3050 ms |

Claude was asked 0.88 s after the question ended, instead of 2.28 s. The wait was over at 2.35 s. "The sky is blue because of Rayleigh scattering." was made by then and played at 2.49 s. The answers whose first sentence had 17 and 19 words came at 2.74 and 3.04 s, while the voice still made them, so a shorter first sentence is what is left to win.

Each question now runs in a process of its own. Run one after another in one process, every daemon kept the models of the ones before, about 1 GB each. With the voice loading during the wait, the wait then ended about 30 ms later with every question.

What this does not cover: a user who goes on talking during the wait. Sail then interrupts Claude and asks again with the whole question in the same session, which keeps its Claude Code. That was tried once with real Claude Code on a private PipeWire, and not timed. Claude's own speed changes with the network and the load on Anthropic's side, and each replay plays answers recorded in one evening. The stand-in player leaves out PipeWire starting a stream. It is one question, said by one voice, in a quiet recording.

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
- Sail's own voice through speakers into the microphone: whether "stop" is heard over it, and whether its last words stay out of the follow-up.
- Codex and Antigravity answering a request. Both test accounts were out of quota, so only their error paths ran.
- Power on a laptop battery.
- Memory has not been tuned. Most of the 213 MB is ONNX Runtime and the two models.
