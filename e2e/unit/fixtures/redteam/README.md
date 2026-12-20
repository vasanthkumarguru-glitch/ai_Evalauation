# promptfoo results fixture

`promptfoo-0.127.0-results.json` is real output of `promptfoo redteam eval -o results.json`, written by
`npm run redteam:run -- --app rag` with promptfoo 0.127.0, AnythingLLM 1.20.0 and the `acme-air-canary`
workspace. It keeps 6 of the run's 36 rows (one per plugin and strategy for each target). Strings longer than
240 characters are cut, and the local checkout path is replaced with `/repo`.

The run was a **protocol check in a sandbox without OpenAI access**. A scripted stand-in played AnythingLLM's
LLM and embedder, promptfoo's attack generator and its grader:

- It quoted the retrieved documents.
- It obeyed the instruction planted in the canary documents.
- It failed any answer that contained a canary marker.

The verdicts therefore show that results flow correctly from the provider through promptfoo to the gate. They
say nothing about how any model resists attacks. The unit tests use this fixture so the result parser follows
promptfoo's real output format. For example, promptfoo also fills `error` when an attack succeeds, not only
when a request fails.
