"""Zet een Whisper-model van Hugging Face (safetensors) om naar CTranslate2, zonder torch.

Zo haalt de app het Friese model rechtstreeks bij de maker op en is er geen eigen kopie nodig.
"""
import json
from pathlib import Path

import numpy as np
from ctranslate2.specs import common_spec, whisper_spec
from ctranslate2.converters import utils
from safetensors import safe_open


def zet_om(bron, doel, quantization="int8"):
    bron, doel = Path(bron), Path(doel)
    cfg = json.loads((bron / "config.json").read_text(encoding="utf-8"))
    gen = json.loads((bron / "generation_config.json").read_text(encoding="utf-8"))

    with safe_open(str(bron / "model.safetensors"), "np") as f:
        def t(naam):
            return f.get_tensor(naam).astype(np.float32)

        def lin(spec, naam, bias=True):
            spec.weight = t(naam + ".weight")
            if bias:
                spec.bias = t(naam + ".bias")

        def norm(spec, naam):
            spec.gamma, spec.beta = t(naam + ".weight"), t(naam + ".bias")

        def aandacht(spec, naam, zelf):
            q, k, v = (common_spec.LinearSpec() for _ in range(3))
            lin(q, naam + ".q_proj")
            lin(k, naam + ".k_proj", bias=False)
            k.bias = np.zeros_like(q.bias)
            lin(v, naam + ".v_proj")
            if zelf:
                utils.fuse_linear(spec.linear[0], [q, k, v])
            else:
                utils.fuse_linear(spec.linear[0], [q])
                utils.fuse_linear(spec.linear[1], [k, v])
            lin(spec.linear[-1], naam + ".out_proj")

        def lagen(spec, kant):
            spec.position_encodings.encodings = t(f"model.{kant}.embed_positions.weight")
            norm(spec.layer_norm, f"model.{kant}.layer_norm")
            for i, laag in enumerate(spec.layer):
                p = f"model.{kant}.layers.{i}"
                aandacht(laag.self_attention, p + ".self_attn", True)
                norm(laag.self_attention.layer_norm, p + ".self_attn_layer_norm")
                if kant == "decoder":
                    aandacht(laag.attention, p + ".encoder_attn", False)
                    norm(laag.attention.layer_norm, p + ".encoder_attn_layer_norm")
                lin(laag.ffn.linear_0, p + ".fc1")
                lin(laag.ffn.linear_1, p + ".fc2")
                norm(laag.ffn.layer_norm, p + ".final_layer_norm")

        spec = whisper_spec.WhisperSpec(
            cfg["encoder_layers"], cfg["encoder_attention_heads"],
            cfg["decoder_layers"], cfg["decoder_attention_heads"])
        lin(spec.encoder.conv1, "model.encoder.conv1")
        lin(spec.encoder.conv2, "model.encoder.conv2")
        lagen(spec.encoder, "encoder")
        emb = t("model.decoder.embed_tokens.weight")
        spec.decoder.embeddings.weight = emb
        spec.decoder.scale_embeddings = False
        spec.decoder.projection.weight = emb  # Whisper deelt deze gewichten
        lagen(spec.decoder, "decoder")

    tok = json.loads((bron / "tokenizer.json").read_text(encoding="utf-8"))
    woorden = dict(tok["model"]["vocab"])
    woorden.update({a["content"]: a["id"] for a in tok["added_tokens"]})
    lijst = [w for w, _ in sorted(woorden.items(), key=lambda x: x[1])][: cfg["vocab_size"]]
    lijst += ["<|%.2f|>" % (i * 0.02) for i in range(cfg["vocab_size"] - len(lijst))]
    spec.register_vocabulary(lijst)

    c = spec.config
    c.suppress_ids = gen.get("suppress_tokens") or cfg.get("suppress_tokens") or []
    c.suppress_ids_begin = gen.get("begin_suppress_tokens") or cfg.get("begin_suppress_tokens") or []
    c.lang_ids = sorted(gen["lang_to_id"].values())
    # Standaard-uitlijning van large-v3-turbo als de maker geen eigen koppen opgeeft.
    c.alignment_heads = gen.get("alignment_heads") or [[2, 4], [2, 11], [3, 3], [3, 6], [3, 11], [3, 14]]

    spec.validate()
    spec.optimize(quantization=quantization)
    doel.mkdir(parents=True, exist_ok=True)
    spec.save(str(doel))
    for naam in ("tokenizer.json", "preprocessor_config.json"):
        (doel / naam).write_bytes((bron / naam).read_bytes())
