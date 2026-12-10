"""Zet Rijgersberg/whisper-small-fy-NL (Apache-2.0) om naar het formaat voor de browser (Transformers.js).

Gebruik (Python 3.10+, ± 5 GB vrije schijfruimte):
    python -m venv venv && venv/bin/pip install torch "optimum[onnxruntime]" transformers onnx onnxruntime onnx_ir
    venv/bin/python convert.py uitvoermap

Resultaat in <uitvoermap>/web: configuratie + onnx/encoder_model.onnx (videokaart), onnx/encoder_model_quantized.onnx
(processor) en onnx/decoder_model_merged_q4.onnx (beide). Zet die map op Hugging Face, zie README.md.
"""
import os, shutil, subprocess, sys, urllib.request

import onnx
from onnxruntime.quantization import QuantType, quantize_dynamic
from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer

out = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else 'fries-model')
src, exp, web = f'{out}/src', f'{out}/onnx-export', f'{out}/web'
os.makedirs(src, exist_ok=True)

def get(repo, name):
    dst = f'{src}/{name}'
    if not os.path.exists(dst):
        print('downloaden:', repo, name)
        urllib.request.urlretrieve(f'https://huggingface.co/{repo}/resolve/main/{name}', dst)

# Gewichten van het Friese model; de tekstindeling (tokenizer) ontbreekt daar en is gelijk aan die van openai/whisper-small.
for f in ['config.json', 'preprocessor_config.json', 'pytorch_model.bin']:
    get('Rijgersberg/whisper-small-fy-NL', f)
for f in ['tokenizer.json', 'tokenizer_config.json', 'vocab.json', 'merges.txt', 'normalizer.json',
          'added_tokens.json', 'special_tokens_map.json', 'generation_config.json']:
    get('openai/whisper-small', f)

if not os.path.exists(f'{exp}/decoder_model_merged.onnx'):
    subprocess.run([os.path.join(os.path.dirname(sys.executable), 'optimum-cli'), 'export', 'onnx', '--model', src,
                    '--task', 'automatic-speech-recognition-with-past', exp], check=True)

os.makedirs(f'{web}/onnx', exist_ok=True)
for f in os.listdir(exp):
    if not f.endswith('.onnx'):
        shutil.copy(f'{exp}/{f}', web)
shutil.copy(f'{exp}/encoder_model.onnx', f'{web}/onnx/encoder_model.onnx')
quantize_dynamic(f'{exp}/encoder_model.onnx', f'{web}/onnx/encoder_model_quantized.onnx', weight_type=QuantType.QUInt8)
q = MatMulNBitsQuantizer(onnx.load(f'{exp}/decoder_model_merged.onnx'), block_size=32, is_symmetric=True)
q.process()
onnx.save(q.model.model, f'{web}/onnx/decoder_model_merged_q4.onnx')
shutil.copy(os.path.join(os.path.dirname(__file__), 'MODELCARD.md'), f'{web}/README.md')
print('klaar:', web)
