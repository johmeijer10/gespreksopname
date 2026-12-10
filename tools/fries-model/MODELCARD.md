---
license: apache-2.0
language:
- fy
base_model: Rijgersberg/whisper-small-fy-NL
library_name: transformers.js
pipeline_tag: automatic-speech-recognition
---

# whisper-small-fy-NL (ONNX, voor Transformers.js)

Omzetting naar ONNX van [Rijgersberg/whisper-small-fy-NL](https://huggingface.co/Rijgersberg/whisper-small-fy-NL),
een fine-tune van [openai/whisper-small](https://huggingface.co/openai/whisper-small) op Common Voice 11 fy-NL (West-Fries).
Licentie: Apache-2.0, zoals het origineel. Tokenizer van openai/whisper-small.

Gebruik met Transformers.js: `language: 'english'` (het model is met Whispers Engelse taalkenmerk getraind).

Bestanden: `encoder_model.onnx` (fp32, voor WebGPU), `encoder_model_quantized.onnx` (q8, voor de processor),
`decoder_model_merged_q4.onnx` (q4).

Let op: getraind op voorgelezen Friese zinnen. Op spontane spraak en op Nederlands is het model waarschijnlijk zwakker.
