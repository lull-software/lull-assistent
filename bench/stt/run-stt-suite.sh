#!/usr/bin/env bash
# <S> is a work folder outside the repository: models/sherpa, models/ggml, audio/manifest.json from clips.py,
# and whisper.cpp built in src/whisper.cpp/build/bin. Results land in <S>/bench/results. See docs/benchmarks.md.
# Runs every STT candidate one after another (never in parallel) and appends one summary line per run.
S=$1; cd "$(dirname "$0")"; OUT=$S/bench/stt-suite.jsonl; : > $OUT
run() { echo "# $*" >&2; "$@" 2>/dev/null | tail -1 >> $OUT; }
for round in 1 2; do
  run node bench-sherpa.mjs $S moonshine-tiny-en 1
  run node bench-whispercpp.mjs $S ggml-base.en-q5_1.bin 4 gpu
  run node bench-sherpa.mjs $S moonshine-base-en 1
  run node bench-whispercpp.mjs $S ggml-tiny.en-q5_1.bin 4 cpu
  run node bench-sherpa.mjs $S whisper-base.en 2
done
run node bench-sherpa.mjs $S moonshine-tiny-en 2
run node bench-sherpa.mjs $S moonshine-base-en 2
run node bench-sherpa.mjs $S whisper-tiny.en 2
run node bench-sherpa.mjs $S parakeet-tdt-0.6b-v3 2
run node bench-sherpa.mjs $S parakeet-tdt-0.6b-v3 4
run node bench-whispercpp.mjs $S ggml-base.en-q5_1.bin 2 cpu
run node bench-whispercpp.mjs $S ggml-base.en-q5_1.bin 4 cpu 512
run node bench-whispercpp.mjs $S ggml-base-q5_1.bin 4 gpu
run node bench-whispercpp.mjs $S ggml-small-q5_1.bin 4 gpu
run node bench-whispercpp.mjs $S ggml-small.en-q5_1.bin 4 gpu
run node bench-whispercpp.mjs $S ggml-large-v3-turbo-q5_0.bin 4 gpu
echo SUITE-DONE >&2
