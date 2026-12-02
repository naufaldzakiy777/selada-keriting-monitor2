#!/usr/bin/env python3
"""
Ekspor deterministik models/model_selada_v2.h5 (Keras 3 Functional MobileNetV2)
ke format TensorFlow.js LayersModel (models/tfjs/model.json + 3 shard float32).
Hanya memakai h5py + numpy (tanpa dependency tensorflowjs tambahan).
"""

import json
import math
import os
import sys
import h5py
import numpy as np

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
DEFAULT_H5 = os.path.join(REPO_ROOT, "models", "model_selada_v2.h5")
DEFAULT_OUT_DIR = os.path.join(REPO_ROOT, "models", "tfjs")
NUM_SHARDS = 3


def _clean_dtype(val):
    if isinstance(val, dict) and val.get("class_name") == "DTypePolicy":
        return str((val.get("config") or {}).get("name", "float32"))
    return val


def _clean_keras_obj(obj):
    if obj is None or not isinstance(obj, dict):
        return obj
    if "class_name" in obj and "config" in obj:
        clean_cfg = {}
        for k, v in (obj.get("config") or {}).items():
            clean_cfg[k] = _clean_keras_obj(v)
        return {"class_name": obj["class_name"], "config": clean_cfg}
    return {k: _clean_keras_obj(v) for k, v in obj.items()}


def _convert_inbound_nodes(raw_nodes):
    if not raw_nodes:
        return []
    out_nodes = []
    for node in raw_nodes:
        if isinstance(node, list):
            out_nodes.append(node)
            continue
        if not isinstance(node, dict):
            continue
        args = node.get("args") or []
        tensors = []
        for arg in args:
            if isinstance(arg, list):
                for item in arg:
                    if isinstance(item, dict) and item.get("class_name") == "__keras_tensor__":
                        hist = (item.get("config") or {}).get("keras_history")
                        if hist and len(hist) >= 3:
                            tensors.append([hist[0], int(hist[1]), int(hist[2]), {}])
            elif isinstance(arg, dict) and arg.get("class_name") == "__keras_tensor__":
                hist = (arg.get("config") or {}).get("keras_history")
                if hist and len(hist) >= 3:
                    tensors.append([hist[0], int(hist[1]), int(hist[2]), {}])
        if tensors:
            out_nodes.append(tensors)
    return out_nodes


def _convert_layer(layer):
    cls_name = layer["class_name"]
    cfg = dict(layer.get("config") or {})

    if "dtype" in cfg:
        cfg["dtype"] = _clean_dtype(cfg["dtype"])

    for k in list(cfg.keys()):
        if any(k.endswith(suf) for suf in ("_initializer", "_regularizer", "_constraint")):
            cfg[k] = _clean_keras_obj(cfg[k])

    if cls_name == "InputLayer":
        if "batch_shape" in cfg:
            cfg["batch_input_shape"] = cfg.pop("batch_shape")
        cfg.pop("optional", None)
    elif cls_name == "Conv2D":
        if cfg.get("groups") == 1:
            cfg.pop("groups", None)
    elif cls_name == "DepthwiseConv2D":
        cfg.pop("groups", None)
    elif cls_name == "BatchNormalization":
        cfg.pop("synchronized", None)
        axis = cfg.get("axis")
        if isinstance(axis, list) and len(axis) == 1:
            cfg["axis"] = int(axis[0])
        elif isinstance(axis, int):
            cfg["axis"] = int(axis)
    elif cls_name == "Dense":
        cfg.pop("quantization_config", None)
    elif cls_name == "ReLU":
        for fk in ("max_value", "negative_slope", "threshold"):
            if fk in cfg and cfg[fk] is not None:
                cfg[fk] = float(cfg[fk])

    return {
        "name": layer.get("name") or cfg.get("name"),
        "class_name": cls_name,
        "config": cfg,
        "inbound_nodes": _convert_inbound_nodes(layer.get("inbound_nodes")),
    }


def _collect_layer_datasets(group):
    datasets = {}

    def _visit(name, obj):
        if isinstance(obj, h5py.Dataset):
            leaf = name.split("/")[-1]
            datasets[leaf] = np.ascontiguousarray(obj[()], dtype="<f4")

    group.visititems(_visit)
    return datasets


def export_h5_to_tfjs(h5_path=DEFAULT_H5, out_dir=DEFAULT_OUT_DIR, num_shards=NUM_SHARDS):
    if not os.path.isfile(h5_path):
        raise FileNotFoundError(f"Berkas H5 tidak ditemukan: {h5_path}")

    os.makedirs(out_dir, exist_ok=True)

    with h5py.File(h5_path, "r") as hf:
        raw_cfg = hf.attrs.get("model_config")
        if raw_cfg is None:
            raise ValueError("Atribut model_config tidak ditemukan di berkas H5")
        if isinstance(raw_cfg, bytes):
            raw_cfg = raw_cfg.decode("utf-8")
        src_model_cfg = json.loads(raw_cfg)
        top_cfg = src_model_cfg.get("config") or {}
        src_layers = top_cfg.get("layers") or []

        converted_layers = [_convert_layer(l) for l in src_layers]

        # Normalisasi input_layers & output_layers
        input_layers = top_cfg.get("input_layers") or []
        output_layers = top_cfg.get("output_layers") or []
        if input_layers and isinstance(input_layers[0], str):
            input_layers = [input_layers]
        if output_layers and isinstance(output_layers[0], str):
            output_layers = [output_layers]

        tfjs_model_config = {
            "class_name": "Functional",
            "config": {
                "name": top_cfg.get("name", "model_selada_v2"),
                "layers": converted_layers,
                "input_layers": input_layers,
                "output_layers": output_layers,
            },
        }

        mw_group = hf["model_weights"]
        weight_specs = []
        raw_chunks = []

        for layer in src_layers:
            lname = layer.get("name") or (layer.get("config") or {}).get("name")
            cls_name = layer["class_name"]
            if lname not in mw_group:
                continue
            ds_map = _collect_layer_datasets(mw_group[lname])
            if not ds_map:
                continue

            if cls_name == "Conv2D":
                order = [("kernel", "kernel"), ("bias", "bias")]
            elif cls_name == "DepthwiseConv2D":
                # Keras 3 menyimpan bobot DepthwiseConv2D sebagai 'kernel',
                # sedangkan TF.js 4.22.0 mengharapkan 'depthwise_kernel'.
                order = [("kernel", "depthwise_kernel"), ("depthwise_kernel", "depthwise_kernel"), ("bias", "bias")]
            elif cls_name == "BatchNormalization":
                order = [
                    ("gamma", "gamma"),
                    ("beta", "beta"),
                    ("moving_mean", "moving_mean"),
                    ("moving_variance", "moving_variance"),
                ]
            elif cls_name == "Dense":
                order = [("kernel", "kernel"), ("bias", "bias")]
            else:
                order = [(k, k) for k in sorted(ds_map.keys())]

            emitted = set()
            for src_key, dst_key in order:
                if src_key in ds_map and dst_key not in emitted:
                    arr = ds_map[src_key]
                    weight_specs.append({
                        "name": f"{lname}/{dst_key}",
                        "shape": list(arr.shape),
                        "dtype": "float32",
                    })
                    raw_chunks.append(arr.tobytes())
                    emitted.add(dst_key)

    all_bytes = b"".join(raw_chunks)
    total_bytes = len(all_bytes)
    shard_size = math.ceil(total_bytes / num_shards)
    # Jaga batas shard kelipatan 4 byte agar aman untuk Float32Array
    shard_size = ((shard_size + 3) // 4) * 4

    shard_paths = []
    for idx in range(num_shards):
        start = idx * shard_size
        end = total_bytes if idx == num_shards - 1 else min(total_bytes, start + shard_size)
        fname = f"group1-shard{idx + 1}of{num_shards}.bin"
        fpath = os.path.join(out_dir, fname)
        with open(fpath, "wb") as sf:
            sf.write(all_bytes[start:end])
        shard_paths.append(fname)

    model_json = {
        "format": "layers-model",
        "generatedBy": "keras v3.13.2",
        "convertedBy": "selada-keriting-monitor2/scripts/export_tfjs_model.py",
        "modelTopology": {
            "keras_version": "2.15.0",
            "backend": "tensorflow",
            "model_config": tfjs_model_config,
        },
        "weightsManifest": [
            {
                "paths": shard_paths,
                "weights": weight_specs,
            }
        ],
    }

    model_json_path = os.path.join(out_dir, "model.json")
    with open(model_json_path, "w", encoding="utf-8") as mf:
        json.dump(model_json, mf, separators=(",", ":"))

    return {
        "model_json": model_json_path,
        "shards": shard_paths,
        "num_layers": len(converted_layers),
        "num_weights": len(weight_specs),
        "total_bytes": total_bytes,
    }


if __name__ == "__main__":
    h5_in = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_H5
    out = sys.argv[2] if len(sys.argv) > 2 else DEFAULT_OUT_DIR
    info = export_h5_to_tfjs(h5_in, out)
    print(json.dumps(info, indent=2))
