# Local semantic retrieval

Optional. Sembrel can embed every active concept (features, systems, requirements, decisions) together with an excerpt of
its cited source, using a small model that runs on this machine through ONNX Runtime. Task context then blends meaning
into its lexical ranking before the usual structural expansion and intent-first packing. Nothing is sent to a model
provider, no paid API is used, and structural indexing, search, the atlas, CLI and MCP all work without it.

Semantic similarity is a retrieval signal only. It is never recorded as evidence, never changes an entity, and never
counts toward verification or approval.

## Model

| Model | License | Source | Files downloaded | Dimensions | CPU cost (this laptop) |
| --- | --- | --- | ---: | ---: | --- |
| **bge-small-en-v1.5** (default) | MIT | [BAAI/bge-small-en-v1.5](https://huggingface.co/BAAI/bge-small-en-v1.5), ONNX export `Xenova/bge-small-en-v1.5` | 34.0 MB q8 model + 0.7 MB tokenizer | 384 | 15.6 ms per ~200-token passage |
| all-minilm-l6-v2 | Apache-2.0 | [sentence-transformers/all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2), `Xenova/all-MiniLM-L6-v2` | 23.0 MB + 0.7 MB | 384 | fastest; weaker holdout recall |
| jina-embeddings-v2-base-code | Apache-2.0 | [jinaai/jina-embeddings-v2-base-code](https://huggingface.co/jinaai/jina-embeddings-v2-base-code) | 161.9 MB + 2.6 MB | 768 | about 4× slower than bge-small |

Default-model files (SHA-256): `onnx/model_quantized.onnx` `6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4`,
`tokenizer.json` `d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66`, `config.json`
`fa73f90bf92c8cace1fbcb709626306f2bdbc9ea3e5b5f94b440df9b6aa56350`. Downloads through Sembrel record every file's size and
SHA-256 in `semantic_settings.downloads`. Models are stored beside the database in `models/` (or `SEMBREL_MODEL_DIR`). Existing `.sema/models` caches are reused with the legacy database.

Essential-file recall in the continuation evaluation. The tasks, budgets and ranking weights are unchanged.

| Budget, set | Structural | bge-small | MiniLM | Jina code |
| --- | ---: | ---: | ---: | ---: |
| 1,800 tokens, tuning (23 tasks) | 88% | 96% | 96% | 94% |
| 1,800 tokens, holdout (8 tasks) | 88% | **100%** | 88% | **100%** |
| 800 tokens, tuning | 78% | **88%** | 75% | 80% |
| 800 tokens, holdout | 81% | 88% | 75% | **94%** |

Recorded-intent recall was 92% on tuning tasks and 100% on holdout in every mode. Both bge-small and Jina improved
all four cells. Bge-small uses about one fifth of Jina's download and took 16–18 ms per query versus 25–29 ms for Jina,
including query embedding. MiniLM was fastest to embed at 22 concepts/s and had the lowest holdout recall at 800 tokens.
The ranking's author wrote the tasks, and differences of one or two tasks can be noise. [Full evaluation](EVALUATION.md)

**Consent.** Sembrel never downloads a model by itself. The settings card shows the size, license and destination and
requires an explicit confirmation (`consent: true` on the API); the CLI equivalent is `sembrel semantic download`. During
development, the three models above (about 356 MB including one fp32 copy used for backend tests) were downloaded under
the operator's explicit authorization into a scratch directory.

## Runtime and backends

`@huggingface/transformers` 4.3.2 (onnxruntime-node 1.30) is an **optional dependency**, loaded dynamically; if it is
missing, the settings card says so and retrieval stays lexical and structural. Inference runs in Node, so background
embedding and MCP retrieval work without an open browser. onnxruntime-node on Windows offers CPU, DirectML and WebGPU.

On this machine (Intel Core i5-1335U with integrated Iris Xe graphics, 12 logical CPUs) the selected q8 model measured
**CPU 15.6 ms, DirectML 63.9 ms, WebGPU 42.6 ms per passage**; with the fp32 model and 64 longer passages CPU 30.2,
DirectML 31.9 and WebGPU 48.9 ms, with higher memory use for both GPU paths. GPU inference was therefore not faster here.
**Auto** uses an accelerator only when this machine's calibration ("Measure backends") recorded it at least 25% faster
than CPU for the selected model, and falls back to CPU if it fails to start. A manually selected backend that the runtime
does not offer also falls back to CPU, and the card always shows the backend actually in use and why. No discrete GPU
was available, so no accelerated speed-up has been demonstrated.

The developer preview downloaded BGE from the same ONNX source into a scratch `SEMBREL_MODEL_DIR` after authorization.
The four cached files totaled 34,726,871 bytes. The quantized weights matched the SHA-256 above. This phase verified
CPU inference and ran the expanded equal-budget comparison. The local calibration again selected CPU. Settings labels
the preferred backend separately from the last indexing backend, and retrieval reports the actual query backend.

Browser-side WebGPU inference was evaluated and not built: vectors must serve the CLI and MCP without a browser, and the
measured GPU paths were slower than CPU on this hardware.

## Indexing

- **What is embedded:** kind and name, cited path, intended behavior, description, observation, and up to 600 characters
  of source around the cited line (from SQLite for live and ZIP snapshots, from Git objects for commits). One vector per
  concept, capped at 1,000 characters of text.
- **Invalidation:** a SHA-256 of the model key and the fields above (including the cited blob and line). Only concepts
  whose hash changed are embedded again; archived concepts lose their vectors; a model or text-format change regenerates
  everything (`encodingVersion`).
- **Storage:** int8 with one scale per vector (388 bytes at 384 dimensions); about 39 MB per 100,000 concepts.
- **Scheduling:** the local indexing worker runs semantic passes only while no structural job is queued or running,
  in four-second slices of 32-text batches sorted by length (padding dominated mixed batches; sorting raised throughput
  from 7–8 to 10–13 concepts/s on the evaluation repositories). Turning the feature off stops the current pass at the next
  batch. Progress and the last indexing backend are persistent per repository and model. A failed repository is retried
  after ten minutes, or at the next idle pass if the local operator chooses **Retry embedding**.
  Task context uses structural retrieval while the repository's selected vectors are incomplete or stale.
- **Throughput (CPU, 6 threads):** 13 concepts/s in the latest evaluation run (MiniLM 22, Jina 5) and 17 concepts/s in the previous run on a committed snapshot of
  Sembrel (81 concepts in 4.7 s, excerpts read from Git). A single edited concept was re-embedded in 59 ms. At 10–17
  concepts/s, 100,000 concepts would take roughly 1.6–2.8 hours of background time on this laptop; this was extrapolated,
  not measured.
- **Query latency:** about 0.4–1.4 s to load the model in a new process, then 13–30 ms per task on small repositories including
  embedding the query and ranking. At 40,000 concepts a web request took 1.2–1.6 s, almost all of it loading the
  repository's entities and relationships for structural ranking (semantic search added about 0.1 s).

## Hybrid ranking

`fuse` in `core/task-context.ts` combines the lexical ranking and the semantic ranking by reciprocal rank fusion (k = 60)
rather than by raw scores, because similarity scales differ between models. A semantic match counts only when it is
within 0.08 of the best similarity for that task, and at most two concepts found only by meaning may seed the top five.
Fused scores are rescaled to the lexical range; graph expansion, linked-intent pull and intent-first packing then run
unchanged, so approved requirements and decisions keep their priority in the budget. `explain` adds `meaning 0.63`-style
reasons. The web app, CLI (`sembrel task`, `--retrieval lexical|structural`) and MCP (`get_task_context`) share
`semanticQuery` and `taskContext`, and every result reports `retrieval.mode` (and model and backend when hybrid).

Results are in [EVALUATION.md](EVALUATION.md#retrieval-modes-compared).

## Relation to code intelligence

Symbol, call and behaviour analysis ([docs/code-intelligence.md](docs/code-intelligence.md)) is deterministic and needs no model.
Enabling a model here does not add control-flow or architectural analysis, and embeddings are not used to resolve calls. Embedding
inputs are unchanged: concept text plus a cited excerpt. Symbol-level representations and other embedding models have not been
evaluated.
