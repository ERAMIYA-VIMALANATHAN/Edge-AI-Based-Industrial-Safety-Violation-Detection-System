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

        img_b64 = data["image"]
        # Strip data URL prefix if present (e.g. "data:image/jpeg;base64,...")
        if "," in img_b64:
            img_b64 = img_b64.split(",", 1)[1]

        img_bytes = base64.b64decode(img_b64)
        img = Image.open(io.BytesIO(img_bytes)).convert("RGB")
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


if __name__ == "__main__":
    print("=" * 50)
    print("  PPE Inference Server — http://localhost:5001")
    print("  Ctrl+C to stop")
    print("=" * 50)
    app.run(host="0.0.0.0", port=5001, debug=False)
