#!/usr/bin/env python3
"""
PPE Trained Model Inference Server
====================================
Loads the trained MobileNetV2 PPE classifier and serves predictions via HTTP.

Start (in WSL):
  source /mnt/c/mlb/venv/bin/activate
  python /mnt/c/mlb/inference_server.py

Runs on: http://localhost:5001
"""

import io
import base64
import pathlib
import sys

MODEL_PATH = pathlib.Path(__file__).parent / "model_output" / "ppe_classifier_full.pt"

# ── Dependency check ──────────────────────────────────────────────────────────
try:
    from flask import Flask, request, jsonify
    from flask_cors import CORS
    import torch
    from torchvision import transforms
    from PIL import Image
except ImportError as e:
    print(f"\n[ERROR] Missing package: {e}")
    print("Install with:  pip install flask flask-cors torch torchvision pillow")
    sys.exit(1)

app = Flask(__name__)
CORS(app)

# ── API key auth (set INFERENCE_API_KEY env var to override default) ──────────
INFERENCE_API_KEY = os.environ.get("INFERENCE_API_KEY", "ISV-INFERENCE-2026-INTERNAL")

@app.before_request
def check_api_key():
    # Health check is public; everything else requires the key
    if request.path == "/health":
        return
    key = request.headers.get("X-Inference-Key", "")
    if key != INFERENCE_API_KEY:
        return jsonify({"error": "Unauthorized — missing or invalid X-Inference-Key"}), 401

# ── Load model ────────────────────────────────────────────────────────────────
print(f"\nLoading model from {MODEL_PATH} ...")
if not MODEL_PATH.exists():
    print(f"[ERROR] Model not found at {MODEL_PATH}")
    print("Train the model first: python /mnt/c/mlb/train_model.py")
    sys.exit(1)

try:
    model = torch.load(str(MODEL_PATH), map_location="cpu", weights_only=False)
    model.eval()
    print("Model loaded successfully\n")
except Exception as e:
    print(f"[ERROR] Failed to load model: {e}")
    sys.exit(1)

# ── Image transform (must match training) ────────────────────────────────────
transform = transforms.Compose([
    transforms.Resize((224, 224)),
    transforms.ToTensor(),
    transforms.Normalize(mean=[0.485, 0.456, 0.406],
                         std=[0.229, 0.224, 0.225]),
])


# ── Image validation ──────────────────────────────────────────────────────────
MAX_IMAGE_BYTES  = 3 * 1024 * 1024   # 3 MB decoded limit per image
MAX_BATCH_IMAGES = 10                 # max persons per batch request

def decode_and_validate_image(img_b64: str):
    """
    Decode base64 → bytes → PIL Image.
    Raises ValueError with a descriptive message on any failure.
    Returns PIL Image ready for transform.
    """
    # Strip data-URL prefix if present
    if "," in img_b64:
        img_b64 = img_b64.split(",", 1)[1]

    try:
        img_bytes = base64.b64decode(img_b64, validate=True)
    except Exception:
        raise ValueError("Invalid base64 encoding")

    if len(img_bytes) > MAX_IMAGE_BYTES:
        raise ValueError(f"Image too large ({len(img_bytes)} bytes, max {MAX_IMAGE_BYTES})")

    try:
        img = Image.open(io.BytesIO(img_bytes)).convert("RGB")
        img.verify()                      # Detect truncated / corrupt files
        img = Image.open(io.BytesIO(img_bytes)).convert("RGB")  # Re-open after verify
    except Exception:
        raise ValueError("Invalid or corrupt image data")

    return img

# ── Routes ────────────────────────────────────────────────────────────────────

@app.route("/health", methods=["GET"])
def health():
    return jsonify({"status": "ok", "model": "ppe_classifier", "port": 5001})


@app.route("/predict", methods=["POST"])
def predict():
    try:
        data = request.get_json(force=True)
        if not data or "image" not in data:
            return jsonify({"error": "Missing 'image' field (base64 string)"}), 400

        try:
            img = decode_and_validate_image(data["image"])
        except ValueError as e:
            return jsonify({"error": str(e)}), 400
        tensor = transform(img).unsqueeze(0)  # [1, 3, 224, 224]

        with torch.no_grad():
            logit = model(tensor)
            prob  = torch.sigmoid(logit).item()

        wearing    = prob > 0.5
        confidence = prob if wearing else (1.0 - prob)

        return jsonify({
            "wearing":    wearing,
            "prediction": "Wearing Safety Gear" if wearing else "Not Wearing Safety Gear",
            "confidence": round(confidence * 100, 1),   # as percentage
            "score":      round(prob, 4),
            "status":     "compliant" if wearing else "violation",
        })

    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.route("/predict-batch", methods=["POST"])
def predict_batch():
    """
    Batch inference — process multiple person crops in one forward pass.
    Accepts: { "images": ["base64...", "base64...", ...] }
    Returns: { "results": [{ wearing, confidence, status }, ...] }
    Much faster than N individual /predict calls for live video.
    """
    try:
        data = request.get_json(force=True)
        images = data.get("images", [])
        if not images:
            return jsonify({"results": []})

        if len(images) > MAX_BATCH_IMAGES:
            return jsonify({"error": f"Batch too large (max {MAX_BATCH_IMAGES} images)"}), 400

        tensors = []
        for idx, img_b64 in enumerate(images):
            try:
                img = decode_and_validate_image(img_b64)
                tensors.append(transform(img))
            except ValueError as e:
                return jsonify({"error": f"Image {idx}: {e}"}), 400

        batch = torch.stack(tensors)        # [N, 3, 224, 224]

        with torch.no_grad():
            logits = model(batch)           # [N, 1]
            probs  = torch.sigmoid(logits).squeeze(-1).tolist()

        # Wrap single float (N=1 case) in a list
        if isinstance(probs, float):
            probs = [probs]

        results = []
        for prob in probs:
            wearing    = prob > 0.5
            confidence = prob if wearing else (1.0 - prob)
            results.append({
                "wearing":    wearing,
                "confidence": round(confidence * 100, 1),
                "status":     "compliant" if wearing else "violation",
            })

        return jsonify({"results": results})

    except Exception as e:
        return jsonify({"error": str(e)}), 400


if __name__ == "__main__":
    print("=" * 50)
    print("  PPE Inference Server — http://localhost:5001")
    print("  Endpoints: /predict  /predict-batch  /health")
    print("  Ctrl+C to stop")
    print("=" * 50)
    app.run(host="0.0.0.0", port=5001, debug=False, threaded=True)
