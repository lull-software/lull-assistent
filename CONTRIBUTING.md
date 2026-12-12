# Contributing

Thanks for helping. Read [AGENTS.md](AGENTS.md) first: its rules apply to people too.

- Open an issue before a large change, so we can agree on the approach.
- Keep one topic per pull request.
- Run `npm test && npm run check` before you push.
- A change to the gate, the phrases or the local model's prompt comes with `bench/gate.ts` before and after. Report false triggers and misses, not only one of them.
- Test data uses synthetic voices and invented text. Never commit a recording of a real person.
