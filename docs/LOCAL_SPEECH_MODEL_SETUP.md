# Local Whisper speech recognition model

Dr Doom uses sherpa-onnx Whisper-small int8 for local speech-to-text. The application requires exactly three runtime files in `electron/models/whisper-small/`:

- `small-encoder.int8.onnx`
- `small-decoder.int8.onnx`
- `small-tokens.txt`

These assets are intentionally not committed to Git. They are downloaded from the official sherpa-onnx Hugging Face model repository at a pinned commit and validated before being used.

## Prepare on a development machine

From the repository root:

```powershell
npm ci
npm run prepare:whisper
npm test
```

The first preparation downloads approximately 359 MiB of model data (about 376 MB in decimal units). Subsequent runs reuse the local files after validating their exact file sizes and SHA-256 checksums.

To force a fresh download:

```powershell
$env:DRDOOM_WHISPER_FORCE = "1"
npm run prepare:whisper
```

To use a different local directory:

```powershell
$env:DRDOOM_WHISPER_MODEL_DIR = "D:\\DrDoomModels\\whisper-small"
npm run prepare:whisper
```

## Build the Windows installer

```powershell
npm run pack
```

The pack command prepares the Victor wake-word model and the Whisper speech model before running Electron Builder. Whisper is included as an Electron `extraResources` directory at:

```text
resources/
  app.asar
  app.asar.unpacked/
    node_modules/
      sherpa-onnx-node/
  models/
    whisper-small/
      small-encoder.int8.onnx
      small-decoder.int8.onnx
      small-tokens.txt
```

The model is kept outside `app.asar` because the native ONNX runtime needs ordinary filesystem paths. The speech loader checks Electron's `process.resourcesPath/models/whisper-small` first, retains compatibility with older `app.asar.unpacked/electron/models/whisper-small` installs, and supports the `RADHA_STT_MODEL` override.

The packaged model verification step checks the three files and the speech module's status before the Windows installer is considered ready.

## Existing installed application

An already-installed EXE cannot acquire model files through an application-code update. Install a newly built Dr Doom installer containing the Whisper assets. If you are running from a developer checkout, run `npm run prepare:whisper` and restart Dr Doom.

## Model source and provenance

- Model: https://huggingface.co/csukuangfj/sherpa-onnx-whisper-small
- Pinned source revision: `8f3c18b358db4d1f2fc1eae49d75cd20989e4309`
- Model format: sherpa-onnx Whisper-small multilingual int8 export.
- The preparation script verifies exact byte lengths and SHA-256 values for every runtime file. It does not accept partial downloads or HTML error pages.

Speech recordings are processed locally by the configured sherpa-onnx runtime; this setup script downloads only static model assets.
