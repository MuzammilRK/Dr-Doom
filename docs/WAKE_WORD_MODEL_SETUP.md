# Victor wake-word model setup (Windows)

The Windows KWS model is a build asset, not a source-controlled file. The repository ignores `electron/models/` so large model binaries are not accidentally committed.

## Required model

The build downloads the official sherpa-onnx English GigaSpeech Zipformer KWS archive:

`sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01`

Upstream model instructions:
https://github.com/k2-fsa/sherpa-onnx/blob/master/docs/source/onnx/kws/pretrained_models/index.rst

The archive contains the encoder, decoder, joiner, `tokens.txt`, `bpe.model`, and model README. The preparation script generates `keywords-victor.txt` for "VICTOR" and "HEY VICTOR" using the model's own BPE tokenizer.

## Build prerequisites

- Node.js and npm (already required by Dr Doom).
- Windows `tar.exe` with bzip2 support, or Python 3 as extraction fallback.
- Python 3 with pip. The preparation script installs the build-only `sentencepiece` package for keyword generation if it is not already installed.

No Python dependency is required at runtime by the installed Dr Doom application.

## Prepare and build

From the repository root:

```powershell
npm install
npm run prepare:kws
npm test
npm run pack
```

`npm run pack` now:
1. Builds the React application.
2. Downloads/caches the official KWS archive.
3. Extracts and validates all model inputs.
4. Generates the Victor keyword token file.
5. Copies the runtime model files into `electron/models/kws/`.
6. Builds the Windows installer with Electron Builder.
7. Runs the packaged wake-word smoke test under the matching Electron runtime.
8. Fails the packaging command if the model files or native KeywordSpotter cannot initialise.

To force a fresh model download:

```powershell
$env:DRDOOM_FORCE_KWS_DOWNLOAD = "1"
npm run prepare:kws
```

To override the upstream archive URL for a controlled mirror:

```powershell
$env:DRDOOM_KWS_MODEL_URL = "https://example.invalid/path/to/model.tar.bz2"
npm run prepare:kws
```

## Installed resource layout

The model is copied as an Electron `extraResources` directory, outside `app.asar`:

```text
resources/
  app.asar
  app.asar.unpacked/
    node_modules/
      sherpa-onnx-node/
  models/
    kws/
      sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01/
        encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx
        decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx
        joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx
        tokens.txt
        keywords-victor.txt
        README.md
```

The main process resolves the resource directory from Electron's `process.resourcesPath`. Do not hardcode the user's installation directory and do not point a native ONNX loader into `app.asar`.

## Smoke check

The pack command runs `scripts/verify-packaged-wake.cjs`, which launches the local Electron runtime with `ELECTRON_RUN_AS_NODE=1` and invokes `scripts/packaged-wake-check.cjs` against `release/win-unpacked/resources`.

The smoke test confirms that:
- The resolver locates the external resource directory.
- Encoder, decoder, joiner, tokens and Victor keywords exist and are readable.
- The unpacked `sherpa-onnx-node` native module loads.
- `KeywordSpotter` and its stream can be created using the packaged files.

This is a model-initialisation check, not a microphone accuracy test. A physical Windows test must still confirm microphone capture, actual "Victor" detection, background noise behaviour and the complete voice session after installing the generated EXE.

## Troubleshooting

- If the download fails, check network access to GitHub Releases and rerun `npm run prepare:kws`.
- If archive extraction fails, install/repair Windows tar or Python 3.
- If keyword generation fails, run `python -m pip install sentencepiece`, then rerun preparation.
- If the smoke test fails, keep the full output. Do not distribute the installer until the exact failing file or native loading error is corrected.
- If a previously installed build still shows the old missing-model message, uninstall/reinstall the newly generated EXE; an existing installation cannot gain resources that were not in its installer.
